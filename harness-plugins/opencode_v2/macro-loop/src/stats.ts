/**
 * Per-verb step-duration statistics over a whole `log.jsonl`. The aggregator
 * pairs each `return` with the `dispatch` that produced it by `step` and
 * `attempt`, so a re-dispatched step contributes one duration per attempt, and
 * reports each verb's completed durations beside the overruns a hard bound
 * censored. The operator reads it to set a `bound=` from measured runs instead
 * of a hand sample.
 */

/** One verb's measured step durations and its censored overruns. */
export interface VerbStats {
  readonly verb: string
  /** Completed returns that paired with a dispatch. */
  readonly count: number
  /** Nearest-rank p50 in minutes, or null when the verb has no completed step. */
  readonly p50: number | null
  /** Nearest-rank p95 in minutes, or null when the verb has no completed step. */
  readonly p95: number | null
  /** The slowest completed duration in minutes, or null when none completed. */
  readonly max: number | null
  /** Every `bound_overrun` entry for the verb, so two overruns count twice. */
  readonly lost: number
  /** The censored overrun durations in minutes, kept beside the percentiles. */
  readonly lostDurations: number[]
  /**
   * Every failure entry for the verb: a `return` with `status: "failed"`,
   * `return_missing`, `command_failed`, and `command_kill_failed`, one each.
   */
  readonly failed: number
  /** The latest `command_failed` reason string, or null when none failed. */
  readonly reason: string | null
}

interface LogEntry {
  event?: string
  step?: string
  attempt?: number
  verb?: string
  durationMs?: number
  reason?: string
  status?: string
}

/** Nearest-rank percentile: the value at `ceil(p/100 * n)` in the sorted list. */
function nearestRank(sorted: readonly number[], p: number): number {
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length))
  return sorted[Math.min(rank, sorted.length) - 1]
}

function parseLines(lines: readonly string[]): LogEntry[] {
  const entries: LogEntry[] = []
  for (const line of lines) {
    try {
      const value = JSON.parse(line) as LogEntry
      if (typeof value === "object" && value !== null) entries.push(value)
    } catch {
      // A torn final line is ignored rather than failing the whole report.
    }
  }
  return entries
}

/**
 * Aggregate one run's whole log. A verb appears when it has a completed return,
 * a failed return (`status: "failed"`), a `return_missing`, a `command_failed`,
 * a `command_kill_failed`, a `command_result`, or a `bound_overrun` entry, in
 * the order the log first names it. A failed return counts one failure and
 * contributes no completed duration. `bound_overrun` durations are reported
 * separately so a censored overrun informs the bound without entering the
 * percentiles; a recovered overrun contributes both one `lost` entry and, once
 * its retry returns, one completed duration. A `command_failed` entry registers
 * a row even when no command ever started, counting the failure and keeping its
 * latest reason string; `return_missing` and `command_kill_failed` each count
 * one failure and add no reason.
 */
export function aggregateStats(lines: readonly string[]): VerbStats[] {
  const entries = parseLines(lines)

  const durations = new Map<string, number[]>()
  const lost = new Map<string, number[]>()
  const failed = new Map<string, number>()
  const reasons = new Map<string, string>()
  const order: string[] = []
  const touch = (verb: string): void => {
    if (!durations.has(verb)) {
      durations.set(verb, [])
      order.push(verb)
    }
    if (!lost.has(verb)) lost.set(verb, [])
    if (!failed.has(verb)) failed.set(verb, 0)
  }

  const dispatches = new Map<string, string>()
  for (const entry of entries) {
    if (entry.event === "dispatch") {
      if (entry.step === undefined || entry.attempt === undefined) continue
      dispatches.set(`${entry.step}:${entry.attempt}`, entry.verb ?? "unknown")
      continue
    }
    if (entry.event === "command_start") {
      if (entry.step === undefined || entry.attempt === undefined) continue
      dispatches.set(`${entry.step}:${entry.attempt}`, "command")
      touch("command")
    }
  }

  for (const entry of entries) {
    if (entry.event === "return") {
      if (entry.step === undefined || entry.attempt === undefined) continue
      const key = `${entry.step}:${entry.attempt}`
      const verb = dispatches.get(key) ?? entry.verb
      if (verb === undefined) continue
      touch(verb)
      if (entry.status === "failed") {
        // A failed return is a failure, never a completed step duration.
        failed.set(verb, (failed.get(verb) ?? 0) + 1)
        continue
      }
      if (entry.durationMs !== undefined) durations.get(verb)?.push(entry.durationMs)
      continue
    }
    if (entry.event === "return_missing") {
      if (entry.verb === undefined) continue
      touch(entry.verb)
      failed.set(entry.verb, (failed.get(entry.verb) ?? 0) + 1)
      continue
    }
    if (entry.event === "command_kill_failed") {
      if (entry.verb === undefined) continue
      touch(entry.verb)
      failed.set(entry.verb, (failed.get(entry.verb) ?? 0) + 1)
      continue
    }
    // Verb-less step- and lane-scoped failure events (`dispatch_failed`,
    // `lane_failed`, `fold_failed`, `lane_fold_failed`, `fold_resolver_failed`,
    // `fail_fast`) carry no `verb` field, so they add no per-verb row.
    if (entry.event === "command_result") {
      if (entry.step === undefined || entry.attempt === undefined) continue
      const key = `${entry.step}:${entry.attempt}`
      const verb = dispatches.get(key) ?? entry.verb ?? "command"
      touch(verb)
      if (entry.durationMs !== undefined) durations.get(verb)?.push(entry.durationMs)
      continue
    }
    if (entry.event === "command_failed") {
      const verb = entry.verb ?? "command"
      touch(verb)
      failed.set(verb, (failed.get(verb) ?? 0) + 1)
      if (entry.reason !== undefined) reasons.set(verb, entry.reason)
      continue
    }
    // `command_interrupted` contributes no completed duration; its started
    // attempt already registered the verb row through `command_start`.
    // `bound_overrun` is the current name; a `lost_child` entry in a log written
    // before the rename still counts as the same censored overrun.
    if (entry.event === "bound_overrun" || entry.event === "lost_child") {
      const verb = entry.verb
      if (verb === undefined) continue
      touch(verb)
      if (entry.durationMs !== undefined) lost.get(verb)?.push(entry.durationMs)
    }
  }

  return order.map((verb) => {
    const completed = [...(durations.get(verb) ?? [])].sort((a, b) => a - b)
    const overruns = lost.get(verb) ?? []
    return {
      verb,
      count: completed.length,
      p50: completed.length > 0 ? nearestRank(completed, 50) / 60_000 : null,
      p95: completed.length > 0 ? nearestRank(completed, 95) / 60_000 : null,
      max: completed.length > 0 ? completed[completed.length - 1] / 60_000 : null,
      lost: overruns.length,
      lostDurations: overruns.map((ms) => ms / 60_000),
      failed: failed.get(verb) ?? 0,
      reason: reasons.get(verb) ?? null,
    }
  })
}

/** One minutes value to one decimal, or `no completed steps` for an empty column. */
function minutes(value: number | null): string {
  return value === null ? "no completed steps" : value.toFixed(1)
}

/** The neutral placeholder a cell shows when a run has no measurable data. */
export const NO_STATS = "—"

/**
 * One compact line for a narrow cell: `<n> verb` or `<n> verbs · <verb> count <c> p50 <m> …`.
 * `n` is every row the log named, each segment covers one verb with a completed
 * step or a failed command, at most three segments appear in descending `count`
 * order with log-first ties, and `p50` rounds to whole minutes. A row with no
 * completed step but `failed > 0` renders `<verb> failed <n>`, while a
 * zero-count row carrying only `lost` overruns does not qualify. A log with no
 * completed step and no failure at all renders `—`, so a missing or empty
 * `log.jsonl` never reads as `run <id>`.
 */
export function summaryLine(rows: readonly VerbStats[]): string {
  const completed = rows.filter((row) => (row.count > 0 && row.p50 !== null) || row.failed > 0)
  if (completed.length === 0) return NO_STATS
  const top = [...completed].sort((a, b) => b.count - a.count).slice(0, 3)
  const segments = top.map((row) => {
    if (row.count > 0 && row.p50 !== null) {
      const base = `${row.verb} count ${row.count} p50 ${Math.round(row.p50)}`
      return row.failed > 0 ? `${base} failed ${row.failed}` : base
    }
    return `${row.verb} failed ${row.failed}`
  })
  return `${rows.length} ${rows.length === 1 ? "verb" : "verbs"} · ${segments.join(" · ")}`
}

/** Render the per-verb report both the CLI and the command print. */
export function formatStats(runId: string, rows: readonly VerbStats[]): string {
  if (rows.length === 0) return `run ${runId}\nno step durations`
  const lines = [`run ${runId}`]
  for (const row of rows) {
    const lostDurations =
      row.lostDurations.length === 0 ? "-" : row.lostDurations.map((value) => value.toFixed(1)).join(", ")
    const failure =
      row.failed > 0 ? ` failed ${row.failed} reason ${row.reason ?? "-"}` : ""
    lines.push(
      `${row.verb} count ${row.count} p50 ${minutes(row.p50)} p95 ${minutes(row.p95)} max ${minutes(
        row.max,
      )} lost ${row.lost} lostDurations ${lostDurations}${failure}`,
    )
  }
  return lines.join("\n")
}
