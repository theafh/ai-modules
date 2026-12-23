---
description: "Persist and display the exceeded budget dimension on a budget-paused run so status does not hide why it paused."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-23T19:26:30Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Name the exceeded budget dimension in status

## Goal

A budget-paused run's status line and registry entry name the budget dimension that paused the run, even after a late in-flight return resets the counter that was exceeded.

## Context

- `src/tick.ts` sets `state.run.stopReason = "budget"` and logs the exceeded `dimension` only to `log.jsonl`.
- `src/snapshot.ts` renders `(budget)` and the current budget counters; a late in-flight return can reset `consecutive_errors` to `0/3`, hiding the exceeded dimension from status.
- In `run-20261220231127-d29af4` the assistant had to read the log tail to find `budget_stop dimension consecutive_errors`.

## Approach

1. Persist the exceeded dimension on `state.run` in a new separate `stopDimension?: string` field (declared on `RunState.run` in `src/state.ts`), set beside `state.run.stopReason = "budget"` at the `src/tick.ts` budget gate, and leave `stopReason: "budget"` unchanged. Keep the literal `stopReason: "budget"` because existing equality readers and tests depend on it: `src/hot-swap.ts` `liftBudgetPause` (`state.run.stopReason !== "budget"`), the `src/tick.ts` resume branch (`state.run.stopReason === "budget"`), the `stopReason` copies in the `src/registry.ts` `RegistryEntry` builders and `src/snapshot.ts` `snapshotOf`, the `toBe("budget")` assertions in `test/error-policy.test.ts`, `test/command-tick.test.ts`, `test/do-loop.test.ts`, `test/parallel.test.ts`, `test/state-machine.test.ts`, `test/hot-swap.test.ts`, `test/seam.test.ts`, `test/ticker.test.ts`, and `test/token-accounting.test.ts`, the paused-budget construction in `test/resume.test.ts`, and `test/fixtures/runs/paused-budget/state.json`. Clear `stopDimension` wherever `stopReason` is cleared or reassigned to a non-budget reason: the `src/tick.ts` resume path, `src/hot-swap.ts` `liftBudgetPause`, `src/service.ts` operator-stop adoption, and the non-budget `state.run.stopReason = ...` assignments in `src/tick.ts`.
2. Declare `stopDimension?: string` on `RegistryEntry` and publish it on the `RegistryEntry` JSON (keeping `stopReason: "budget"`) from both `src/registry.ts` builders: `entryOf` adds `...(state.run.stopDimension !== undefined ? { stopDimension: state.run.stopDimension } : {})` beside its `stopReason` spread, and `overlaySnapshot` destructures `stopDimension: _priorDimension` out of the prior `entry` beside `stopReason: _priorStop` before spreading `...base`, then re-adds `state.run.stopDimension` when defined, so a resume that clears `state.run.stopDimension` cannot leave a stale dimension in the published entry. Then render it in the `formatSnapshot` status line and the `formatRegistryDetail` status line as `(<stopReason>: <dimension>)`, for example `status paused (budget: consecutive_errors)`. Leave `overviewLine` unchanged (it continues to print liveness, repository, position, heartbeat, hint, and folds only). A paused run whose state carries only `stopReason: "budget"` with no persisted `stopDimension` keeps the current display: `formatSnapshot` renders `(budget)` as today and `formatRegistryDetail` adds no dimension suffix.
3. Add a test in `test/snapshot.test.ts` and `test/registry.test.ts` where a budget pause on `consecutive_errors` is followed by a verified return resetting the counter.
4. Rewrite the affected documentation passages in place so each states the persisted budget dimension once:
   - In `wiki/concepts/macro-loop-run-registry.md`, rewrite the `## The store` entry-inventory sentence beginning "An entry carries identifiers, paths, statuses, counts, and timings only" and the `## Surfaces` detail-block list to name the persisted budget dimension.
   - In `harness-plugins/opencode_v2/macro-loop/README.md` `## Run registry`, rewrite the detail-block list ("spec, agent, start time, heartbeat age, pid, current step, child session, work item, budgets, and open questions") to name the budget dimension.
   - In `wiki/concepts/macro-loop-hot-swap.md` `## Budget`, rewrite the sentence beginning "When the run is `paused` with `stopReason: "budget"`" so the widened-budget lift clears the persisted dimension together with the stop reason.

## Acceptance

- A test pauses a run on `consecutive_errors`, processes a late verified return that resets the counter, and asserts the status line and registry name `consecutive_errors` as the exceeded dimension.
- Tests cover the `wallclock`, `tokens`, and `iterations` dimensions naming themselves.
- A test for an older run with only `stopReason: "budget"` keeps a safe fallback display.
- The package tests and type check pass.
- The registry entry inventory in `wiki/concepts/macro-loop-run-registry.md`, the `## Run registry` detail-block list in `harness-plugins/opencode_v2/macro-loop/README.md`, and the `## Budget` passage in `wiki/concepts/macro-loop-hot-swap.md` each name the persisted budget dimension, with no prior wording left beside it.
