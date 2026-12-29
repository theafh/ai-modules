/**
 * The structured snapshot both the RPC surface and the CLI render, so a client
 * and the terminal cannot drift.
 */

import { readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import {
  boundElapsedMs,
  displayStepOf,
  isActiveRun,
  readState,
  runRootOf,
  type ActivitySummary,
  type LoopRange,
  type RunState,
  type StepInstance,
} from "./state.js"
import { classify } from "./error-policy.js"
import { readQuestion } from "./inbox.js"
import { ownLaneKey } from "./lanes.js"
import type { RegistryLiveness } from "./registry.js"

export interface BudgetView {
  readonly used: number
  readonly total: number | null
}

/** One `do` loop's live work-set progress. */
export interface DoLoopView {
  readonly nodeId: string
  readonly iterations: number
  readonly handled: number
}

/** One fold-conflict resolver's dispatch and outcome, for status reads. */
export interface FoldResolverView {
  readonly step: string
  readonly lane: string
  readonly status: string
  readonly outcome?: string
  readonly sessionID?: string
  readonly tokens?: number
  readonly commits: number
  readonly paths: readonly string[]
  readonly summary?: string
}

/** One lane's fold failure or stuck retry, with a bounded error class. */
export interface LaneFoldView {
  readonly lane: string
  readonly step?: string
  readonly errorClass: string
  readonly failures: number
  readonly terminal?: boolean
}

/** One retained top-level worktree, with its path, branch, and reason. */
export interface RetainedWorktreeView {
  readonly key: string
  readonly path: string
  readonly branch: string
  readonly reason: string
}

/** One failed step's bounded diagnosis, safe to publish in status output. */
export interface FailedStepView {
  readonly id: string
  readonly verb: string
  /** The failed `StepRecord.summary`. */
  readonly summary: string
  /** The bounded response class from `classify`, never free text. */
  readonly reason: string
}

/** One parked step's question payload, rendered by status and step diagnosis. */
export interface QuestionView {
  readonly id: string
  readonly step: string
  readonly text: string
  readonly options?: readonly string[]
  readonly default?: string
  readonly context: string
}

/** Honest progress over terminal step records, current work, and the last failure. */
export interface RunProgress {
  /** Step records with status `done`. */
  readonly completed: number
  /** Step records with status `skipped`. */
  readonly skipped: number
  /** Step records with status `failed`; `abandoned` and non-terminal records count in none. */
  readonly failed: number
  /** The displayed current step's verb, or null when there is no current step. */
  readonly currentVerb: string | null
  /** The displayed current step's elapsed bound-clock milliseconds, or null. */
  readonly elapsedMs: number | null
  /** The displayed current step's bound milliseconds, or null. */
  readonly boundMs: number | null
  /**
   * The failed record at the highest instance index in `state.instances`, with
   * its one-line summary capped at 200 characters, or null when nothing failed.
   */
  readonly lastFailure: { readonly stepId: string; readonly summary: string } | null
}

export interface RunSnapshot {
  readonly id: string
  readonly status: string
  readonly stopReason?: string
  readonly stopDimension?: string
  readonly startedAt: string
  /** Milliseconds elapsed from `startedAt` to the snapshot's clock time. */
  readonly elapsedMs: number
  /**
   * Zero-based index into the expanded instance list. It names the displayed
   * step, which steps into a live `do` iteration rather than resting on its
   * pending placeholder; it is display-only and never a progress count.
   */
  readonly stepIndex: number
  readonly totalSteps: number
  /**
   * The innermost enclosing loop index at the displayed position: the `do`
   * iteration or the `repeat` round, carried apart from `currentStep` so a
   * paused or stopped run keeps its `iteration K · step N/M` label while
   * `currentStep` is null. Absent outside a loop.
   */
  readonly loopIteration?: number
  /**
   * The instance range of the loop the label names, present exactly when
   * `loopIteration` is present so `N/M` is the position within that iteration
   * or round rather than over the flat total. Absent on entries written before
   * it existed.
   */
  readonly loopRange?: LoopRange
  readonly iterations: BudgetView
  readonly wallclock: BudgetView
  readonly tokens: BudgetView
  readonly consecutiveErrors: BudgetView
  readonly currentStep: {
    id: string
    verb: string
    attempts: number
    /** Milliseconds the current step has been in flight, from its dispatch. */
    elapsedMs: number
    /** The instance's hard bound in milliseconds, so remaining time is derivable. */
    boundMs: number
    /**
     * The innermost enclosing loop index this step runs in (the `do` iteration
     * or `repeat` round), so a display can name it as `iteration K · step N/M`.
     * Absent for a step outside a loop, keeping the flat `step N/M` count.
     */
    loopIteration?: number
    /** The persisted compact child activity summary, when the child has been read. */
    activity?: ActivitySummary
  } | null
  /**
   * The displayed step's work-item id, or null when the macro binds no work
   * item. Never extracted from step arguments.
   */
  readonly currentWorkItem: string | null
  /** Counts over terminal step records, current verb with elapsed/bound, and last failure. */
  readonly progress: RunProgress
  readonly openQuestions: string[]
  /** The parked questions' full payloads, so status names what is being asked. */
  readonly questions?: readonly QuestionView[]
  /** Up to three recent failed steps, newest instance first, for status diagnosis. */
  readonly failedSteps?: readonly FailedStepView[]
  /** The progress of every live `do` loop, so a growing total is not the only read. */
  readonly loops?: readonly DoLoopView[]
  /** Fold-conflict resolvers this run dispatched, with their outcome. */
  readonly resolvers?: readonly FoldResolverView[]
  /** Failed or stuck lane folds, so an operator need not tail the log. */
  readonly folds?: readonly LaneFoldView[]
  /** Retained top-level worktrees, so an operator sees their path and branch. */
  readonly retainedWorktrees?: readonly RetainedWorktreeView[]
  /**
   * The run's registry liveness label, attached by `service.status` when a
   * registry entry names the run. `snapshotOf` never sets it, so a caller with
   * no registry keeps the unchanged snapshot.
   */
  readonly liveness?: RegistryLiveness
  /** The operator-facing recovery recipe for a stalled run, when one applies. */
  readonly recoveryHint?: string
}

/** Milliseconds elapsed from `startedAt` to `now`, never negative. */
function elapsedFrom(startedAt: string, now: number): number {
  const started = Date.parse(startedAt)
  return Number.isNaN(started) ? 0 : Math.max(0, now - started)
}

/** The failed instance at the highest index in `state.instances`, if any. */
export function lastFailedInstanceOf(state: RunState): StepInstance | undefined {
  for (let index = state.instances.length - 1; index >= 0; index -= 1) {
    const candidate = state.instances[index]
    if (state.steps[candidate.id]?.status === "failed") return candidate
  }
  return undefined
}

/** Terminal step counts over `state.steps`: `done`, `skipped`, and `failed` only. */
function terminalCountsOf(state: RunState): { completed: number; skipped: number; failed: number } {
  let completed = 0
  let skipped = 0
  let failed = 0
  for (const record of Object.values(state.steps)) {
    if (record.status === "done") completed += 1
    else if (record.status === "skipped") skipped += 1
    else if (record.status === "failed") failed += 1
  }
  return { completed, skipped, failed }
}

/** A failure summary on one line, capped at 200 characters with a trailing ellipsis. */
function failureSummaryText(summary: string): string {
  const collapsed = collapseText(summary)
  return collapsed.length > 200 ? `${collapsed.slice(0, 199)}…` : collapsed
}

/** Build the snapshot for one loaded run state at the given clock time. */
export function snapshotOf(state: RunState, runDir: string, now: number): RunSnapshot {
  // A terminal run stops accruing time at its completion tick, so elapsed and
  // wallclock usage read the completion instant rather than the query clock.
  const clock =
    !isActiveRun(state) && state.run.lastTickAt !== undefined ? state.run.lastTickAt : now
  const display = displayStepOf(state)
  const stepIndex = display.index
  const instance = state.instances[stepIndex] ?? null
  const record = instance ? state.steps[instance.id] : undefined
  // A paused or stopped run has no active step: never present a failed,
  // pending, or never-dispatched step as `current`.
  const suppressCurrent = state.run.status === "paused" || state.run.status === "stopped"
  const openQuestions: string[] = []
  const questions: QuestionView[] = []
  for (const step of Object.values(state.steps)) {
    if (step.status !== "parked") continue
    const question = readQuestion(runDir, step.id)
    if (!question) continue
    openQuestions.push(question.id)
    questions.push({
      id: question.id,
      step: question.step,
      text: question.question,
      ...(question.options !== undefined ? { options: question.options } : {}),
      ...(question.default !== undefined ? { default: question.default } : {}),
      context: question.context,
    })
  }
  // The recent-failed-steps list follows the highest-instance-index selection
  // the progress surface uses, so both surfaces name the same failed record.
  const failedSteps: FailedStepView[] = state.instances
    .map((candidate, index) => ({ candidate, index }))
    .filter(({ candidate }) => state.steps[candidate.id]?.status === "failed")
    .sort((a, b) => b.index - a.index)
    .slice(0, 3)
    .map(({ candidate }) => {
      const failed = state.steps[candidate.id]
      const summary = failed?.summary ?? ""
      const reason = classify(failed?.classifierInput ?? failed?.summary ?? "").response
      return { id: candidate.id, verb: candidate.verb, summary, reason }
    })
  const loops: DoLoopView[] = Object.values(state.doLoops ?? {}).map((loop) => ({
    nodeId: loop.nodeId,
    iterations: loop.iterations,
    handled: loop.handled.length,
  }))
  const resolverView = (resolver: {
    step: string
    lane: string
    status: string
    outcome?: string
    sessionID?: string
    tokens?: number
    commits: readonly string[]
    paths: readonly string[]
    summary?: string
  }): FoldResolverView => ({
    step: resolver.step,
    lane: resolver.lane,
    status: resolver.status,
    ...(resolver.outcome !== undefined ? { outcome: resolver.outcome } : {}),
    ...(resolver.sessionID !== undefined ? { sessionID: resolver.sessionID } : {}),
    ...(resolver.tokens !== undefined ? { tokens: resolver.tokens } : {}),
    commits: resolver.commits.length,
    paths: resolver.paths,
    ...(resolver.summary !== undefined ? { summary: resolver.summary } : {}),
  })
  const resolvers: FoldResolverView[] = [
    ...Object.values(state.steps).flatMap((step) =>
      step.foldResolver !== undefined ? [resolverView(step.foldResolver)] : [],
    ),
    ...Object.values(state.laneFolds ?? {}).flatMap((fold) =>
      fold.resolver !== undefined ? [resolverView(fold.resolver)] : [],
    ),
  ]
  const folds: LaneFoldView[] = []
  const seenLanes = new Set<string>()
  for (const [key, fold] of Object.entries(state.laneFolds ?? {})) {
    // An in-progress or resolved completion-fold carrier is not a fold failure.
    if (fold.failures === 0 && fold.terminal !== true) continue
    seenLanes.add(key)
    folds.push({
      lane: fold.lane ?? key,
      ...(fold.step !== undefined ? { step: fold.step } : {}),
      errorClass: fold.errorClass,
      failures: fold.failures,
      ...(fold.terminal === true ? { terminal: true } : {}),
    })
  }
  for (const instance of state.instances) {
    const record = state.steps[instance.id]
    if (record?.foldStatus !== "failed") continue
    const lane = ownLaneKey(instance)
    if (lane === null || seenLanes.has(lane)) continue
    seenLanes.add(lane)
    folds.push({
      lane,
      step: instance.id,
      errorClass: record.foldErrorClass ?? "git-error",
      failures: 0,
    })
  }
  const retainedWorktrees: RetainedWorktreeView[] = Object.entries(
    state.retainedWorktrees ?? {},
  ).map(([key, worktree]) => ({
    key: worktree.key ?? key,
    path: worktree.path,
    branch: worktree.branch,
    reason: worktree.reason,
  }))
  const currentStep = !suppressCurrent && instance
    ? {
        id: instance.id,
        verb: instance.verb,
        attempts: record?.attempts ?? 0,
        // The bound clock's own read: paused, awaiting-operator, and
        // child-question time are excluded, and an undispatched step is zero.
        elapsedMs: boundElapsedMs(record, now),
        boundMs: instance.boundMs,
        ...(display.loopIteration !== undefined ? { loopIteration: display.loopIteration } : {}),
        ...(record?.activity !== undefined ? { activity: record.activity } : {}),
      }
    : null
  const counts = terminalCountsOf(state)
  const lastFailed = counts.failed > 0 ? lastFailedInstanceOf(state) : undefined
  const lastFailedRecord = lastFailed ? state.steps[lastFailed.id] : undefined
  const lastFailure =
    lastFailed !== undefined
      ? { stepId: lastFailed.id, summary: failureSummaryText(lastFailedRecord?.summary ?? "") }
      : null
  return {
    id: state.run.id,
    status: state.run.status,
    ...(state.run.stopReason !== undefined ? { stopReason: state.run.stopReason } : {}),
    ...(state.run.stopDimension !== undefined ? { stopDimension: state.run.stopDimension } : {}),
    startedAt: state.run.startedAt,
    elapsedMs: elapsedFrom(state.run.startedAt, clock),
    stepIndex,
    totalSteps: state.instances.length,
    ...(display.loopIteration !== undefined ? { loopIteration: display.loopIteration } : {}),
    ...(display.loopRange !== undefined ? { loopRange: display.loopRange } : {}),
    iterations: { used: state.consumed.iterations, total: state.budget.iterations },
    wallclock: { used: Math.max(0, clock - state.budgetOrigin), total: state.budget.wallclock },
    tokens: { used: state.consumed.tokens, total: state.budget.tokens },
    consecutiveErrors: {
      used: state.consumed.consecutive_errors,
      total: state.budget.consecutive_errors,
    },
    currentStep,
    currentWorkItem: instance?.workItem?.id ?? null,
    progress: {
      ...counts,
      currentVerb: currentStep?.verb ?? null,
      elapsedMs: currentStep?.elapsedMs ?? null,
      boundMs: currentStep?.boundMs ?? null,
      lastFailure,
    },
    openQuestions,
    ...(questions.length > 0 ? { questions } : {}),
    ...(failedSteps.length > 0 ? { failedSteps } : {}),
    ...(loops.length > 0 ? { loops } : {}),
    ...(resolvers.length > 0 ? { resolvers } : {}),
    ...(folds.length > 0 ? { folds } : {}),
    ...(retainedWorktrees.length > 0 ? { retainedWorktrees } : {}),
  }
}

/** Every run directory under `root`, sorted by `run.startedAt` ascending. */
export function listRuns(root: string, now: number): RunSnapshot[] {
  const base = runRootOf(root)
  let entries: string[]
  try {
    entries = readdirSync(base)
  } catch {
    return []
  }
  const runs: RunSnapshot[] = []
  for (const entry of entries) {
    const runDir = join(base, entry)
    try {
      if (!statSync(runDir).isDirectory()) continue
    } catch {
      continue
    }
    const state = readState(runDir)
    if (!state) continue
    runs.push(snapshotOf(state, runDir, now))
  }
  runs.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
  return runs
}

/** The run whose `run.startedAt` is latest, or null when there is none. */
export function latestRun(root: string, now: number): RunSnapshot | null {
  const runs = listRuns(root, now)
  return runs.length > 0 ? runs[runs.length - 1] : null
}

/** The cross-repository finder every empty, repository-scoped answer names. */
const REGISTRY_HINT = "macro_registry lists runs across every repository"

/**
 * Name the repository a lookup searched and the finder that spans repositories,
 * so an empty answer never reads as a true negative when the run lives in
 * another checkout or worktree.
 */
export function searchedRepo(repo: string): string {
  return `in ${repo}; ${REGISTRY_HINT}`
}

export type RunResolution =
  | { readonly ok: true; readonly runId: string; readonly runDir: string }
  | { readonly ok: false; readonly error: string; readonly candidates?: string[] }

/** Resolve an exact run id or an unambiguous prefix inside `root`. */
export function resolveRun(root: string, query: string, now: number): RunResolution {
  const runs = listRuns(root, now)
  const exact = runs.find((run) => run.id === query)
  if (exact) return { ok: true, runId: exact.id, runDir: join(runRootOf(root), exact.id) }
  const matches = runs.filter((run) => run.id.startsWith(query))
  if (matches.length === 1) {
    const match = matches[0]
    return { ok: true, runId: match.id, runDir: join(runRootOf(root), match.id) }
  }
  if (matches.length === 0) {
    return { ok: false, error: `no run matches '${query}' ${searchedRepo(root)}` }
  }
  return {
    ok: false,
    error: `'${query}' is ambiguous`,
    candidates: matches.map((run) => run.id),
  }
}

/**
 * The one-based position a run has reached, clamped to its total. A run on its
 * last instance and a run positioned past the end both read `<total>/<total>`,
 * and a run with no instances reads `0/0`.
 */
export function positionOf(stepIndex: number, totalSteps: number): string {
  return `${Math.min(stepIndex + 1, totalSteps)}/${totalSteps}`
}

/**
 * The position token a status, registry, or run-list line prints: `iteration K
 * · step N/M` inside a `do` iteration or `repeat` round, where `N/M` is the
 * position within that loop's `loopRange` when present, else over the flat
 * `stepIndex`/`totalSteps` count for a legacy entry with no `loopRange`; a
 * linear run keeps `step N/M` over the instance list. A `loopIteration` without
 * `loopRange` still keeps its `iteration K` rather than dropping the loop name.
 */
export function positionLabel(
  stepIndex: number,
  totalSteps: number,
  loopIteration?: number,
  loopRange?: LoopRange,
): string {
  if (loopIteration === undefined) return `step ${positionOf(stepIndex, totalSteps)}`
  const count =
    loopRange !== undefined
      ? positionOf(stepIndex - loopRange.start, loopRange.size)
      : positionOf(stepIndex, totalSteps)
  return `iteration ${loopIteration} · step ${count}`
}

/**
 * One duration as `1m 30s`, `0s` under a minute, or `2h 5m` from an hour up, so
 * an operator reading `status` sees the elapsed time without converting.
 */
export function elapsedText(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}h ${minutes}m`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

/** A bound in minutes, as `30m` or `1.5m` for a fractional minute. */
export function boundText(ms: number): string {
  const minutes = ms / 60_000
  return Number.isInteger(minutes) ? `${minutes}m` : `${minutes.toFixed(1)}m`
}

/** Free text on one line, whitespace runs collapsed and trimmed. */
export function collapseText(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

/** A resolver summary on one line, whitespace runs collapsed and capped at 80 characters. */
function summaryText(summary: string): string {
  const collapsed = collapseText(summary)
  return collapsed.length > 80 ? `${collapsed.slice(0, 80)}…` : collapsed
}

/** Render an activity instant as ISO time, or the raw finite number when outside Date range. */
function activityTimeText(at: number | null): string {
  if (at === null) return "none"
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? String(at) : date.toISOString()
}

/** Render one snapshot as the text both the CLI and the command print. */
export function formatSnapshot(snapshot: RunSnapshot): string {
  const budget = (label: string, used: number, total: number | null) =>
    `${label} ${used}/${total === null ? "unbounded" : total}`
  const stopDetail =
    snapshot.stopReason !== undefined
      ? snapshot.stopDimension !== undefined
        ? ` (${snapshot.stopReason}: ${snapshot.stopDimension})`
        : ` (${snapshot.stopReason})`
      : ""
  const lines = [
    `run ${snapshot.id} status ${snapshot.status}${stopDetail}${
      snapshot.liveness !== undefined ? ` ${snapshot.liveness}` : ""
    }${
      snapshot.recoveryHint !== undefined ? `; ${snapshot.recoveryHint}` : ""
    }`,
    `${positionLabel(
      snapshot.stepIndex,
      snapshot.totalSteps,
      snapshot.loopIteration ?? snapshot.currentStep?.loopIteration,
      snapshot.loopRange,
    )} elapsed ${elapsedText(snapshot.elapsedMs)}`,
    `budget ${budget("iterations", snapshot.iterations.used, snapshot.iterations.total)} wallclock ${elapsedText(
      snapshot.wallclock.used,
    )}/${snapshot.wallclock.total === null ? "unbounded" : boundText(snapshot.wallclock.total)} ${budget(
      "tokens",
      snapshot.tokens.used,
      snapshot.tokens.total,
    )} ${budget(
      "consecutive_errors",
      snapshot.consecutiveErrors.used,
      snapshot.consecutiveErrors.total,
    )}`,
  ]
  if (snapshot.currentStep) {
    lines.push(
      `current ${snapshot.currentStep.id} ${snapshot.currentStep.verb} attempts ${
        snapshot.currentStep.attempts
      } elapsed ${elapsedText(snapshot.currentStep.elapsedMs)} bound ${boundText(
        snapshot.currentStep.boundMs,
      )}`,
    )
    if (snapshot.currentStep.activity !== undefined) {
      const activity = snapshot.currentStep.activity
      lines.push(
        `activity at ${activityTimeText(activity.at)} tool ${
          activity.tool ?? "none"
        } excerpt ${activity.excerpt === "" ? "none" : activity.excerpt}`,
      )
    }
  }
  lines.push(`work item ${snapshot.currentWorkItem ?? "none"}`)
  lines.push(
    `progress completed ${snapshot.progress.completed} skipped ${snapshot.progress.skipped} failed ${snapshot.progress.failed}`,
  )
  if (snapshot.progress.lastFailure !== null) {
    lines.push(
      `last failure ${snapshot.progress.lastFailure.stepId} ${snapshot.progress.lastFailure.summary}`,
    )
  }
  for (const loop of snapshot.loops ?? []) {
    lines.push(`loop ${loop.nodeId} iterations ${loop.iterations} handled ${loop.handled}`)
  }
  for (const resolver of snapshot.resolvers ?? []) {
    lines.push(
      `resolver ${resolver.step} ${resolver.lane} ${resolver.status}${
        resolver.outcome !== undefined ? ` (${resolver.outcome})` : ""
      } commits ${resolver.commits}${
        resolver.tokens !== undefined ? ` tokens ${resolver.tokens}` : ""
      }${resolver.sessionID !== undefined ? ` session ${resolver.sessionID}` : ""}${
        resolver.summary !== undefined ? ` summary ${summaryText(resolver.summary)}` : ""
      }`,
    )
  }
  for (const fold of snapshot.folds ?? []) {
    lines.push(
      `fold ${fold.lane}${fold.step !== undefined ? ` ${fold.step}` : ""} ${fold.errorClass} retries ${
        fold.failures
      }${fold.terminal === true ? " terminal" : ""}`,
    )
  }
  for (const worktree of snapshot.retainedWorktrees ?? []) {
    lines.push(`worktree ${worktree.path} ${worktree.branch} ${worktree.reason}`)
  }
  const detailedQuestions = new Set<string>()
  for (const question of snapshot.questions ?? []) {
    detailedQuestions.add(question.id)
    lines.push(`question ${question.id} ${collapseText(question.text)}`)
    if (question.options !== undefined && question.options.length > 0) {
      lines.push(
        `question ${question.id} options ${collapseText(question.options.join(", "))}`,
      )
    }
    if (question.default !== undefined) {
      lines.push(`question ${question.id} default ${collapseText(question.default)}`)
    }
    const context = collapseText(question.context)
    if (context.length > 0) {
      lines.push(`question ${question.id} context ${context}`)
    }
  }
  for (const question of snapshot.openQuestions) {
    if (!detailedQuestions.has(question)) lines.push(`question ${question}`)
  }
  for (const failed of snapshot.failedSteps ?? []) {
    lines.push(
      `failed ${failed.id} ${failed.verb} summary ${collapseText(failed.summary)} reason ${failed.reason}`,
    )
  }
  return lines.join("\n")
}

/**
 * Render a run list as one line per run. An empty list names `repo`, the
 * repository searched, so it never reads as a true negative for a run elsewhere.
 */
export function formatRunList(runs: readonly RunSnapshot[], repo: string): string {
  if (runs.length === 0) return `no runs ${searchedRepo(repo)}`
  return runs
    .map((run) => {
      const next = run.currentStep ? `${run.currentStep.verb} ${run.currentStep.id}` : "none"
      const elapsed = run.currentStep ? ` ${elapsedText(run.currentStep.elapsedMs)}` : ""
      const position = positionLabel(
        run.stepIndex,
        run.totalSteps,
        run.loopIteration ?? run.currentStep?.loopIteration,
        run.loopRange,
      )
      return `${run.id} ${run.status} ${position} ${next}${elapsed}`
    })
    .join("\n")
}
