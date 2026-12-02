/**
 * The structured snapshot both the RPC surface and the CLI render, so a client
 * and the terminal cannot drift.
 */

import { readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { readState, runRootOf, type RunState } from "./state.js"
import { readQuestion } from "./inbox.js"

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

export interface RunSnapshot {
  readonly id: string
  readonly status: string
  readonly stopReason?: string
  readonly startedAt: string
  /** Zero-based index into the expanded instance list. */
  readonly stepIndex: number
  readonly totalSteps: number
  readonly iterations: BudgetView
  readonly wallclock: BudgetView
  readonly tokens: BudgetView
  readonly consecutiveErrors: BudgetView
  readonly currentStep: { id: string; verb: string; attempts: number } | null
  readonly openQuestions: string[]
  /** The progress of every live `do` loop, so a growing total is not the only read. */
  readonly loops?: readonly DoLoopView[]
}

/** Build the snapshot for one loaded run state at the given clock time. */
export function snapshotOf(state: RunState, runDir: string, now: number): RunSnapshot {
  const instance = state.instances[state.cursor] ?? null
  const record = instance ? state.steps[instance.id] : undefined
  const openQuestions: string[] = []
  for (const step of Object.values(state.steps)) {
    if (step.status !== "parked") continue
    const question = readQuestion(runDir, step.id)
    if (question) openQuestions.push(question.id)
  }
  const loops: DoLoopView[] = Object.values(state.doLoops ?? {}).map((loop) => ({
    nodeId: loop.nodeId,
    iterations: loop.iterations,
    handled: loop.handled.length,
  }))
  return {
    id: state.run.id,
    status: state.run.status,
    ...(state.run.stopReason !== undefined ? { stopReason: state.run.stopReason } : {}),
    startedAt: state.run.startedAt,
    stepIndex: state.cursor,
    totalSteps: state.instances.length,
    iterations: { used: state.consumed.iterations, total: state.budget.iterations },
    wallclock: { used: Math.max(0, now - state.budgetOrigin), total: state.budget.wallclock },
    tokens: { used: state.consumed.tokens, total: state.budget.tokens },
    consecutiveErrors: {
      used: state.consumed.consecutive_errors,
      total: state.budget.consecutive_errors,
    },
    currentStep: instance
      ? { id: instance.id, verb: instance.verb, attempts: record?.attempts ?? 0 }
      : null,
    openQuestions,
    ...(loops.length > 0 ? { loops } : {}),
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
  if (matches.length === 0) return { ok: false, error: `no run matches '${query}'` }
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
function positionOf(stepIndex: number, totalSteps: number): string {
  return `${Math.min(stepIndex + 1, totalSteps)}/${totalSteps}`
}

/** Render one snapshot as the text both the CLI and the command print. */
export function formatSnapshot(snapshot: RunSnapshot): string {
  const budget = (label: string, used: number, total: number | null) =>
    `${label} ${used}/${total === null ? "unbounded" : total}`
  const lines = [
    `run ${snapshot.id} status ${snapshot.status}${
      snapshot.stopReason ? ` (${snapshot.stopReason})` : ""
    }`,
    `step ${positionOf(snapshot.stepIndex, snapshot.totalSteps)}`,
    `budget ${budget("iterations", snapshot.iterations.used, snapshot.iterations.total)} ${budget(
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
      `current ${snapshot.currentStep.id} ${snapshot.currentStep.verb} attempts ${snapshot.currentStep.attempts}`,
    )
  }
  for (const loop of snapshot.loops ?? []) {
    lines.push(`loop ${loop.nodeId} iterations ${loop.iterations} handled ${loop.handled}`)
  }
  for (const question of snapshot.openQuestions) lines.push(`question ${question}`)
  return lines.join("\n")
}

/** Render a run list as one line per run, or `no runs` for an empty list. */
export function formatRunList(runs: readonly RunSnapshot[]): string {
  if (runs.length === 0) return "no runs"
  return runs
    .map((run) => {
      const next = run.currentStep ? `${run.currentStep.verb} ${run.currentStep.id}` : "none"
      return `${run.id} ${run.status} step ${positionOf(run.stepIndex, run.totalSteps)} ${next}`
    })
    .join("\n")
}
