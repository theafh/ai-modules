---
description: "Separate active step work from tick wait in macro-loop's macro_stats durationMs so per-verb percentiles measure the child, not the ticker."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-29T04:50:21Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Report active work separately from tick wait in macro_stats

## Goal

`macro_stats` separates a step's active work from the tick wait between the child's return write and the tick that read it, so per-verb duration percentiles measure the child's work rather than the ticker interval.

## Context

- `return` log events record `durationMs: now - (record.dispatchedAt ?? now)` in `src/tick.ts`, where `now` is the tick that read the mailbox; the comment there already notes the duration overstates the child's wall time by up to one tick interval and any downtime.
- `aggregateStats` in `src/stats.ts` uses that `durationMs` directly for the p50/p95/max percentiles; `return_recorded` events carry the child's write instant.
- The 2026-12-27 structural review measured `return_recorded` to `return` at median 16.2 s and p90 25.4 s across six logs, so the tick wait is a large share of the reported step duration.

## Approach

1. Compute active work from the log `at` timestamps: join each `dispatch` (`step`, `session`, `attempt`) to the same-`step`+`session` `return_recorded` (`step`, `session`, stamped `at`), taking active work as `return_recorded.at - dispatch.at` and tick wait as `return.at - return_recorded.at` for the `return` paired to that dispatch through the `${step}:${attempt}` key `aggregateStats` already uses. A `return` with no matching `return_recorded` keeps its `durationMs` as active work with tick wait unavailable, leaving `count` and the percentiles unchanged, and the new tick-wait field renders only on a row with a matched `return_recorded` so a log without one formats identically to today. Keep the total and wait as separate fields, so the existing percentile report reflects active work and the wait is reported beside it. [The step-diagnosis surface task](macro-loop_step-diagnosis-surface.md) also edits `aggregateStats` in `src/stats.ts` to count failed returns and non-`command_failed` failures correctly; keep each other's duration and count changes.
2. Keep the existing stats report fields and `summaryLine` shape stable for callers that do not read the new fields.
3. Add tests with a log fixture whose `return_recorded` and `return` are far apart, asserting active work and tick wait are separated and the summary line still renders.
4. Rewrite in place the `macro stats <run>` passage in `harness-plugins/opencode_v2/macro-loop/README.md` anchored at its verbatim phrase `wall-clock dispatch-to-return deltas`, so the paragraph describes the active-work/tick-wait split and the new stats fields rather than the superseded wall-clock duration metric and bound over-setting caveat.

## Acceptance

- `macro_stats` reports active work separately from tick wait for a return whose write and read times differ, and the percentile report uses the active-work duration.
- The existing report fields and summary line remain valid for logs without `return_recorded`.
- A log whose returns have no `return_recorded` keeps its existing `count`, percentiles, and `formatStats`/`summaryLine` output from `durationMs`, with tick wait unavailable.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
- The package README's `macro stats` passage describes the active-work/tick-wait split and the new stats fields rather than the superseded wall-clock duration metric.
