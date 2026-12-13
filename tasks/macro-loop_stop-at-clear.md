---
description: "Clear state.stopAt when its stop is resolved, so a later operator stop cannot apply a stale repeat-exit walk on resume."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-13T17:15:54Z
updated: 2026-12-13T17:15:54Z
status: open
reported-by: Andreas Hoffmann
---

# Clear the stop target when a stop is resolved

## Goal

A resume applies the `on_unmet` repeat-exit walk only to the stop that requested it, so a later operator stop and resume never skip a live repeat's remaining round because an earlier stop left its target behind.

## Context

- The `stopAt?: string` field in `src/state.ts` records the instance a stop is about. Every `state.stopAt =` assignment in `src/tick.ts` writes it, and no site clears it.
- `resumeStopped` resolves its instance from `state.instances.find((candidate) => candidate.id === state.stopAt)` first, and runs the `exitRepeat` walk whenever that record is `done` or `skipped`. The `stopReason === "on_unmet"` early return guards only the `on_unmet` reason, so a stop with any other reason falls through to the walk.
- Sequence: an `on_error stop` sets `stopAt`, resume re-dispatches the step and it succeeds, a later operator stop leaves `stopAt` pointing at that now-`done` record, and resume finds it with reason `operator` and exits the repeat, skipping its remaining round.
- The operator stop branch does not set `stopAt`, so it inherits whatever an earlier stop left.

## Approach

1. Run the `exitRepeat` walk only when `stopReason === "on_unmet"`, and return after the do-round grant for every other reason.
2. Clear `state.stopAt` on the resume that resolves its stop, and when a stop is consumed without a target.
3. Keep the `on_unmet` walk's existing `exhaustedRepeats` early return and its current behaviour.

## Acceptance

1. A test drives `on_error stop`, resumes, lets the step succeed, then applies an operator stop on a later step and resumes, and asserts no repeat round is skipped and the run advances to the next instance.
2. A test drives an `on_unmet stop` and resumes, and asserts the repeat-exit behaviour that `macro-loop_resume-from-stopped` Acceptance 2 and 3 already pin still holds.
3. A test asserts `state.stopAt` is unset after a resume that resolved its stop.
