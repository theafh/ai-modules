/**
 * Hot swap: reload a running macro's spec at the next tick and apply the new
 * plan to the work the run has not started.
 *
 * The plan in `state.json` is the only truth a tick executes, so an edit applies
 * only when this module adopts it. It runs after `reconcile` (so an in-flight
 * child keeps the bound it was dispatched with) and before the tick settles and
 * schedules anything, so the rest of the tick already reads the new plan.
 *
 * An edit may add files to iterate over, refine a pending step or an editable
 * `do` body, change a loop's `until` or round cap, append steps after executed
 * work, widen the budget, and change a step's bound. It may never rewrite
 * executed or in-flight work: every non-pending instance must survive the
 * re-expansion with an equal definition (bounds excluded), or the whole swap is
 * refused and retried on the next tick. A bounds-only edit is the one exception:
 * it applies to frozen work, in flight and pending alike, so an operator can
 * extend a too-short bound before it kills a live child.
 */

import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { writeJsonAtomic } from "./atomic.js"
import { exceedsBudget } from "./budget.js"
import { grantDoResumeRound } from "./do-loop.js"
import { expand, ZeroItemLaneError, type Expansion } from "./expander.js"
import { parseDuration, type MacroAst, type MacroNode, type ParamValues } from "./language/ast.js"
import { MacroParseError, parse } from "./language/parser.js"
import { resolveParamValues } from "./run.js"
import {
  appendLog,
  isTerminalStatus,
  newStepRecord,
  readSpec,
  specPath,
  specSnapshotKey,
  writeSpecSnapshot,
  writeState,
  type DoLoopRecord,
  type EnclosingRepeat,
  type RepeatFrameInfo,
  type RunState,
  type StepInstance,
  type StepRecord,
} from "./state.js"

/** One repeat's current metadata, read from the AST or the carried frames. */
interface RepeatMeta {
  readonly until: string
  readonly onUnmet: string
  readonly maxRounds: number
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The spec file a run executes, with a relative `specPath` resolved against the repo. */
function specFilePath(state: RunState): string {
  return resolve(state.run.repo, state.run.specPath)
}

/** Clamp every block width to 1, exactly as `startRun` does for a non-git run. */
function clampWidth(instance: StepInstance): StepInstance {
  return {
    ...instance,
    blocks: (instance.blocks ?? []).map((block) => ({ ...block, width: 1 })),
  }
}

/** The repeat frames an instance sits inside, with their absolute array bounds. */
function framesOf(instance: StepInstance): readonly EnclosingRepeat[] {
  if (instance.enclosing !== undefined && instance.enclosing.length > 0) return instance.enclosing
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

/** The bound a step carries when its node omits one, matching `expand`. */
const DEFAULT_BOUND_MS = 30 * 60 * 1000

/**
 * A `do` body with every step's `bound` field removed, recursing through nested
 * `foreach`, `repeat`, and `do` bodies. A bound is a timing value rather than
 * structure, so a bounds-only edit must not change the structural key.
 */
function withoutBounds(nodes: readonly MacroNode[]): unknown[] {
  return nodes.map((node) => {
    if (node.kind === "step") {
      return {
        kind: node.kind,
        id: node.id,
        verb: node.verb,
        skill: node.skill,
        args: node.args,
        on_error: node.on_error,
      }
    }
    if (node.kind === "command") {
      return {
        kind: node.kind,
        id: node.id,
        shell: node.shell,
        ...(node.cwd !== undefined ? { cwd: node.cwd } : {}),
        command: node.command,
        on_error: node.on_error,
      }
    }
    if ("body" in node) return { ...node, body: withoutBounds(node.body) }
    return node
  })
}

/** Every step node's parsed bound in a body, recursing through nested blocks. */
function collectStepBounds(nodes: readonly MacroNode[], out: Map<string, number>): void {
  for (const node of nodes) {
    if (node.kind === "step" || node.kind === "command") {
      out.set(node.id, parseDuration(node.bound) ?? DEFAULT_BOUND_MS)
      continue
    }
    if ("body" in node) collectStepBounds(node.body, out)
  }
}

/**
 * The definition an instance must keep across a reload while it is frozen. It
 * carries every field a child's brief and its scheduler position depend on, and
 * excludes the absolute array indices and the repeat metadata (`until`,
 * `onUnmet`, `maxRounds`), which an edit may change on an executed loop. It also
 * excludes every bound — the instance's own `boundMs` and the `bound` of every
 * step in a `do` body — so a bounds-only edit applies to frozen work while every
 * other rewrite is still refused.
 *
 * `nodeId` is part of the key because the merge identity is the instance id: a
 * renumbered node means a step was inserted before executed work, which must be
 * refused even when the inserted step happens to look identical.
 */
function worktreeFrameKey(instance: StepInstance): string {
  return JSON.stringify(
    (instance.foreachs ?? [])
      .filter((frame) => frame.kind === "worktree")
      .map((frame) => ({
        id: frame.id,
        name: frame.name ?? null,
        retain: frame.retain === true,
      })),
  )
}

function structuralKey(instance: StepInstance): string {
  return JSON.stringify({
    nodeId: instance.nodeId,
    verb: instance.verb,
    skill: instance.skill,
    args: instance.args,
    onError: instance.onError,
    lane: instance.lane,
    frames: instance.frames,
    workItem:
      instance.workItem === null
        ? null
        : { id: instance.workItem.id, path: instance.workItem.path ?? null },
    foreachVar: instance.foreachVar,
    foreachNodeId: instance.foreachNodeId ?? null,
    worktreeFrames: worktreeFrameKey(instance),
    askText: instance.askText ?? null,
    commandShell: instance.commandShell ?? null,
    commandCwd: instance.commandCwd ?? null,
    commandText: instance.commandText ?? null,
    blocks: (instance.blocks ?? []).map((block) => ({
      nodeId: block.nodeId,
      instKey: block.instKey,
      width: block.width,
      frameDepth: block.frameDepth,
      nonCapping: block.nonCapping === true,
    })),
    do:
      instance.do === undefined
        ? null
        : {
            selector: instance.do.selector,
            varName: instance.do.varName,
            body: withoutBounds(instance.do.body),
          },
    doIteration: instance.doIteration ?? null,
  })
}

/**
 * Recompute every absolute index an instance carries from the merged order,
 * mirroring the bound computation in `buildInstances`. A carried `do` iteration
 * and any new suffix shift the bounds the scheduler and `evaluatePredicate`
 * read, so the merged list must be re-indexed before it is persisted.
 */
function reindex(instances: readonly StepInstance[]): StepInstance[] {
  const roundBounds = new Map<string, { start: number; end: number }>()
  const repeatBounds = new Map<string, number>()
  instances.forEach((instance, index) => {
    const frames = framesOf(instance)
    for (const frame of frames) {
      const roundKey = `${frame.repeat.key}#${frame.repeat.round}`
      const bounds = roundBounds.get(roundKey)
      if (bounds) bounds.end = index
      else roundBounds.set(roundKey, { start: index, end: index })
    }
    for (const frame of frames) repeatBounds.set(frame.repeat.key, index)
    if (instance.repeat) repeatBounds.set(instance.repeat.key, index)
  })
  return instances.map((instance) => {
    const repeat = instance.repeat
    const round = repeat ? roundBounds.get(`${repeat.key}#${repeat.round}`) : undefined
    const enclosing = instance.enclosing?.map((frame) => {
      const bounds = roundBounds.get(`${frame.repeat.key}#${frame.repeat.round}`)
      return {
        ...frame,
        roundStartIndex: bounds ? bounds.start : -1,
        roundEndIndex: bounds ? bounds.end : -1,
        repeatEndIndex: repeatBounds.get(frame.repeat.key) ?? -1,
      }
    })
    return {
      ...instance,
      roundStartIndex: round ? round.start : -1,
      roundEndIndex: round ? round.end : -1,
      repeatEndIndex: repeat ? (repeatBounds.get(repeat.key) ?? -1) : -1,
      ...(enclosing !== undefined ? { enclosing } : {}),
    }
  })
}

/** Collect every `repeat` node's metadata by node id, `do` bodies included. */
function collectRepeatNodes(nodes: readonly MacroNode[], out: Map<string, RepeatMeta>): void {
  for (const node of nodes) {
    if (node.kind === "repeat") {
      out.set(node.id, { until: node.until, onUnmet: node.on_unmet, maxRounds: node.max_rounds })
      collectRepeatNodes(node.body, out)
      continue
    }
    if (node.kind === "foreach" || node.kind === "do" || node.kind === "worktree") {
      collectRepeatNodes(node.body, out)
    }
  }
}

/**
 * Copy a recorded worktree retention reason from the prior instance onto the
 * re-expanded worktree frame, so a reload after a retention keeps the frame's
 * reason while the structural key ignores it.
 */
function carryRetainedReasons(
  instances: readonly StepInstance[],
  oldById: ReadonlyMap<string, StepInstance>,
): StepInstance[] {
  return instances.map((instance) => {
    const before = oldById.get(instance.id)
    if (before === undefined) return instance
    const reasons = new Map<string, string>()
    for (const frame of before.foreachs ?? []) {
      if (frame.kind === "worktree" && frame.retainedReason !== undefined) {
        reasons.set(`${frame.id}/wt-${frame.name ?? ""}`, frame.retainedReason)
      }
    }
    if (reasons.size === 0) return instance
    return {
      ...instance,
      foreachs: (instance.foreachs ?? []).map((frame) => {
        if (frame.kind !== "worktree" || frame.retainedReason !== undefined) return frame
        const reason = reasons.get(`${frame.id}/wt-${frame.name ?? ""}`)
        return reason === undefined ? frame : { ...frame, retainedReason: reason }
      }),
    }
  })
}

/** The repeat metadata the stored instances carry, keyed by repeat key. */
function repeatMetaOf(instances: readonly StepInstance[]): Map<string, RepeatMeta> {
  const meta = new Map<string, RepeatMeta>()
  for (const instance of instances) {
    for (const frame of framesOf(instance)) {
      if (meta.has(frame.repeat.key)) continue
      meta.set(frame.repeat.key, {
        until: frame.repeat.until,
        onUnmet: frame.repeat.onUnmet,
        maxRounds: frame.repeat.maxRounds,
      })
    }
  }
  return meta
}

/** Every distinct repeat key present in an instance list. */
function repeatKeysOf(instances: readonly StepInstance[]): Set<string> {
  const keys = new Set<string>()
  for (const instance of instances) {
    for (const frame of framesOf(instance)) keys.add(frame.repeat.key)
  }
  return keys
}

/**
 * Whether a repeat has exited, read from `decidedRounds` alone: some round `r`
 * exists such that `key#r` through `key#maxRounds` are all decided. `exitRepeat`
 * records exactly that contiguous run from the round it exits at, so a repeat
 * that ran out its `until` with rounds left (only its own `#round` recorded) is
 * decided but not exited.
 */
function repeatExited(decided: ReadonlySet<string>, key: string, maxRounds: number): boolean {
  if (maxRounds < 1) return false
  for (let start = 1; start <= maxRounds; start++) {
    let contiguous = true
    for (let round = start; round <= maxRounds; round++) {
      if (!decided.has(`${key}#${round}`)) {
        contiguous = false
        break
      }
    }
    if (contiguous) return true
  }
  return false
}

/** Mark every pending record in a repeat's newly materialized rounds `skipped`. */
function markRoundsSkipped(
  instances: readonly StepInstance[],
  steps: Record<string, StepRecord>,
  key: string,
  from: number,
  to: number,
): void {
  for (const instance of instances) {
    for (const frame of framesOf(instance)) {
      if (frame.repeat.key !== key) continue
      if (frame.repeat.round < from || frame.repeat.round > to) continue
      const record = steps[instance.id]
      if (record !== undefined && record.status === "pending") record.status = "skipped"
    }
  }
}

/** Write a repeat's current `until`, `onUnmet`, and `maxRounds` onto an instance. */
function refreshRepeatMetadata(
  instance: StepInstance,
  metaFor: (key: string) => RepeatMeta | undefined,
): StepInstance {
  const refresh = (repeat: RepeatFrameInfo): RepeatFrameInfo => {
    const meta = metaFor(repeat.key)
    return meta === undefined
      ? repeat
      : { ...repeat, until: meta.until, onUnmet: meta.onUnmet, maxRounds: meta.maxRounds }
  }
  const enclosing = instance.enclosing?.map((frame) => ({ ...frame, repeat: refresh(frame.repeat) }))
  return {
    ...instance,
    repeat: instance.repeat ? refresh(instance.repeat) : null,
    ...(enclosing !== undefined ? { enclosing } : {}),
  }
}

/** The parameters the stored run values still supply for the new spec's declarations. */
function storedParams(values: ParamValues | undefined, ast: MacroAst): ParamValues {
  const declared = new Set(ast.params.map((param) => param.name))
  const kept: Record<string, string> = Object.create(null)
  for (const [name, value] of Object.entries(values ?? {})) {
    if (declared.has(name)) kept[name] = value
  }
  return kept
}

function rejectFrozen(runDir: string, now: number, step: string): void {
  appendLog(runDir, { event: "hot_swap_rejected", reason: "frozen", step }, now)
}

/** One frozen step a candidate spec would rewrite, named by its id and verb. */
export interface FrozenViolation {
  readonly id: string
  readonly verb: string
}

/** The result of preflighting a candidate spec against one run's frozen work. */
export type PreflightHotSwapResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly violations: readonly FrozenViolation[] }
  | { readonly ok: false; readonly error: string }

/** The frozen set of a run: every non-pending record plus a live `do` placeholder. */
function frozenSetOf(state: RunState): Set<string> {
  const frozen = new Set<string>()
  for (const instance of state.instances) {
    if ((state.steps[instance.id]?.status ?? "pending") !== "pending") frozen.add(instance.id)
  }
  for (const instance of state.instances) {
    if (instance.verb !== "do") continue
    const loop = state.doLoops?.[instance.id]
    if (loop === undefined || loop.iterations <= 0) continue
    const inFlight = state.instances.some(
      (other) =>
        other.doIteration?.placeholderId === instance.id &&
        other.doIteration.iteration === loop.iterations &&
        !isTerminalStatus(state.steps[other.id]?.status ?? "pending"),
    )
    if (inFlight) frozen.add(instance.id)
  }
  return frozen
}

/**
 * Every frozen step whose structural definition the re-expansion changed. Both
 * `hotSwap` and the `validate` preflight call this one comparison, so the
 * reload's frozen boundary and the preflight refusal cannot drift; a pinned
 * spec snapshot resolves inside `structuralKey` for both.
 */
function frozenViolationsOf(
  state: RunState,
  frozen: ReadonlySet<string>,
  expandedById: ReadonlyMap<string, StepInstance>,
  oldById: ReadonlyMap<string, StepInstance>,
): FrozenViolation[] {
  const violations: FrozenViolation[] = []
  for (const id of frozen) {
    const before = oldById.get(id)
    if (before === undefined) continue
    if (before.doIteration !== undefined) {
      const placeholder = expandedById.get(before.doIteration.placeholderId)
      if (
        placeholder === undefined ||
        placeholder.nodeId !== before.doIteration.nodeId ||
        worktreeFrameKey(before) !== worktreeFrameKey(placeholder)
      ) {
        violations.push({ id, verb: before.verb })
      }
      continue
    }
    const after = expandedById.get(id)
    if (after === undefined || structuralKey(after) !== structuralKey(before)) {
      violations.push({ id, verb: before.verb })
    }
  }
  return violations
}

/**
 * Preflight a candidate source against one run's frozen work without writing
 * any state: the same parse, parameter resolution, expansion, and frozen-set
 * comparison `hotSwap` performs before it applies a reload.
 */
export function preflightHotSwap(state: RunState, source: string): PreflightHotSwapResult {
  let ast: MacroAst
  try {
    ast = parse(source).ast
  } catch (error) {
    return {
      ok: false,
      error: error instanceof MacroParseError ? error.message : messageOf(error),
    }
  }
  let paramValues: ParamValues
  try {
    paramValues = resolveParamValues(ast.params, storedParams(state.run.paramValues, ast))
  } catch (error) {
    return { ok: false, error: messageOf(error) }
  }
  let expansion: Expansion
  try {
    expansion = expand(ast, state.run.repo, paramValues)
  } catch (error) {
    return { ok: false, error: messageOf(error) }
  }
  const expanded = state.run.isGit === false ? expansion.instances.map(clampWidth) : expansion.instances
  const oldById = new Map(state.instances.map((instance) => [instance.id, instance]))
  const expandedById = new Map(expanded.map((instance) => [instance.id, instance]))
  const violations = frozenViolationsOf(state, frozenSetOf(state), expandedById, oldById)
  return violations.length === 0 ? { ok: true } : { ok: false, violations }
}

/**
 * Lift a budget pause when the reloaded budget no longer excludes the run, and
 * give every `do` loop sitting at its round cap the same one-round grant an
 * explicit resume makes, so the widened budget reaches the next iteration on
 * this tick instead of ending the loop with `on_unmet`.
 */
export function liftBudgetPause(state: RunState, runDir: string, now: number): void {
  if (state.run.status !== "paused" || state.run.stopReason !== "budget") return
  const exceeded = exceedsBudget(
    { budget: state.budget, wallclockOrigin: state.budgetOrigin, consumed: state.consumed },
    now,
  )
  if (exceeded !== null) return
  delete state.run.stopReason
  delete state.run.stopDimension
  state.run.status = "running"
  for (const instance of state.instances) {
    if (instance.verb !== "do") continue
    if (state.steps[instance.id]?.status !== "pending") continue
    grantDoResumeRound(state, runDir, instance, now)
  }
}

/**
 * Reload the run's spec when its text changed, and adopt the new plan for every
 * piece of work the run has not started. A refused swap writes no state and
 * leaves the hash untouched, so the next tick retries it.
 */
export function hotSwap(state: RunState, runDir: string, now: number): void {
  if (
    state.run.status === "done" ||
    state.run.status === "failed" ||
    state.run.status === "stopped"
  ) {
    return
  }

  const path = specFilePath(state)
  let source: string
  try {
    source = readFileSync(path, "utf8")
  } catch (error) {
    appendLog(runDir, { event: "hot_swap_unreadable", spec: path, error: messageOf(error) }, now)
    return
  }

  const sourceHash = createHash("sha256").update(source).digest("hex")
  // A run created before the field existed reads its baseline from `spec.json`,
  // so an upgraded run needs no version bump and no first-tick rewrite.
  const applied = state.run.appliedSpecHash ?? readSpec(runDir)?.sourceHash
  if (applied === undefined || applied === sourceHash) return

  let ast: MacroAst
  try {
    ast = parse(source).ast
  } catch (error) {
    appendLog(
      runDir,
      {
        event: "hot_swap_rejected",
        reason: "parse",
        error: error instanceof MacroParseError ? error.message : messageOf(error),
      },
      now,
    )
    return
  }

  let paramValues: ParamValues
  try {
    paramValues = resolveParamValues(ast.params, storedParams(state.run.paramValues, ast))
  } catch (error) {
    appendLog(
      runDir,
      { event: "hot_swap_rejected", reason: "params", error: messageOf(error) },
      now,
    )
    return
  }

  let expansion: Expansion
  try {
    expansion = expand(ast, state.run.repo, paramValues)
  } catch (error) {
    appendLog(
      runDir,
      {
        event: "hot_swap_rejected",
        reason: error instanceof ZeroItemLaneError ? "zero_item_lane" : "expand",
        error: messageOf(error),
      },
      now,
    )
    return
  }
  const snapshotKey = specSnapshotKey(sourceHash)
  const expanded = (
    state.run.isGit === false ? expansion.instances.map(clampWidth) : expansion.instances
  ).map((instance) => ({ ...instance, argsSpecHash: snapshotKey }))
  const oldById = new Map(state.instances.map((instance) => [instance.id, instance]))
  const expandedById = new Map(expanded.map((instance) => [instance.id, instance]))

  // Step 1: the frozen set. Every non-pending record is frozen, and a `do`
  // placeholder is frozen while its current iteration still has live work.
  const frozen = frozenSetOf(state)

  // Step 2: refuse a rewrite of frozen work as a whole. A spliced `do`
  // iteration is never emitted by `expand`, so it is validated through its
  // surviving placeholder and carried over below.
  const violations = frozenViolationsOf(state, frozen, expandedById, oldById)
  if (violations.length > 0) {
    rejectFrozen(runDir, now, violations[0].id)
    return
  }

  // Step 3: merge in document order, carrying each editable `do` loop's already
  // spliced iterations immediately after its placeholder, then re-index.
  const merged: StepInstance[] = []
  for (const instance of expanded) {
    // Frozen work keeps the snapshot pin it was originally expanded against;
    // its structural definition matched, and only a bounds-only edit may change
    // its bound, which the expanded instance already carries.
    const old = oldById.get(instance.id)
    merged.push(
      old !== undefined && frozen.has(instance.id) && old.argsSpecHash !== undefined
        ? { ...instance, argsSpecHash: old.argsSpecHash }
        : instance,
    )
    if (instance.verb !== "do") continue
    const loop = state.doLoops?.[instance.id]
    if (loop === undefined || loop.iterations <= 0) continue
    const carried = state.instances
      .filter((before) => before.doIteration?.placeholderId === instance.id)
      .sort((a, b) => (a.doIteration?.iteration ?? 0) - (b.doIteration?.iteration ?? 0))
    merged.push(...carried)
  }
  // A carried `do` iteration keeps the `boundMs` it was expanded with, so it
  // would miss a bounds-only edit to its body step. The placeholder's new
  // `do.body` is the authority for every step it will splice, so each carried
  // instance takes its bound from the matching step there. An expanded instance
  // already carries it, and a carried instance whose node the new body no longer
  // names keeps its own, because its structural key already had to match.
  const bodyBounds = new Map<string, number>()
  for (const instance of merged) {
    if (instance.verb === "do" && instance.do !== undefined) {
      collectStepBounds(instance.do.body, bodyBounds)
    }
  }
  const bounded = merged.map((instance) => {
    if (instance.doIteration === undefined) return instance
    const boundMs = bodyBounds.get(instance.nodeId)
    return boundMs === undefined ? instance : { ...instance, boundMs }
  })
  const instances = reindex(bounded)
  const mergedById = new Map(instances.map((instance) => [instance.id, instance]))

  // Step 4: reconcile records. A frozen record is kept verbatim; a surviving
  // pending id whose structure changed gets a fresh record, so a refined step
  // starts a new attempt and retry counter; an unchanged pending record is kept,
  // so a provider backoff or a fresh-retry survives a no-op reload, and a
  // bounds-only edit keeps it too because the structural key excludes the bound.
  const steps: Record<string, StepRecord> = {}
  let added = 0
  let changed = 0
  for (const instance of instances) {
    const prior = state.steps[instance.id]
    if (prior === undefined) {
      steps[instance.id] = newStepRecord(runDir, instance.id)
      added += 1
      continue
    }
    if (frozen.has(instance.id)) {
      steps[instance.id] = prior
      continue
    }
    const before = oldById.get(instance.id)
    if (before !== undefined && structuralKey(before) !== structuralKey(instance)) {
      steps[instance.id] = newStepRecord(runDir, instance.id)
      changed += 1
      continue
    }
    steps[instance.id] = prior
  }
  let removed = 0
  for (const instance of state.instances) {
    if (mergedById.has(instance.id)) continue
    if ((state.steps[instance.id]?.status ?? "pending") === "pending") removed += 1
  }

  // Step 5: repeat metadata and decided rounds. A changed `until`, `onUnmet`, or
  // `maxRounds` re-decides a repeat that has not exited; an exited repeat keeps
  // its entries, and a widened cap extends them so it stays exited.
  const repeatNodes = new Map<string, RepeatMeta>()
  collectRepeatNodes(ast.body, repeatNodes)
  const beforeMeta = repeatMetaOf(state.instances)
  const afterKeys = repeatKeysOf(instances)
  const metaFor = (key: string): RepeatMeta | undefined => {
    const separator = key.indexOf("|")
    const nodeId = separator < 0 ? key : key.slice(0, separator)
    return repeatNodes.get(nodeId) ?? beforeMeta.get(key)
  }
  const exhausted = new Set(state.exhaustedRepeats ?? [])
  const decided = new Set(state.decidedRounds ?? [])
  for (const entry of [...decided]) {
    const separator = entry.lastIndexOf("#")
    const key = separator < 0 ? "" : entry.slice(0, separator)
    const round = Number(entry.slice(separator + 1))
    const meta = separator < 0 ? undefined : metaFor(key)
    if (
      meta === undefined ||
      !afterKeys.has(key) ||
      !Number.isInteger(round) ||
      round < 1 ||
      round > meta.maxRounds
    ) {
      decided.delete(entry)
    }
  }
  // A repeat the reload removed can no longer be exhausted, so its record goes
  // beside the decided entries the same reload pruned.
  for (const key of [...exhausted]) {
    if (!afterKeys.has(key)) exhausted.delete(key)
  }
  const widened: Array<{ key: string; from: number; to: number }> = []
  for (const key of afterKeys) {
    const meta = metaFor(key)
    const before = beforeMeta.get(key)
    if (meta === undefined || before === undefined) continue
    const metaChanged =
      before.until !== meta.until ||
      before.onUnmet !== meta.onUnmet ||
      before.maxRounds !== meta.maxRounds
    if (!metaChanged) continue
    // An `on_unmet: stop` repeat that ran out its cap has no exit to keep: the
    // rounds a widened cap materializes are fresh work, so dropping its decided
    // entries lets them stay pending instead of extending the skip over them.
    if (exhausted.has(key) && meta.maxRounds > before.maxRounds) {
      for (const entry of [...decided]) {
        if (entry.startsWith(`${key}#`)) decided.delete(entry)
      }
      exhausted.delete(key)
      continue
    }
    if (!repeatExited(decided, key, before.maxRounds)) {
      for (const entry of [...decided]) {
        if (entry.startsWith(`${key}#`)) decided.delete(entry)
      }
      continue
    }
    if (meta.maxRounds > before.maxRounds) {
      for (let round = before.maxRounds + 1; round <= meta.maxRounds; round++) {
        decided.add(`${key}#${round}`)
      }
      widened.push({ key, from: before.maxRounds + 1, to: meta.maxRounds })
    }
  }
  for (const range of widened) {
    markRoundsSkipped(instances, steps, range.key, range.from, range.to)
  }

  // A `do` loop record outlives a reload only while its placeholder survives as
  // the same node, so a renumbered pending loop never inherits a stale decision.
  const doLoops: Record<string, DoLoopRecord> = {}
  for (const [id, loop] of Object.entries(state.doLoops ?? {})) {
    const instance = mergedById.get(id)
    if (instance?.verb === "do" && instance.nodeId === loop.nodeId) doLoops[id] = loop
  }

  const refreshed = carryRetainedReasons(
    instances.map((instance) => refreshRepeatMetadata(instance, metaFor)),
    oldById,
  )

  state.run.appliedSpecHash = sourceHash
  state.run.paramValues = paramValues
  state.run.workSet = expansion.workSet
  state.run.workSets = expansion.workSets
  state.instances = refreshed
  state.steps = steps
  state.doLoops = doLoops
  state.decidedRounds = [...decided]
  state.exhaustedRepeats = [...exhausted]
  // Copying the budget without resetting `consumed` or `budgetOrigin` lets an
  // operator widen a dimension mid-run; `liftBudgetPause` releases a budget pause
  // the widened budget now covers.
  state.budget = ast.budget

  const specDocument = { ...ast, sourceHash, paramValues }
  writeJsonAtomic(specPath(runDir), specDocument)
  writeSpecSnapshot(runDir, snapshotKey, specDocument)
  appendLog(
    runDir,
    {
      event: "hot_swap",
      from: applied,
      to: sourceHash,
      added,
      removed,
      changed,
      iterations: state.consumed.iterations,
    },
    now,
  )
  liftBudgetPause(state, runDir, now)
  writeState(runDir, state)
}
