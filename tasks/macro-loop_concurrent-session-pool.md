---
description: "Run a macro loop with up to N sub-agent children in parallel, starting the next as one returns, while a work item's own steps stay ordered and the run stays deterministic and resumable."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T08:09:48Z
updated: 2026-12-02T09:26:00Z
status: open
reported-by: Andreas Hoffmann
---

# Run a bounded pool of macro children in parallel

## Goal

A loop can declare `parallel N` and the runtime keeps up to N children in flight, dispatching the next eligible instance as one returns. Different work items run together; a single item's own steps, including its repeat rounds, stay in order. The run remains deterministic, budgeted, resumable, and stoppable with children in flight.

## Context

The tick is strictly serial. `advance` dispatches at most one child and returns, and `ticker.ts` is a single-flight wrapper whose interval is installed by plugin setup in `src/index.ts`. The single-in-flight assumption is structural in `cursor`: one integer names both the step to run and the step being settled, and every terminal transition derives its `doneIndex` from the cursor. Run completion is decided by cursor exhaustion, not by an empty in-flight set. An operator stop abandons and interrupts only `currentRecord(state)`. The budget gate is evaluated only inside the cursor's `pending` branch.

These pieces are already pool-safe: `reconcile` scans every dispatched record and settles each from its own mailbox; mailbox and checkpoint paths carry the instance id, and the mailbox aside path also carries the attempt number, so N children cannot collide on a return file; `iterations` and `tokens` are additive and applied at dispatch and return respectively.

These pieces are not. `consecutive_errors` is an ordered streak reset by any verified return, and once two returns can settle in one tick the counter's update order depends on which instance settles first. A repeat's exit rule fires only when the settling index equals `roundEndIndex`, so a last-arriving child could decide the predicate over a half-finished round. The `skip` policy's work-item jump is a single global cursor write.

A lane is the set of instances that belong to one work item in one `foreach` body. The full frame tuple is not a lane key: `frames` carries both the `t${index + 1}` item frames and the `r${round}` repeat frames, so keying on the full tuple would split one item's repeat rounds into parallel lanes. The lane key is the enclosing `foreach` node id plus the `t…` prefix of the frames; repeat rounds stay inside their item's lane. `afterWorkItem` already scopes by the work item id and the innermost `foreach` node id, using the frames only as a prefix bound.

## Approach

1. **Grammar.** Add `parallel N` to `foreach` and `repeat` (default 1), and reject `parallel` on a step and a non-positive value. Carry the width onto the expanded instances.
2. **Derive the position.** Delete `cursor: number`. Pre-create a `StepRecord` for every instance at `startRun`, so `reconcile` and `completeRun` see every instance rather than only the visited prefix. Position then becomes a read, not state: the run's position is the lowest instance index whose record is non-terminal, and a lane's next index is the lowest non-terminal index in that lane. Nothing stores a position, so nothing is renamed and no position is migrated. The only v1 migration is record backfill: an instance with no record whose index is at or below the old `cursor` was passed by a jump, so backfill it `skipped`, and backfill every other missing record `pending`. Change `startRun` to write `STATE_VERSION` rather than the literal `version: 1`, and raise the constant.
3. **Split advance.** Split `advance` into `settleAll`, which walks instances in ascending index and applies every terminal transition the current switch handles (`returned`, `verified`, `done`, `failed`, `skipped`, `abandoned`) using the instance's own index, and `schedule`, which dispatches eligible instances in ascending index until `active === N` or none is eligible, calling `exceedsBudget` before each dispatch. Replace every reader that depended on a stored position: the terminal `doneIndex` derivations, the `skip` jump, the unmet-repeat escalation write in `consumeAnswers` and the `nextCursor` field it sets, the repeat-exit jump, and the position reads in `src/snapshot.ts` and `src/control.ts`.
4. **Eligibility.** An instance is eligible when its record is `pending` and its backoff has passed, its nearest earlier sibling in the same lane is terminal, no enclosing repeat has exited at or before its index, the run is `running`, the budget is unspent, and the scope's `parallel` is not yet reached.
5. **Ordering invariants.** Gate a repeat's exit on the whole round being terminal, then evaluate the predicate in document order. Count `consecutive_errors` in document order by deferring the counter update until every lower-index instance is terminal, so a higher-index failure cannot be counted before a lower-index success settles. A `skip` abandons the rest of its lane rather than writing a global cursor.
6. **Stop and pause.** A pause dispatches nothing new and lets in-flight returns land; an operator stop abandons and interrupts every dispatched record. `completeRun` requires no dispatched record, not merely cursor exhaustion.
7. **Determinism.** Keep each tick a pure function of `(state, now)` and keep the single-flight ticker, because a pool multiplies the damage of two concurrent ticks reading one state.

**Out of scope:** a worker-process pool outside the tick engine. The tick engine is the only writer of `state.json`, so the pool lives inside `advance`. A materialized ready queue in `state.json` is rejected because it duplicates derived state that can drift; position is derived from the records, and a lane's next index is a read over them.

## Acceptance

1. A parser test accepts `parallel 3` on `foreach` and `repeat`, defaults to 1, and rejects `parallel 0` and `parallel` on a step.
2. A pool test with a fake spawner keeps three children in flight, and asserts a fourth is dispatched only after one returns.
3. A test asserts two different work items run concurrently while one item's implement, commit, and audit never overlap, its repeat rounds stay in order, and a sibling-block spec whose two `foreach` blocks both use `t1` keeps its lanes distinct.
4. A test returns two children of one round out of order and asserts the repeat predicate reads the round's document-order last return, not the last arrival.
5. A pool test with two children in flight asserts `iterations` never exceeds `budget.iterations` at any dispatch, and that `consecutive_errors` reaches the document-order value when a lower-index success and a higher-index failure land in the same tick.
6. A stop test with N children in flight asserts every dispatched record is abandoned and interrupted, and a pause test asserts in-flight returns still land.
7. A test asserts `completeRun` waits for the last in-flight child rather than firing on an exhausted position, that `snapshot.ts` reports the derived position, and that a v1 state whose missing records were passed by a jump backfills them `skipped` rather than re-running them.
