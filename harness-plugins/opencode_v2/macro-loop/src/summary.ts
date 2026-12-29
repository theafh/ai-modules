/**
 * The pure builders behind the desktop bar and flyout. `summaryFrom` is the one
 * producer of the bar's count line and health state, `barStateFrom` turns the
 * fetched summary (or a failed fetch) into what the bar renders, and
 * `flyoutRows` maps the registry report plus each run's own `stats` result onto
 * the flyout's rows. None of them touches the host or a live server, so a test
 * drives them directly.
 */

import type { RegistryLiveness, RegistryReport, RegistryReportEntry } from "./registry.js"
import { boundText, elapsedText, positionLabel } from "./snapshot.js"
import { NO_STATS } from "./stats.js"

/** The bar's health state. `green` is all live, `amber` a stalled run, `red` an outage. */
export type Health = "green" | "amber" | "red"

/** One active run as the bar names it: the run id and its repository. */
export interface ActiveRunIdentity {
  readonly runId: string
  readonly repo: string
}

/** The compact payload the bar polls: its health, counts, active run identities, and display text. */
export interface Summary {
  readonly health: Health
  /** Active entries whose liveness is `live`. */
  readonly running: number
  /** Active entries whose liveness is `stalled` or `unregistered`. */
  readonly stalled: number
  /** Every active run's identity, in registry order. */
  readonly runs: readonly ActiveRunIdentity[]
  /** The bar's count line, `N running · M stalled`. */
  readonly text: string
}

/** `runId @ repo` entries joined into one inline segment, or empty when none are active. */
function runIdentitiesText(runs: readonly ActiveRunIdentity[]): string {
  return runs.map((run) => `${run.runId} @ ${run.repo}`).join(" · ")
}

/** What the bar renders: the health state and the display line. */
export interface BarState {
  readonly health: Health
  readonly text: string
}

/** The text the bar and flyout show when the summary fetch fails. */
export const STATUS_UNAVAILABLE = "Status unavailable"

/**
 * Maps a registry report to the bar's counts and health state. `terminal`
 * entries never count, a `live` entry is running, and a `stalled` or
 * `unregistered` entry is stalled, so a run with no live owner reads as stalled
 * in the bar. Health is green when every active run is live and amber when any
 * is stalled; with no active run the bar reads green and `0 running · 0 stalled`.
 */
export function summaryFrom(report: RegistryReport): Summary {
  const active = report.entries.filter((entry) => entry.liveness !== "terminal")
  const running = active.filter((entry) => entry.liveness === "live").length
  const stalled = active.filter(
    (entry) => entry.liveness === "stalled" || entry.liveness === "unregistered",
  ).length
  const health: Health = stalled > 0 ? "amber" : "green"
  const runs = active.map((entry) => ({ runId: entry.runId, repo: entry.repo }))
  return { health, running, stalled, runs, text: `${running} running · ${stalled} stalled` }
}

/**
 * Decides what the bar renders from the fetched summary alone. A `null` summary
 * is a failed fetch, so the bar reports the outage in red instead of leaving
 * stale or zeroed rows on screen; otherwise the summary's health and count line
 * pass through, with each active run's id and repository appended inline.
 */
export function barStateFrom(summary: Summary | null): BarState {
  if (summary === null) return { health: "red", text: STATUS_UNAVAILABLE }
  const identities = runIdentitiesText(summary.runs ?? [])
  return {
    health: summary.health,
    text: identities === "" ? summary.text : `${summary.text} · ${identities}`,
  }
}

/** One run's `stats` result as the flyout reads it: text plus summary, or an error. */
export type StatsResult = { readonly text: string; readonly summary: string } | { readonly error: string }

/** The part of the macro RPC client the flyout's per-run statistics need. */
export interface StatsClient {
  stats(input: { run: string; repo?: string }): Promise<StatsResult>
}

/** The payload the `runs` method returns: the report, each run's hint, and its row fields. */
export interface RunsPayload {
  readonly report: RegistryReport
  readonly hints: Record<string, string | null>
  /** Each run's computed row fields with the stats slot still at `—`. */
  readonly rows: readonly StatusFlyoutRow[]
}

/** The macro RPC methods the desktop bar and flyout call. */
export interface MacroClient extends StatsClient {
  summary(input: Record<string, never>): Promise<Summary>
  runs(input: Record<string, never>): Promise<RunsPayload>
}

/** The per-run control affordances the detail view offers, computed from one entry. */
export interface FlyoutControls {
  /** Pause is offered for a `running` run. */
  readonly pause: boolean
  /** Resume is offered for a paused, stopped, failed, or awaiting-operator run. */
  readonly resume: boolean
  /** Stop is offered for every non-terminal run, behind a confirmation step. */
  readonly stop: boolean
  /** The first stale dispatched step's id, or null when none is past its bound. */
  readonly requeueStep: string | null
  /** The first open question's step id, or null when no question is open. */
  readonly answerStep: string | null
  /** Every open question id the entry publishes. */
  readonly openQuestions: readonly string[]
}

/** One run as the flyout renders it. */
export interface StatusFlyoutRow {
  readonly runId: string
  /** The run's checkout, which may be a worktree. */
  readonly repo: string
  readonly liveness: RegistryLiveness
  /** The run's persisted status, e.g. `running`, `paused`, `done`, or `stopped`. */
  readonly status: string
  /** The persisted stop reason, when the run carries one. */
  readonly stopReason?: string
  /** The terminal-aware label: `done`, `stopped (reason)`, or the run status. */
  readonly label: string
  /** Whether the entry's liveness is `terminal`. */
  readonly terminal: boolean
  /**
   * The position cell: `iteration K · step N/M` inside a `do` iteration or
   * `repeat` round (over that loop's range), else `step N/M` over the instance
   * list.
   */
  readonly position: string
  /** The heartbeat age, or `none`/`unknown` when it cannot be read. */
  readonly heartbeatAge: string
  /** The current verb with elapsed/bound, or `—` when there is no current step. */
  readonly verb: string
  /** The displayed work item id, or `—` when the macro binds none. */
  readonly workItem: string
  /** Compact budget indicators for iterations, wallclock, tokens, and errors. */
  readonly budget: string
  /** The spent-token indicator. */
  readonly tokens: string
  /** The open-question indicator, or `—` when nothing is open. */
  readonly question: string
  /** That run's compact per-verb summary, or `—` when it has no measurable data. */
  readonly stats: string
  /** That run's recovery hint, or null when it has none. */
  readonly hint: string | null
  /** The per-run controls the detail view offers. */
  readonly controls: FlyoutControls
}

/**
 * The flyout's position cell. A step inside a `do` iteration or `repeat` round
 * reads `iteration K · step N/M`, with `N/M` the position within that loop's
 * `loopRange` when present and the flat `stepIndex` over `totalSteps` for a
 * legacy entry with no `loopRange`; a step outside a loop reads `step N/M`.
 * The top-level `loopIteration` is kept when `currentStep` is null (a paused or
 * stopped run), matching the server's snapshot. `formatRunList` renders the
 * same label through `positionLabel`.
 */
function positionCellOf(entry: RegistryReportEntry): string {
  const iteration = entry.loopIteration ?? entry.currentStep?.loopIteration
  return positionLabel(entry.stepIndex, entry.totalSteps, iteration, entry.loopRange)
}

/** One duration as the registry's overview renders a heartbeat age. */
function heartbeatAgeOf(entry: RegistryReportEntry, now: number): string {
  if (entry.heartbeatAt === null) return "none"
  const at = Date.parse(entry.heartbeatAt)
  if (Number.isNaN(at)) return "unknown"
  return elapsedText(Math.max(0, now - at))
}

/** The run's status label, keeping done distinct from stopped and its stop reason. */
function labelOf(entry: RegistryReportEntry): string {
  if (entry.status === "done") return "done"
  if (entry.status === "stopped") {
    return entry.stopReason !== undefined && entry.stopReason.length > 0
      ? `stopped (${entry.stopReason})`
      : "stopped"
  }
  return entry.status
}

/** The current verb with elapsed/bound, or `—` when there is no current step. */
function verbOf(entry: RegistryReportEntry): string {
  const step = entry.currentStep
  if (step !== null) {
    const over = step.elapsedMs > step.boundMs ? " over bound" : ""
    return `${step.verb} ${elapsedText(step.elapsedMs)}/${boundText(step.boundMs)}${over}`
  }
  const progress = entry.progress
  if (
    progress !== undefined &&
    progress.currentVerb !== null &&
    progress.elapsedMs !== null &&
    progress.boundMs !== null
  ) {
    const over = progress.elapsedMs > progress.boundMs ? " over bound" : ""
    return `${progress.currentVerb} ${elapsedText(progress.elapsedMs)}/${boundText(progress.boundMs)}${over}`
  }
  return "—"
}

/** Compact budget indicators for the four budget dimensions. */
function budgetOf(entry: RegistryReportEntry): string {
  const b = entry.budgets
  const total = (value: number | null) => (value === null ? "unbounded" : String(value))
  return [
    `iter ${b.iterations.used}/${total(b.iterations.total)}`,
    `wall ${elapsedText(b.wallclock.used)}/${
      b.wallclock.total === null ? "unbounded" : boundText(b.wallclock.total)
    }`,
    `tok ${b.tokens.used}/${total(b.tokens.total)}`,
    `err ${b.consecutiveErrors.used}/${total(b.consecutiveErrors.total)}`,
  ].join(" · ")
}

/** The first dispatched record past its bound, using recoveryHintOf's predicate. */
function requeueStepOf(entry: RegistryReportEntry): string | null {
  const stale = (entry.dispatchedSteps ?? []).find(
    (step) => step.dispatchedAt !== null && step.elapsedMs > step.boundMs,
  )
  return stale === undefined ? null : stale.id
}

/** The per-run controls the detail view offers for one entry. */
export function controlsOf(entry: RegistryReportEntry): FlyoutControls {
  const openQuestions = [...(entry.openQuestions ?? [])]
  return {
    pause: entry.status === "running",
    resume:
      entry.status === "paused" ||
      entry.status === "stopped" ||
      entry.status === "failed" ||
      entry.status === "awaiting_operator",
    stop: entry.liveness !== "terminal",
    requeueStep: requeueStepOf(entry),
    answerStep: openQuestions[0] ?? null,
    openQuestions,
  }
}

/**
 * The row fields for one registry entry, computed once here so the desktop
 * flyout stays a thin renderer of the `runs` payload. The stats slot starts at
 * the neutral placeholder; the caller fills it from that run's own `stats`.
 */
export function rowFieldsOf(
  entry: RegistryReportEntry,
  now: number,
  hint: string | null,
): StatusFlyoutRow {
  const openQuestions = entry.openQuestions ?? []
  return {
    runId: entry.runId,
    repo: entry.repo,
    liveness: entry.liveness,
    status: entry.status,
    ...(entry.stopReason !== undefined ? { stopReason: entry.stopReason } : {}),
    label: labelOf(entry),
    terminal: entry.liveness === "terminal",
    position: positionCellOf(entry),
    heartbeatAge: heartbeatAgeOf(entry, now),
    verb: verbOf(entry),
    workItem: entry.currentWorkItem ?? "—",
    budget: budgetOf(entry),
    tokens: `${entry.spentTokens} tokens`,
    question:
      openQuestions.length === 0
        ? "—"
        : `${openQuestions.length} open question${openQuestions.length === 1 ? "" : "s"}`,
    stats: NO_STATS,
    hint,
    controls: controlsOf(entry),
  }
}

/** Options for `flyoutRows`; terminal runs' stats are fetched only when included. */
export interface FlyoutRowsOptions {
  readonly includeTerminal?: boolean
}

/**
 * Builds the flyout's rows. It computes each row's fields through `rowFieldsOf`
 * and issues one `stats` call per visible report entry with that entry's own
 * `run` and `repo`, so a run in another repository or worktree resolves under
 * its own checkout, and places the result's compact `summary` in that row's
 * statistics slot. A terminal entry's stats are not fetched unless
 * `includeTerminal` is true, matching the flyout's collapsed "Show finished"
 * view. A failed read, and a run whose log holds no completed step, both render
 * the neutral `—` placeholder rather than a resolver error or a duplicated run
 * id.
 */
export async function flyoutRows(
  client: StatsClient,
  report: RegistryReport,
  hints: Record<string, string | null>,
  options: FlyoutRowsOptions = {},
): Promise<StatusFlyoutRow[]> {
  return Promise.all(
    report.entries.map(async (entry) => {
      const base = rowFieldsOf(entry, report.now, hints[entry.runId] ?? null)
      if (base.terminal && options.includeTerminal !== true) return base
      const result = await client.stats({ run: entry.runId, repo: entry.repo })
      return { ...base, stats: "text" in result ? result.summary : NO_STATS }
    }),
  )
}
