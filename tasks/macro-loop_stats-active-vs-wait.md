---
description: "Separate active step work from tick wait in macro-loop's macro_stats durationMs so per-verb percentiles measure the child, not the ticker."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T23:14:17Z
status: open
reported-by: "Andreas Hoffmann"
---

# Report active work separately from tick wait in macro_stats

## Goal

`macro_stats` separates a step's active work from the tick wait between the child's return write and the tick that read it, so per-verb duration percentiles measure the child's work rather than the ticker interval.

## Context

- `return` log events record `durationMs: now - (record.dispatchedAt ?? now)` in `src/tick.ts`, where `now` is the tick that read the mailbox; the comment there already notes the duration overstates the child's wall time by up to one tick interval and any downtime.
- `aggregateStats` in `src/stats.ts` uses that `durationMs` directly for the p50/p95/max percentiles; `return_recorded` events carry the child's write instant.
- The 2026-12-27 structural review measured `return_recorded` to `return` at median 16.2 s and p90 25.4 s across six logs, so the tick wait is a large share of the reported step duration.

## Approach

1. Compute active work from the dispatch/child-write timestamps where available (for example dispatch to `return_recorded` or the child's own duration) and keep the total/wait as separate fields, so the existing percentile report reflects active work and the wait is reported beside it. [The step-diagnosis surface task](macro-loop_step-diagnosis-surface.md) also edits `aggregateStats` in `src/stats.ts` to count failed returns and non-`command_failed` failures correctly; keep each other's duration and count changes.
2. Keep the existing stats report fields and `summaryLine` shape stable for callers that do not read the new fields.
3. Add tests with a log fixture whose `return_recorded` and `return` are far apart, asserting active work and tick wait are separated and the summary line still renders.

## Acceptance

- `macro_stats` reports active work separately from tick wait for a return whose write and read times differ, and the percentile report uses the active-work duration.
- The existing report fields and summary line remain valid for logs without `return_recorded`.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
