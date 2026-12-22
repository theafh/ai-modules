---
description: "Use the pause-excluded bound clock in the lost-return grace branch so a budget pause does not disable lost-return recovery."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Use the pause-excluded bound clock for the lost-return grace

## Goal

The lost-return grace branch compares against the pause-excluded bound clock instead of raw wall-clock time since dispatch, so a long budget pause does not leave an idle child unable to be nudged or failed by the grace path.

## Context

- The lost-return branch in `src/tick.ts` gates on raw wall-clock time since dispatch (`now <= dispatchedAt + instance.boundMs`).
- `src/state.ts` `boundElapsedMs(record, now)` is the pause-excluded bound clock used by the bound kill and status output.
- In `run-20261220231127-d29af4`, after a 9h05m budget pause, `s39` and `s73` were already past the raw guard at 10:18Z even though their pause-excluded elapsed was far below the 6h bound, so the grace path could not run.

## Approach

1. Compare the lost-return grace guard with `boundElapsedMs(record, now)` against `instance.boundMs` so paused time is excluded.
2. Keep the dispatch-grace comparison on elapsed since dispatch where that is a separate rule.
3. Add a regression test in `test/bound-overrun.test.ts` or `test/liveness.test.ts` that opens a bound pause interval, advances the wall clock past the bound, and keeps the pause-excluded elapsed below it.

## Acceptance

- A test opens a pause interval for a dispatched record, advances the wall clock past `dispatchedAt + boundMs` while the pause-excluded elapsed stays below the bound, and asserts the lost-return grace path still nudges or fails the idle child.
- A test with pause-excluded elapsed above the bound asserts the grace branch does not fire.
- The package tests and type check pass.
