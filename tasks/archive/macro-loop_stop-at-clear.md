---
description: "Clear state.stopAt when its stop is resolved, so a later operator stop cannot apply a stale repeat-exit walk on resume."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-13T17:15:54Z
updated: 2026-12-14T20:10:08Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: "Andreas Hoffmann"
design-extended: false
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
2. Delete `state.stopAt` in `resumeStopped` immediately after the `state.instances.find((candidate) => candidate.id === state.stopAt)` lookup and before the first `return`, so every resume of a stopped run clears the target it consumed — the operator stop sets no target of its own, so this one delete covers both clauses. Leave the tail alone: the exit walk writes a fresh `state.stopAt` when it re-stops an enclosing repeat, and that target belongs to the new stop.
3. Keep the `on_unmet` walk's existing `exhaustedRepeats` early return and its current behaviour.

## Acceptance

1. A test drives `on_error stop`, resumes, lets the step succeed, then applies an operator stop on a later step and resumes, and asserts no repeat round is skipped and the run advances to the next instance.
2. A test drives an `on_unmet stop` and resumes, and asserts the repeat-exit behaviour that `macro-loop_resume-from-stopped` Acceptance 2 and 3 already pin still holds.
3. A test asserts `state.stopAt` is unset after a resume that resolved its stop.
4. A test asserts `state.stopAt` is unset after the `on_error` resume Acceptance 1 drives, and extends `test/resume.test.ts` "an outer repeat at maxRounds stops the run when its policy stops" to assert the fresh `state.stopAt` the exit walk writes survives that resume and no record of the re-stopped repeat's remaining round reads `skipped`.
