---
description: "Let a stopped macro run resume instead of restarting, so an on_error or on_unmet stop keeps its cursor, finished items, and run history."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T08:09:48Z
updated: 2026-12-02T08:09:48Z
status: open
reported-by: Andreas Hoffmann
---

# Resume a stopped macro run

## Goal

A run stopped by `on_error` or `on_unmet` can be resumed from the CLI and from `/macro resume`. The failed or abandoned step is re-dispatched with a cleared retry counter and a fresh bound, an unmet repeat is left rather than re-run, and the run keeps its cursor, its finished items, and its history.

## Context

`applyControl` in `src/tick.ts` accepts `resume` only when the run is `paused`, and `service.resume` refuses any non-paused run before the control verb is even written. A stop therefore leaves a run that only a new run can replace, and a new run re-expands the whole spec from repository state.

The step a stop leaves behind depends on how it stopped. An operator stop sets the current record to `abandoned` and interrupts its child. An `on_error stop` sets it `failed`. An `on_unmet stop` sets the run stopped while the deciding step may be `done` or `skipped`, and that step's repeat has already reached `maxRounds`. Resetting a `done` or `skipped` step to `pending` would re-enter `finishRound`, hit `maxRounds` again, and stop the run a second time.

The paused-resume path deletes `state.run.stopReason` and re-arms the budget only for a budget stop. `rearmBudget` is dead production code; the reset is inline in `applyControl`, and `state.json` names the wallclock origin `budgetOrigin`.

The agent tool surface has no resume tool: the archived tool task deliberately left pause and resume to the `/macro` command. The CLI and `/macro` both route through `Service.resume`, so the service guard is the one path.

This task depends on the spec data changes in [the bound-calibration task](macro-loop_run-bound-calibration.md) only in that the specs use `escalate` where they want a parked run; the resume path works with any policy.

## Approach

1. **Accept the verb.** In `applyControl`, accept `resume` for a `stopped` run as well as a `paused` one. Delete `stopReason`, log the resume, and set the run `running`.
2. **Resume the step by kind.** Read the current record. When it is `failed` or `abandoned`, clear its `retries`, `backoffUntil`, `dispatchedAt`, `summary`, and `returnStatus`, set it `pending`, and leave the cursor on it. When it is `done` or `skipped`, the stop was an unmet repeat: leave the record terminal and set the cursor to the innermost enclosing repeat's `repeatEndIndex + 1`, so the run continues past the repeat instead of re-running the deciding step. When the cursor is already past the end, resume completes the run.
3. **Reset only the error streak.** A stopped resume resets `state.consumed.consecutive_errors` to 0 and keeps `iterations`, `tokens`, and `budgetOrigin`. Without the reset, a run stopped at its `consecutive_errors` cap would pause again on the next tick before dispatching. A budget-paused resume keeps its full re-arm.
4. **Clear the service guard.** In `src/service.ts` `resume`, allow a `stopped` run through to the control verb; keep the `awaiting_operator` refusal.
5. **Cover the clients.** The CLI `resume` and `/macro resume` route through the service, so the guard change covers both. Confirm the command help names the stopped case; add no agent tool, because the archived tool task left pause and resume to the command.

**Out of scope:** an agent-callable resume tool, and resuming a run whose spec file changed since it started. The run's `spec.json` snapshot is authoritative; a changed source is a new run.

## Acceptance

1. A state-machine test drives a real `on_error stop` and asserts `resume` re-dispatches the failed step with `retries` 0, `backoffUntil` and `dispatchedAt` cleared, and the run `running`.
2. A test drives an `on_unmet stop` whose current step is `done`, resumes, and asserts the cursor moves past the repeat and the deciding step is not re-dispatched.
3. A test drives an `on_unmet stop` whose current step is `skipped`, resumes, and asserts the same repeat exit.
4. A service test asserts `resume` accepts a `stopped` run and still refuses an `awaiting_operator` run.
5. A stopped resume resets `consecutive_errors` only and keeps `iterations`, `tokens`, and `budgetOrigin`; a budget-paused resume still re-arms all of them.
