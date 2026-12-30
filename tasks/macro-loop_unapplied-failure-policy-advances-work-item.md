---
description: "Prevent a work item's later steps from dispatching while an earlier step's failed return still owes its on_error policy because a lower same-family step holds the ordered-action gate closed."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-30T21:34:14Z
updated: 2026-12-30T21:34:14Z
status: open
reported-by: Andreas Hoffmann
---

# Apply an owed failure policy before advancing the work item

## Goal

A work item whose step returns `failed` with an unapplied failure action never dispatches its later steps. While a record is terminal with `owedAction: "failure"` and `settledActionApplied: false`, no later step of the same work item dispatches; once the ordered-action gate opens, the failure policy applies (skip skips the remaining steps, retry re-pends, stop stops the run) before scheduling can advance the item.

## Context

- Observed in run `run-20261230180521-6ef24d` (NoCMS) on 2026-12-30. Item `t9`'s `select` step `s2@t9` returned `status: "failed"`, summary `needs_operator_decision` at 18:47:53. Its `on_error skip` policy was not applied: the record stayed `status: "failed"`, `owedAction: "failure"`, `settledActionApplied: false`. In the same tick, `s4@t9.r1` (`implement`) dispatched and ran for 50 minutes, committing an excluded task's implementation (`ca4460e`), then `s6@t9.r1` (`audit`) ran too.
- Mechanism: `settleAll` phase 3 (`src/tick.ts`) applies an owed failure only when `gateOpen(state, index)` is true. `gateOpen` returns false while any lower-index non-terminal record is not in an independent parallel family. The lower step `s5@t8.r1` (same foreach family, commit) sat waiting on a fold conflict resolver from 18:47:23 to 19:47:23, so `t9`'s gate stayed closed.
- `eligible` (`src/tick.ts`) gates later steps on terminal status (`laneOrdered` and the lower-instance pending loop) and never checks `owedAction` or `settledActionApplied`. Because `failed` is a terminal status, `s4@t9.r1` was eligible in the same tick and dispatched before the skip could be applied. A step that failed with `on_error skip` therefore let the item's remaining steps run whenever its failure gate was held closed by an earlier same-family item.
- Sibling defect: `tasks/archive/macro-loop_repeat-round-advance-before-decision.md` fixed the `reset` case for repeat-round decisions and deliberately kept the `failure` deferral in `allTerminalRange`, because a retry sets the record back to `pending`. This task owns the scheduler side for `owedAction: "failure"`: no later instance of the item dispatches while that action is unapplied, and policy application must not stay blocked behind an unrelated sibling item once the item's own earlier steps are settled.
- Relevant code: `src/tick.ts` `eligible` (lower-instance loop, `laneOrdered`), `settleAll` phase 3, `applyFailure`, `skipFailedStep`, `markLaneSkipped`; tests in `test/parallel.test.ts` and `test/state-machine.test.ts`.

## Approach

1. Make the scheduler treat a terminal record with `owedAction === "failure"` and `settledActionApplied !== true` as a gate for its own work item's later instances: no later step in the same work item, and no later round of an enclosing repeat that contains that step, is eligible while that failure action is unapplied.
2. Keep the ordered-action gate semantics for applying the policy: the policy still applies only once `gateOpen` holds, but scheduling must not advance the item before that. When the gate opens, phase 3 runs `applyFailure` before the next instance of the item can dispatch: on `skip` the item's remaining instances become skipped, on retry the record re-pends, on stop the run stops.
3. Keep unrelated sibling items independent: an earlier item's pending step in the same parallel block must not hold a later item's already-owed failure policy unapplied forever. Resolve the tension by letting an item's owed failure policy apply once that item's own earlier instances are terminal, or by ordering policy application before scheduling, without weakening the existing ordered-action ordering for the consecutive-error counter.
4. Add regression tests in `test/parallel.test.ts` or `test/state-machine.test.ts`: a `parallel 2` foreach where item `t2`'s first step fails with `on_error skip` while item `t1`'s lower step stays dispatched across several ticks; assert no later step of `t2` ever dispatches and its remaining instances become skipped once the policy applies. Add serial and `retry(n)` cases, and a case where the sibling's pending step releases and the skipped item's steps stay skipped.

## Acceptance

- A test reproducing the run above (parallel 2 foreach; earlier item's step pending across ticks; later item's first step fails with `on_error skip`) asserts no later step of the failing item dispatches while `owedAction: "failure"` is unapplied, and after the gate opens the item's remaining steps are skipped.
- A serial item whose step fails with `on_error skip` skips its remaining steps in the same tick, preserving existing behavior.
- A failing step with `on_error retry(n)` re-pends and does not dispatch the item's later steps while it retries; a `stop` policy stops the run before any later step of the item dispatches.
- A parallel sibling item's pending lower step does not leave a later item's owed skip permanently unapplied: once the policy applies, the later item's steps are skipped and the run continues.
- `bun test` and `bun run typecheck` pass from `harness-plugins/opencode_v2/macro-loop`, and `make lint` is clean.
