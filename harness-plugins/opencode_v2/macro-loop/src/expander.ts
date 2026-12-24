/**
 * Expand an AST into the flat, ordered step-instance sequence `state.json`
 * records. A top-level step is one instance, a `foreach` body is instantiated
 * once per work item, and a `repeat` body once per round up to `max_rounds`.
 *
 * A `do` body is the exception: it is never pre-expanded. The expander emits one
 * placeholder instance per `do` node, and the runtime splices one iteration's
 * instances in when it resolves the selector at the top of that iteration.
 *
 * The step id is the AST node id plus its execution frames: `s4` at top level,
 * `s4@t3` for a work item, `s4@r2` for a round, `s4@w1` for a `do` iteration,
 * and `s4@t3.r2` when they nest.
 */

import {
  parseDuration,
  type DoNode,
  type MacroAst,
  type MacroNode,
  type ParamValues,
  type Selector,
  type Verb,
} from "./language/ast.js"
import { substitute } from "./language/placeholders.js"
import { resolveSelector, type WorkItem } from "./language/selector.js"
import type {
  DoFrame,
  DoIteration,
  EnclosingRepeat,
  ForeachFrame,
  InstanceBlock,
  StepInstance,
} from "./state.js"

/**
 * Raised when a lane-anchor `foreach` (a `files(glob=...)` selector naming a
 * `.opencode/lanes/<name>.lane` marker) resolves to zero items. Every other
 * zero-item selector keeps its empty-work-set behaviour.
 */
export class ZeroItemLaneError extends Error {
  readonly lane: string
  readonly selector: string

  constructor(lane: string, selector: string) {
    super(
      `lane '${lane}' selector ${selector} resolved to zero items: a lane anchor must match exactly one committed .opencode/lanes/*.lane marker file`,
    )
    this.name = "ZeroItemLaneError"
    this.lane = lane
    this.selector = selector
  }
}

/** Render a selector to its canonical text for a zero-item lane message. */
function selectorText(selector: Selector): string {
  const args = Object.entries(selector.args)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ")
  return `${selector.kind}(${args})`
}

/**
 * Whether a selector is a lane anchor: a `files(...)` selector whose glob names
 * a single `.opencode/lanes/*.lane` marker file or the lane marker family.
 */
function isLaneAnchorSelector(selector: Selector): boolean {
  if (selector.kind !== "files") return false
  const glob = selector.args.glob
  if (glob === undefined) return false
  const prefix = ".opencode/lanes/"
  if (!glob.startsWith(prefix)) return false
  const rest = glob.slice(prefix.length)
  return rest.endsWith(".lane") && !rest.includes("/")
}

interface RepeatDraft {
  readonly id: string
  readonly key: string
  readonly round: number
  readonly maxRounds: number
  readonly until: string
  readonly onUnmet: string
}

interface Draft {
  readonly id: string
  readonly nodeId: string
  readonly verb: Verb | "ask" | "checkpoint" | "do" | "command"
  readonly skill: string | null
  readonly args: readonly string[]
  readonly onError: string
  readonly boundMs: number
  readonly frames: readonly string[]
  readonly lane: string
  readonly blocks: readonly InstanceBlock[]
  readonly workItem: WorkItem | null
  readonly foreachVar: string | null
  readonly foreachNodeId: string | null
  /** Every enclosing foreach, do, or worktree frame, outermost first. */
  readonly foreachFrames: readonly ForeachFrame[]
  readonly askText?: string
  readonly commandShell?: string
  readonly commandCwd?: string
  readonly commandText?: string
  readonly repeat: RepeatDraft | null
  /** Every enclosing repeat with its round, outermost first. */
  readonly repeatFrames: readonly { readonly repeat: RepeatDraft; readonly round: number }[]
  /** Every enclosing repeat key, innermost last, so each repeat sees its whole body. */
  readonly repeatKeys: readonly string[]
  /** The `do` frame a placeholder carries. */
  readonly doFrame: DoFrame | null
  /** The `do` iteration a spliced instance belongs to. */
  readonly doIteration: DoIteration | null
}

export interface Expansion {
  readonly instances: StepInstance[]
  readonly workSet: WorkItem[]
  readonly workSets: Record<string, WorkItem[]>
}

interface WalkContext {
  readonly repo: string
  readonly paramValues: ParamValues
  readonly frames: string[]
  readonly lane: readonly string[]
  readonly blocks: readonly InstanceBlock[]
  readonly repeats: RepeatDraft[]
  readonly foreachs: readonly ForeachFrame[]
  readonly doIteration: DoIteration | null
}

/** Join lane segments into the hierarchical lane key. */
function laneKey(segments: readonly string[]): string {
  return segments.join("/")
}

/**
 * Resolve one `$name` against the innermost enclosing foreach frame that binds
 * it, then the macro's parameter values. The parser rejects a foreach variable
 * that reuses a parameter name, so the two name sets never overlap.
 */
function resolveName(ctx: WalkContext, name: string): string | null {
  for (let i = ctx.foreachs.length - 1; i >= 0; i--) {
    const frame = ctx.foreachs[i]
    if (frame.kind === "worktree") continue
    if (frame.varName === name && frame.item !== undefined) return frame.item.id
  }
  return ctx.paramValues[name] ?? null
}

/** Replace every `$name` in a selector's argument values. */
function substituteSelector(selector: Selector, ctx: WalkContext): Selector {
  const args: Record<string, string> = {}
  for (const [key, value] of Object.entries(selector.args)) {
    args[key] = substitute(value, (name) => resolveName(ctx, name))
  }
  return { kind: selector.kind, args }
}

/** Replace every `$name` in a string, unescaping `\$` to `$`. */
function substituteText(text: string, ctx: WalkContext): string {
  return substitute(text, (name) => resolveName(ctx, name))
}

function frameSuffix(frames: readonly string[]): string {
  return frames.length > 0 ? `@${frames.join(".")}` : ""
}

/** Reconstruct the repeat drafts an instance sits inside, outermost first. */
function repeatDraftsOf(instance: StepInstance): RepeatDraft[] {
  const enclosing = instance.enclosing ?? []
  if (enclosing.length > 0) return enclosing.map((frame) => ({ ...frame.repeat }))
  return instance.repeat ? [{ ...instance.repeat }] : []
}

/** The repeat frames an instance sits inside, with their absolute array bounds. */
function repeatFramesOf(instance: StepInstance): readonly EnclosingRepeat[] {
  const enclosing = instance.enclosing ?? []
  if (enclosing.length > 0) return enclosing
  if (!instance.repeat) return []
  return [
    {
      repeat: instance.repeat,
      roundStartIndex: instance.roundStartIndex,
      roundEndIndex: instance.roundEndIndex,
      repeatEndIndex: instance.repeatEndIndex,
    },
  ]
}

/**
 * Replace the iteration-local frames a `do` body draft recomputed for its
 * enclosing repeats with the placeholder's own full-array frames, so a spliced
 * instance names the round and repeat it really sits in. A body that introduces
 * a nested repeat keeps that repeat's iteration-local bounds, which the splice
 * re-bases onto the inserted range.
 */
export function withPlaceholderFrames(
  instance: StepInstance,
  placeholderFrames: readonly EnclosingRepeat[],
): StepInstance {
  if (placeholderFrames.length === 0) return instance
  const enclosing = instance.enclosing ?? []
  const adopted = [...placeholderFrames, ...enclosing.slice(placeholderFrames.length)]
  const innermost = adopted[adopted.length - 1]
  if (enclosing.length > placeholderFrames.length) return { ...instance, enclosing: adopted }
  return {
    ...instance,
    enclosing: adopted,
    roundStartIndex: innermost.roundStartIndex,
    roundEndIndex: innermost.roundEndIndex,
    repeatEndIndex: innermost.repeatEndIndex,
  }
}

function collectDrafts(
  nodes: readonly MacroNode[],
  ctx: WalkContext,
  drafts: Draft[],
  workSets: Record<string, WorkItem[]>,
  seen: Set<string>,
  workSet: WorkItem[],
): void {
  for (const node of nodes) {
    if (node.kind === "foreach") {
      const selector = substituteSelector(node.selector, ctx)
      const items = resolveSelector(selector, ctx.repo)
      if (items.length === 0 && isLaneAnchorSelector(selector)) {
        throw new ZeroItemLaneError(node.var, selectorText(selector))
      }
      workSets[node.id] = items
      for (const item of items) {
        if (!seen.has(item.id)) {
          seen.add(item.id)
          workSet.push(item)
        }
      }
      items.forEach((item, index) => {
        const segment = `${node.id}/t${index + 1}`
        const block: InstanceBlock = {
          nodeId: node.id,
          instKey: `${node.id}@${ctx.frames.join(".")}`,
          width: node.parallel ?? 1,
          frameDepth: ctx.frames.length + 1,
        }
        collectDrafts(
          node.body,
          {
            repo: ctx.repo,
            paramValues: ctx.paramValues,
            frames: [...ctx.frames, `t${index + 1}`],
            lane: [...ctx.lane, segment],
            blocks: [...ctx.blocks, block],
            repeats: ctx.repeats,
            foreachs: [...ctx.foreachs, { id: node.id, kind: "foreach", varName: node.var, item }],
            doIteration: ctx.doIteration,
          },
          drafts,
          workSets,
          seen,
          workSet,
        )
      })
      continue
    }
    if (node.kind === "worktree") {
      const segment = `${node.id}/wt-${node.name}`
      collectDrafts(
        node.body,
        {
          repo: ctx.repo,
          paramValues: ctx.paramValues,
          frames: [...ctx.frames, `wt-${node.name}`],
          lane: [...ctx.lane, segment],
          blocks: ctx.blocks,
          repeats: ctx.repeats,
          foreachs: [
            ...ctx.foreachs,
            {
              id: node.id,
              kind: "worktree",
              name: node.name,
              ...(node.retain === true ? { retain: true } : {}),
            },
          ],
          doIteration: ctx.doIteration,
        },
        drafts,
        workSets,
        seen,
        workSet,
      )
      continue
    }
    if (node.kind === "repeat") {
      const key = `${node.id}|${ctx.frames.join(".")}`
      for (let round = 1; round <= node.max_rounds; round++) {
        collectDrafts(
          node.body,
          {
            repo: ctx.repo,
            paramValues: ctx.paramValues,
            frames: [...ctx.frames, `r${round}`],
            lane: ctx.lane,
            blocks: ctx.blocks,
            repeats: [
              ...ctx.repeats,
              {
                id: node.id,
                key,
                round,
                maxRounds: node.max_rounds,
                until: node.until,
                onUnmet: node.on_unmet,
              },
            ],
            foreachs: ctx.foreachs,
            doIteration: ctx.doIteration,
          },
          drafts,
          workSets,
          seen,
          workSet,
        )
      }
      continue
    }

    const innermostForeach =
      [...ctx.foreachs]
        .reverse()
        .find((frame) => frame.kind === "foreach" || frame.kind === "do") ?? null
    const innermostRepeat = ctx.repeats[ctx.repeats.length - 1] ?? null

    if (node.kind === "do") {
      const doFrame: DoFrame = {
        selector: substituteSelector(node.selector, ctx),
        varName: node.var,
        ...(node.max_rounds !== undefined ? { maxRounds: node.max_rounds } : {}),
        onUnmet: node.on_unmet,
        until: node.until,
        body: node.body,
      }
      drafts.push({
        id: `${node.id}${frameSuffix(ctx.frames)}`,
        nodeId: node.id,
        verb: "do",
        skill: null,
        args: [],
        onError: "stop",
        boundMs: 30 * 60 * 1000,
        frames: ctx.frames,
        lane: laneKey(ctx.lane),
        blocks: ctx.blocks,
        workItem: null,
        foreachVar: null,
        foreachNodeId: null,
        foreachFrames: ctx.foreachs,
        repeat: innermostRepeat,
        repeatFrames: ctx.repeats.map((repeat) => ({ repeat, round: repeat.round })),
        repeatKeys: ctx.repeats.map((repeat) => repeat.key),
        doFrame,
        doIteration: ctx.doIteration,
      })
      continue
    }

    if (node.kind === "command") {
      drafts.push({
        id: `${node.id}${frameSuffix(ctx.frames)}`,
        nodeId: node.id,
        verb: "command",
        skill: null,
        args: [],
        onError: node.on_error,
        boundMs: parseDuration(node.bound) ?? 30 * 60 * 1000,
        frames: ctx.frames,
        lane: laneKey(ctx.lane),
        blocks: ctx.blocks,
        workItem: innermostForeach?.item ?? null,
        foreachVar: innermostForeach?.varName ?? null,
        foreachNodeId: innermostForeach ? innermostForeach.id : null,
        foreachFrames: ctx.foreachs,
        commandShell: substituteText(node.shell, ctx),
        ...(node.cwd !== undefined ? { commandCwd: substituteText(node.cwd, ctx) } : {}),
        commandText: substituteText(node.command, ctx),
        repeat: innermostRepeat,
        repeatFrames: ctx.repeats.map((repeat) => ({ repeat, round: repeat.round })),
        repeatKeys: ctx.repeats.map((repeat) => repeat.key),
        doFrame: null,
        doIteration: ctx.doIteration,
      })
      continue
    }

    drafts.push({
      id: `${node.id}${frameSuffix(ctx.frames)}`,
      nodeId: node.id,
      verb: node.kind === "step" ? node.verb : node.kind,
      skill: node.kind === "step" ? node.skill : null,
      args: node.kind === "step" ? node.args : [],
      onError: node.kind === "step" ? node.on_error : "stop",
      boundMs:
        node.kind === "step" ? (parseDuration(node.bound) ?? 30 * 60 * 1000) : 30 * 60 * 1000,
      frames: ctx.frames,
      lane: laneKey(ctx.lane),
      blocks: ctx.blocks,
      workItem: innermostForeach?.item ?? null,
      foreachVar: innermostForeach?.varName ?? null,
      foreachNodeId: innermostForeach ? innermostForeach.id : null,
      foreachFrames: ctx.foreachs,
      ...(node.kind === "ask" ? { askText: substituteText(node.text, ctx) } : {}),
      repeat: innermostRepeat,
      repeatFrames: ctx.repeats.map((repeat) => ({ repeat, round: repeat.round })),
      repeatKeys: ctx.repeats.map((repeat) => repeat.key),
      doFrame: null,
      doIteration: ctx.doIteration,
    })
  }
}

/** Turn collected drafts into instances with their absolute repeat bounds. */
function buildInstances(drafts: readonly Draft[]): StepInstance[] {
  const roundBounds = new Map<string, { start: number; end: number }>()
  const repeatBounds = new Map<string, number>()
  drafts.forEach((draft, index) => {
    if (!draft.repeat) return
    // Record every enclosing repeat's round bounds, so an outer repeat's round
    // ends after its whole body, nested repeats' instances included.
    for (const frame of draft.repeatFrames) {
      const roundKey = `${frame.repeat.key}#${frame.round}`
      const bounds = roundBounds.get(roundKey)
      if (bounds) {
        bounds.end = index
      } else {
        roundBounds.set(roundKey, { start: index, end: index })
      }
    }
    for (const key of draft.repeatKeys) repeatBounds.set(key, index)
  })

  return drafts.map((draft) => {
    const round = draft.repeat
      ? roundBounds.get(`${draft.repeat.key}#${draft.repeat.round}`)
      : undefined
    return {
      id: draft.id,
      nodeId: draft.nodeId,
      verb: draft.verb,
      skill: draft.skill,
      args: draft.args,
      onError: draft.onError,
      boundMs: draft.boundMs,
      frames: draft.frames,
      lane: draft.lane,
      blocks: draft.blocks,
      workItem: draft.workItem,
      foreachVar: draft.foreachVar,
      foreachNodeId: draft.foreachNodeId,
      foreachs: draft.foreachFrames,
      ...(draft.askText !== undefined ? { askText: draft.askText } : {}),
      ...(draft.commandShell !== undefined ? { commandShell: draft.commandShell } : {}),
      ...(draft.commandCwd !== undefined ? { commandCwd: draft.commandCwd } : {}),
      ...(draft.commandText !== undefined ? { commandText: draft.commandText } : {}),
      repeat: draft.repeat,
      roundStartIndex: round ? round.start : -1,
      roundEndIndex: round ? round.end : -1,
      repeatEndIndex: draft.repeat ? (repeatBounds.get(draft.repeat.key) ?? -1) : -1,
      enclosing: draft.repeatFrames.map((frame) => {
        const bounds = roundBounds.get(`${frame.repeat.key}#${frame.round}`)
        return {
          repeat: frame.repeat,
          roundStartIndex: bounds ? bounds.start : -1,
          roundEndIndex: bounds ? bounds.end : -1,
          repeatEndIndex: repeatBounds.get(frame.repeat.key) ?? -1,
        }
      }),
      ...(draft.doFrame !== null ? { do: draft.doFrame } : {}),
      ...(draft.doIteration !== null ? { doIteration: draft.doIteration } : {}),
    }
  })
}

/** Expand an AST against a repository into its ordered instance sequence. */
export function expand(ast: MacroAst, repo: string, paramValues: ParamValues = {}): Expansion {
  const drafts: Draft[] = []
  const workSets: Record<string, WorkItem[]> = {}
  const seen = new Set<string>()
  const workSet: WorkItem[] = []

  collectDrafts(
    ast.body,
    { repo, paramValues, frames: [], lane: [], blocks: [], repeats: [], foreachs: [], doIteration: null },
    drafts,
    workSets,
    seen,
    workSet,
  )

  return { instances: buildInstances(drafts), workSet, workSets }
}

/**
 * Materialize one `do` iteration's instances against the resolved item. The
 * iteration frame is positional (`w<iteration>`), and every instance records the
 * `do` variable binding and the item, so `resolveArgs` and the brief can render
 * the item even though no `foreach` produced it.
 */
export function expandDoIteration(input: {
  readonly node: DoNode
  readonly item: WorkItem
  readonly iteration: number
  readonly placeholder: StepInstance
  readonly repo: string
  readonly paramValues?: ParamValues
}): StepInstance[] {
  const { node, item, iteration, placeholder, repo } = input
  const paramValues = input.paramValues ?? {}
  const doIteration: DoIteration = {
    placeholderId: placeholder.id,
    nodeId: node.id,
    iteration,
  }
  const doSegment = `${node.id}/w${iteration}`
  const doBlock: InstanceBlock = {
    nodeId: node.id,
    instKey: `${node.id}@${placeholder.frames.join(".")}`,
    width: 1,
    frameDepth: placeholder.frames.length + 1,
    nonCapping: true,
  }
  const ctx: WalkContext = {
    repo,
    paramValues,
    frames: [...placeholder.frames, `w${iteration}`],
    lane: [...(placeholder.lane !== "" ? placeholder.lane.split("/") : []), doSegment],
    blocks: [...(placeholder.blocks ?? []), doBlock],
    repeats: repeatDraftsOf(placeholder),
    foreachs: [
      ...(placeholder.foreachs ?? []).map((frame) => ({ ...frame })),
      { id: node.id, kind: "do" as const, varName: node.var, item },
    ],
    doIteration,
  }
  const drafts: Draft[] = []
  collectDrafts(node.body, ctx, drafts, {}, new Set(), [])
  const placeholderFrames = repeatFramesOf(placeholder)
  return buildInstances(drafts).map((instance) =>
    withPlaceholderFrames(instance, placeholderFrames),
  )
}
