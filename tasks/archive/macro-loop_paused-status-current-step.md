---
description: "Do not print an active current step for a paused or stopped run, and keep a pending retry's bound clock from charging paused time."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T05:46:21Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Fix paused and stopped status position and retry bound clock

## Goal

A paused or stopped run's status does not present a failed or never-dispatched step as the active `current` step, and a pending retry step's bound clock excludes paused time and does not charge the wait since its previous attempt's dispatch while it waits to be re-dispatched.

## Context

- `src/snapshot.ts` `snapshotOf` builds `currentStep` from the display position and `boundElapsedMs` without a run-status guard, so paused run `run-20261220231127-d29af4` showed failed pending `s5@t1.w1.r1` at 9h5m against a 360m bound, and stopped run `run-20261220152555-824f0d` showed never-dispatched `s33@t1.w1.r1`.
- `src/state.ts` `boundElapsedMs` reads a pending retry record's retained `dispatchedAt`; `src/tick.ts` `openDispatchedWaits` opens a pause interval only for records whose status is `dispatched`, and the retry branch leaves `dispatchedAt` set.
- The README states that paused time is excluded from the elapsed time `macro status` prints.
- Preferred direction: set `currentStep` to `null` for paused and stopped runs and exclude a pending retry's stale `dispatchedAt` from the bound clock while keeping `dispatchedAt` intact for the supervise-only spawn gate.

## Approach

1. In `snapshotOf`, set `currentStep` to `null` when `state.run.status` is `paused` or `stopped` (done and failed runs already read `currentStep: null`; `awaiting_operator` keeps its parked step) so no active step is claimed.
2. In `src/state.ts` `boundElapsedMs`, treat a pending retry `StepRecord`'s `dispatchedAt` as absent in the bound and display clock while leaving the field on the record intact, so the bound clock excludes paused time and reads zero for the wait since its previous attempt's dispatch while it waits to be re-dispatched, and measures from the next dispatch once the retry re-dispatches. Keep `dispatchedAt` on the record because `supervision.isSuperviseOnly` treats an absent `dispatchedAt` as a pre-claim child and the dispatch gate blocks a supervised record that still carries `sessionID`. Scope the exclusion to `StepRecord` so an in-flight `FoldResolverRecord` (whose status is also `pending`) keeps its current bound clock.
3. Update status tests in `test/snapshot.test.ts` and `test/registry.test.ts` for paused and stopped runs.

## Acceptance

- A test on a paused run with a pending retry record asserts the snapshot's `currentStep` is `null`, the status line omits the `current` line, the run list and registry entry show `none`, and nothing prints `over bound`.
- A test asserts a pending retry record's displayed elapsed reads zero while it waits to be re-dispatched in a running run and across a paused stretch, and is measured from its next dispatch rather than its previous attempt's dispatch once the retry dispatches.
- A test on a stopped run asserts the never-dispatched pending step is not printed as `current`.
- The package tests and type check pass.
