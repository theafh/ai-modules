/**
 * Expand an AST into the flat, ordered step-instance sequence `state.json`
 * records. A top-level step is one instance, a `foreach` body is instantiated
 * once per work item, and a `repeat` body once per round up to `max_rounds`.
 *
 * The step id is the AST node id plus its execution frames: `s4` at top level,
 * `s4@t3` for a work item, `s4@r2` for a round, and `s4@t3.r2` when they nest.
 */

import { parseDuration, type MacroAst, type MacroNode, type Verb } from "./language/ast.js"
import { resolveSelector, type WorkItem } from "./language/selector.js"

interface RepeatDraft {
  readonly id: string
  readonly key: string
  readonly round: number
  readonly maxRounds: number
  readonly until: string
  readonly onUnmet: string
}

interface ForeachDraft {
  readonly id: string
  readonly varName: string
  readonly item: WorkItem
}

interface Draft {
  readonly id: string
  readonly nodeId: string
  readonly verb: Verb | "ask" | "checkpoint"
  readonly skill: string | null
  readonly args: readonly string[]
  readonly onError: string
  readonly boundMs: number
  readonly frames: readonly string[]
  readonly workItem: WorkItem | null
  readonly foreachVar: string | null
  readonly foreachNodeId: string | null
  /** Every enclosing foreach frame, outermost first. */
  readonly foreachFrames: readonly { readonly varName: string; readonly item: WorkItem }[]
  readonly askText?: string
  readonly repeat: RepeatDraft | null
  /** Every enclosing repeat with its round, outermost first. */
  readonly repeatFrames: readonly { readonly repeat: RepeatDraft; readonly round: number }[]
  /** Every enclosing repeat key, innermost last, so each repeat sees its whole body. */
  readonly repeatKeys: readonly string[]
}

export interface Expansion {
  readonly instances: import("./state.js").StepInstance[]
  readonly workSet: WorkItem[]
  readonly workSets: Record<string, WorkItem[]>
}

interface WalkContext {
  readonly frames: string[]
  readonly repeats: RepeatDraft[]
  readonly foreachs: ForeachDraft[]
}

/** Expand an AST against a repository into its ordered instance sequence. */
export function expand(ast: MacroAst, repo: string): Expansion {
  const drafts: Draft[] = []
  const workSets: Record<string, WorkItem[]> = {}
  const seen = new Set<string>()
  const workSet: WorkItem[] = []

  const walk = (nodes: readonly MacroNode[], ctx: WalkContext): void => {
    for (const node of nodes) {
      if (node.kind === "foreach") {
        const items = resolveSelector(node.selector, repo)
        workSets[node.id] = items
        for (const item of items) {
          if (!seen.has(item.id)) {
            seen.add(item.id)
            workSet.push(item)
          }
        }
        items.forEach((item, index) => {
          walk(node.body, {
            frames: [...ctx.frames, `t${index + 1}`],
            repeats: ctx.repeats,
            foreachs: [...ctx.foreachs, { id: node.id, varName: node.var, item }],
          })
        })
        continue
      }
      if (node.kind === "repeat") {
        const key = `${node.id}|${ctx.frames.join(".")}`
        for (let round = 1; round <= node.max_rounds; round++) {
          walk(node.body, {
            frames: [...ctx.frames, `r${round}`],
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
          })
        }
        continue
      }

      const innermostForeach = ctx.foreachs[ctx.foreachs.length - 1] ?? null
      const innermostRepeat = ctx.repeats[ctx.repeats.length - 1] ?? null
      const frameSuffix = ctx.frames.length > 0 ? `@${ctx.frames.join(".")}` : ""
      drafts.push({
        id: `${node.id}${frameSuffix}`,
        nodeId: node.id,
        verb: node.kind === "step" ? node.verb : node.kind,
        skill: node.kind === "step" ? node.skill : null,
        args: node.kind === "step" ? node.args : [],
        onError: node.kind === "step" ? node.on_error : "stop",
        boundMs:
          node.kind === "step" ? (parseDuration(node.bound) ?? 30 * 60 * 1000) : 30 * 60 * 1000,
        frames: ctx.frames,
        workItem: innermostForeach ? innermostForeach.item : null,
        foreachVar: innermostForeach ? innermostForeach.varName : null,
        foreachNodeId: innermostForeach ? innermostForeach.id : null,
        foreachFrames: ctx.foreachs.map((frame) => ({ varName: frame.varName, item: frame.item })),
        ...(node.kind === "ask" ? { askText: node.text } : {}),
        repeat: innermostRepeat,
        repeatFrames: ctx.repeats.map((repeat) => ({ repeat, round: repeat.round })),
        repeatKeys: ctx.repeats.map((repeat) => repeat.key),
      })
    }
  }

  walk(ast.body, { frames: [], repeats: [], foreachs: [] })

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

  const instances: import("./state.js").StepInstance[] = drafts.map((draft) => {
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
      workItem: draft.workItem,
      foreachVar: draft.foreachVar,
      foreachNodeId: draft.foreachNodeId,
      foreachs: draft.foreachFrames,
      ...(draft.askText !== undefined ? { askText: draft.askText } : {}),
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
    }
  })

  return { instances, workSet, workSets }
}
