---
description: "Use the pause-excluded bound clock in the lost-return grace branch so a budget pause does not disable lost-return recovery."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T03:27:18Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Use the pause-excluded bound clock for the lost-return grace

## Goal

The lost-return grace branch compares against the pause-excluded bound clock instead of raw wall-clock time since dispatch, so a long budget pause does not leave an idle child unable to be nudged or failed by the grace path.

## Context

- The lost-return branch in `src/tick.ts` gates on raw wall-clock time since dispatch (`now <= dispatchedAt + instance.boundMs`).
- `src/state.ts` `boundElapsedMs(record, now)` is the pause-excluded bound clock used by the bound kill and status output.
- The `src/tick.ts` comment `bound shorter than the grace period keeps its own branch` and the `wiki/concepts/macro-loop-bounds-and-retry-budget.md` sentence `A bound shorter than the grace period keeps its own branch, so a lost child under a tight bound is still retried before the liveness check can see it` state the tight-bound invariant; under the pause-excluded clock chosen in Approach item 1 a bound shorter than `RETURN_GRACE_MS` still keeps its own branch (`boundElapsedMs <= boundMs < RETURN_GRACE_MS` never satisfies the grace gate), so both statements stay true and need no rewrite.
- In `run-20261220231127-d29af4`, after a 9h05m budget pause, `s39` and `s73` were already past the raw guard at 10:18Z even though their pause-excluded elapsed was far below the 6h bound, so the grace path could not run.
- `tasks/archive/macro-loop_background-marker-lifecycle.md` (status `finished`, same scope) Approach step 3 quotes the raw guard this change replaces (`now <= dispatchedAt + instance.boundMs`) and derives its `Add no step-bound expiry` conclusion from it; that sentence goes stale once the guard moves to the pause-excluded clock, so its step 3 is rewritten in place in the same change.

## Approach

1. Compare both gates of the lost-return grace guard against `boundElapsedMs(record, now)`: enter the branch when `boundElapsedMs(record, now) >= RETURN_GRACE_MS` and `boundElapsedMs(record, now) <= instance.boundMs`, so paused time is excluded from both the grace elapsed and the bound ceiling. Under this one clock a bound shorter than `RETURN_GRACE_MS` keeps its own branch, because `boundElapsedMs <= boundMs < RETURN_GRACE_MS` never satisfies the grace gate.
2. Keep the idle-grace window (`now - childState.idleAt >= RETURN_GRACE_MS`) and the post-nudge failure window (`now - record.nudgedAt >= RETURN_GRACE_MS`) on their existing comparisons, where those are separate rules measured from `idleAt` and `nudgedAt`.
3. Add a regression test in `test/bound-overrun.test.ts` that opens a bound pause interval, advances the wall clock past the bound, and keeps the pause-excluded elapsed below it.

4. Rewrite in place the stale guard clause in `tasks/archive/macro-loop_background-marker-lifecycle.md` Approach step 3: replace `now <= dispatchedAt + instance.boundMs` with `boundElapsedMs(record, now) <= instance.boundMs`, keep its `Add no step-bound expiry` conclusion (a still-dispatched marker holds the step only until the pause-excluded bound elapses), and leave the sibling's `## Goal` and `## Acceptance` byte-identical.

## Acceptance

- A test opens a pause interval for a dispatched record, advances the wall clock past `dispatchedAt + boundMs` while the pause-excluded elapsed stays at least `RETURN_GRACE_MS` and below the bound, and asserts the lost-return grace path still nudges or fails the idle child.
- A test with a bound shorter than `RETURN_GRACE_MS` opens a pause interval that pushes raw elapsed past `RETURN_GRACE_MS` while `boundElapsedMs(record, now)` stays at or under the bound, and asserts the lost-return grace branch does not fire on that tick (pinning the tight-bound invariant, which already holds on the unmodified tree); it then advances pause-excluded elapsed past the bound and asserts the step takes the bound branch instead (`bound_overrun` retry).
- A test with pause-excluded elapsed above the bound asserts the grace branch does not fire.
- The package tests and type check pass.
