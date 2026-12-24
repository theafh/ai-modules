---
description: "Freeze macro_status elapsed and wallclock budget at the run's completion time instead of query time for terminal runs."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T14:18:15Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Freeze terminal run elapsed and wallclock at completion

## Goal

`macro_status` and the registry report a terminal run's elapsed time and wallclock budget usage as of completion, not as of the later query time, so a completed run's duration stops growing.

## Context

- `src/snapshot.ts` `snapshotOf` computes `elapsedMs` from `state.run.startedAt` to `now` and `wallclock.used` from `state.budgetOrigin` to `now`, regardless of whether `state.run.status` is terminal.
- `src/service.ts` passes the status query clock as `now`; the registry entry frozen at the last tick holds the completion-time budget usage.
- Three control sessions relayed overstated durations: `run-20261221192947-8bbee9` completed at 1h26m but was reported as 2h12m; `run-20261221191210-07f697` completed at 1h45m but was reported as 2h28m; `run-20261220224439-6e8721` completed at 2h00m but was reported as 9h34m.
- Preferred direction: use `state.run.lastTickAt` as the snapshot clock for terminal runs, falling back to `now` for older runs without it.

## Approach

1. In `snapshotOf`, choose the snapshot clock as `state.run.lastTickAt` when the run status is terminal and the field exists, otherwise `now`, and use it for both elapsed and wallclock usage.
2. Carry the frozen elapsed onto the registry entry: add `readonly elapsedMs: number` to `RegistryEntry` in `src/registry.ts` and populate it from `snapshot.elapsedMs` in both the tick-time entry builder and `overlaySnapshot`, so the registry report exposes the same completion-time elapsed that `macro_status` reports.
3. Keep a running run's snapshot on the live clock.
4. Add tests in `test/snapshot.test.ts` and `test/registry.test.ts` for a terminal run queried later and a terminal run lacking `lastTickAt`.

## Acceptance

- A test completes a run, advances the query clock well past completion, and asserts `macro_status` elapsed and wallclock equal the completion-time values, not the query-time values.
- A test in `test/registry.test.ts` builds a terminal run's registry report at a query clock advanced well past completion, reading freshly from state rather than the stored last-tick entry, and asserts `elapsedMs` and `budgets.wallclock.used` equal the completion-time values.
- A test asserts a running run still reports live elapsed and wallclock.
- A test for a terminal run without `lastTickAt` asserts the fallback path does not crash and uses the query clock.
- The package tests and type check pass.
