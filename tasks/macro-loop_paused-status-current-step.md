---
description: "Do not print an active current step for a paused or stopped run, and keep a pending retry's bound clock from charging paused time."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T10:31:16Z
status: open
reported-by: Andreas Hoffmann
---

# Fix paused and stopped status position and retry bound clock

## Goal

A paused or stopped run's status does not present a failed or never-dispatched step as the active `current` step, and a pending retry step's bound clock excludes paused time and does not charge the wait since its previous attempt's dispatch while it waits to be re-dispatched.

## Context

- `src/snapshot.ts` `snapshotOf` builds `currentStep` from the display position and `boundElapsedMs` without a run-status guard, so paused run `run-20261220231127-d29af4` showed failed pending `s5@t1.w1.r1` at 9h5m against a 360m bound, and stopped run `run-20261220152555-824f0d` showed never-dispatched `s33@t1.w1.r1`.
- `src/state.ts` `boundElapsedMs` reads a pending retry record's retained `dispatchedAt`; `src/tick.ts` `openDispatchedWaits` opens a pause interval only for records whose status is `dispatched`, and the retry branch leaves `dispatchedAt` set.
- The README states that paused time is excluded from the elapsed time `macro status` prints.
- Preferred direction: omit or relabel `currentStep` for non-running runs and exclude a pending retry's stale `dispatchedAt` from the bound clock (or open the pause interval for pending retry records) while keeping `dispatchedAt` intact for the supervise-only spawn gate.

## Approach

1. In `snapshotOf`, suppress or relabel `currentStep` when the run is paused, stopped, done, or failed so no active step is claimed.
2. In `src/tick.ts` / `src/state.ts`, exclude a pending retry record's stale `dispatchedAt` from `boundElapsedMs` or open the pause interval for pending retry records so the bound clock excludes paused time and does not charge the wait before the next dispatch, keeping `dispatchedAt` intact because `supervision.isSuperviseOnly` treats an absent `dispatchedAt` as a pre-claim child and the dispatch gate blocks a supervised record that still carries `sessionID`.
3. Update status tests in `test/snapshot.test.ts` and `test/registry.test.ts` for paused and stopped runs.

## Acceptance

- A test on a paused run with a pending retry record asserts the status line and registry entry show no active current step (or a clearly labelled next step at zero elapsed) and never print `over bound`.
- A test asserts a pending retry record's elapsed excludes a paused stretch and is measured from its next dispatch rather than its previous attempt's dispatch once the retry dispatches.
- A test on a stopped run asserts the never-dispatched pending step is not printed as `current`.
- The package tests and type check pass.
