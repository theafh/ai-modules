/**
 * The pure builders behind the desktop bar and flyout. `summaryFrom` is the one
 * producer of the bar's count line and health state, `barStateFrom` turns the
 * fetched summary (or a failed fetch) into what the bar renders, and
 * `flyoutRows` maps the registry report plus each run's own `stats` result onto
 * the flyout's rows. None of them touches the host or a live server, so a test
 * drives them directly.
 */

import type { RegistryLiveness, RegistryReport } from "./registry.js"
import { elapsedText, positionLabel } from "./snapshot.js"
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

/** The payload the `runs` method returns: the structured report and each run's hint. */
export interface RunsPayload {
  readonly report: RegistryReport
  readonly hints: Record<string, string | null>
}

/** The macro RPC methods the desktop bar and flyout call. */
export interface MacroClient extends StatsClient {
  summary(input: Record<string, never>): Promise<Summary>
  runs(input: Record<string, never>): Promise<RunsPayload>
}

/** One run as the flyout renders it. */
export interface StatusFlyoutRow {
  readonly runId: string
  /** The run's checkout, which may be a worktree. */
  readonly repo: string
  readonly liveness: RegistryLiveness
  /**
   * The position cell: `iteration K · step N/M` inside a `do` iteration or
   * `repeat` round (over that loop's range), else `step N/M` over the instance
   * list.
   */
  readonly position: string
  /** The heartbeat age, or `none`/`unknown` when it cannot be read. */
  readonly heartbeatAge: string
  /** That run's compact per-verb summary, or `—` when it has no measurable data. */
  readonly stats: string
  /** That run's recovery hint, or null when it has none. */
  readonly hint: string | null
}

/**
 * The flyout's position cell. A step inside a `do` iteration or `repeat` round
 * reads `iteration K · step N/M`, with `N/M` the position within that loop's
 * `loopRange` when present and the flat `stepIndex` over `totalSteps` for a
 * legacy entry with no `loopRange`; a step outside a loop reads `step N/M`.
 * `formatRunList` renders the same label through `positionLabel`.
 */
function positionCellOf(entry: RegistryReport["entries"][number]): string {
  const iteration = entry.loopIteration ?? entry.currentStep?.loopIteration
  return positionLabel(entry.stepIndex, entry.totalSteps, iteration, entry.loopRange)
}

/** One duration as the registry's overview renders a heartbeat age. */
function heartbeatAgeOf(entry: RegistryReport["entries"][number], now: number): string {
  if (entry.heartbeatAt === null) return "none"
  const at = Date.parse(entry.heartbeatAt)
  if (Number.isNaN(at)) return "unknown"
  return elapsedText(Math.max(0, now - at))
}

/**
 * Builds the flyout's rows. It issues one `stats` call per report entry with
 * that entry's own `run` and `repo`, so a run in another repository or worktree
 * resolves under its own checkout, and places the result's compact `summary` in
 * that row's statistics slot. A failed read, and a run whose log holds no
 * completed step, both render the neutral `—` placeholder rather than a resolver
 * error or a duplicated run id. Each row takes its hint from the `runs`
 * payload's `hints` map, so a `stalled` run carries its builder's text and a
 * `live` run carries null. The position cell names the innermost `do` iteration
 * or `repeat` round beside the step count within that loop's range through
 * `positionCellOf`, and a linear run keeps `step N/M`.
 */
export async function flyoutRows(
  client: StatsClient,
  report: RegistryReport,
  hints: Record<string, string | null>,
): Promise<StatusFlyoutRow[]> {
  return Promise.all(
    report.entries.map(async (entry) => {
      const result = await client.stats({ run: entry.runId, repo: entry.repo })
      return {
        runId: entry.runId,
        repo: entry.repo,
        liveness: entry.liveness,
        position: positionCellOf(entry),
        heartbeatAge: heartbeatAgeOf(entry, report.now),
        stats: "text" in result ? result.summary : NO_STATS,
        hint: hints[entry.runId] ?? null,
      }
    }),
  )
}
