---
description: "Persist and display the exceeded budget dimension on a budget-paused run so status does not hide why it paused."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Name the exceeded budget dimension in status

## Goal

A budget-paused run's status line and registry entry name the budget dimension that paused the run, even after a late in-flight return resets the counter that was exceeded.

## Context

- `src/tick.ts` sets `state.run.stopReason = "budget"` and logs the exceeded `dimension` only to `log.jsonl`.
- `src/snapshot.ts` renders `(budget)` and the current budget counters; a late in-flight return can reset `consecutive_errors` to `0/3`, hiding the exceeded dimension from status.
- In `run-20261220231127-d29af4` the assistant had to read the log tail to find `budget_stop dimension consecutive_errors`.

## Approach

1. Persist the exceeded dimension on the run state (for example a stop detail field or a stopReason carrying the dimension) when a budget pause occurs.
2. Render that dimension in the `macro_status` line and the registry entry, with a fallback for older paused runs that stored only `budget`.
3. Add a test in `test/snapshot.test.ts` and `test/registry.test.ts` where a budget pause on `consecutive_errors` is followed by a verified return resetting the counter.

## Acceptance

- A test pauses a run on `consecutive_errors`, processes a late verified return that resets the counter, and asserts the status line and registry name `consecutive_errors` as the exceeded dimension.
- Tests cover the `wallclock`, `tokens`, and `iterations` dimensions naming themselves.
- A test for an older run with only `stopReason: "budget"` keeps a safe fallback display.
- The package tests and type check pass.
