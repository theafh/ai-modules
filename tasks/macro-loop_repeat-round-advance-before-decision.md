---
description: "Decide a repeat round's `until` before the scheduler dispatches the next round, so a repeat whose round already met its predicate never runs an extra round while a sibling holds the gate closed."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-06T15:00:00Z
updated: 2026-12-06T23:51:23Z
status: implemented
implemented-by: Andreas Hoffmann
design-extended: false
reported-by: Andreas Hoffmann
---

# Decide a repeat round before dispatching the next one

## Goal

A repeat round that has passed its `until` predicate is decided before the scheduler dispatches any instance of the next round, in a parallel run as well as a serial one. A later work item's repeat stops at the round that met its predicate even while an earlier item's work keeps the ordered-action gate closed, and `schedule` never starts round `r+1` while round `r` is still undecided.

## Context

`tick` (`src/tick.ts`) runs `settleAll` before `schedule` and again after it. `settleAll` phase 3 applies each terminal record's `owedAction` only when `gateOpen` holds, and `gateOpen` returns false while any lower-index record that is not parked is non-terminal. `allTerminalRange`, which `settleRounds` uses to decide a round, also requires `record.settledActionApplied === true` for a record that carries an `owedAction`. So a round can be fully terminal and still undecided when a lower-index record elsewhere in the run is pending.

`eligible` gates a next-round instance only through `earlierRoundsTerminal` (`src/tick.ts`, "Every instance of each enclosing repeat's earlier round must be terminal") and `laneOrdered`, and both read terminal status alone, so the `allTerminalRange` condition stated above is the whole of what holds a terminal round undecided. The documented intent is the opposite: `test/state-machine.test.ts`'s "a repeat's second round dispatches under a new id and round one never blocks" expects round one's return to be read before round two dispatches.

Reproduced on 2026-12-06 in a scratch test (since removed) with `foreach files(glob=tasks/*.md) as task parallel 2`, each item body `repeat max_rounds=3 on_unmet stop { step audit } until audit_stamped`, and both audits returning `audited: done`:

- Tick 0 dispatches `s3@t1.r1` and `s3@t2.r1`.
- Tick 1 promotes both audits to `done`; `settleRounds` exits `t1`'s round one (marking `t1` rounds two and three `skipped`), but `t2`'s round one stays undecided because its `owedAction: "reset"` was never applied — `gateOpen` was closed by `t1`'s then-pending rounds two and three. `schedule` then dispatches `s3@t2.r2`; only the post-schedule `settleAll` applies `t2`'s reset and exits its round one.
- Result: `s3@t2.r2` runs although `s3@t2.r1`'s audit already returned `audited: done`, and `s3@t2.r3` is then skipped.

The same mechanism is visible in run `run-20261206072414-49570c`. Its `state.json` shows `s28@t1.t1.r2` with `returnStatus: "ok"`, summary `audited: …`, `owedAction: "reset"`, and `settledActionApplied: false`, while `state.decidedRounds` carries no `s26|t1.t1` key and `log.jsonl` carries no `repeat_met` line. `s27@t1.t1.r3` was dispatched in the same tick that `s28@t1.t1.r2` returned, so a macro task that its audit had already stamped ran an unnecessary third implement round. The gate was held closed by earlier-index work items (`s17@t1.t3.r1` dispatched, and further `t3`–`t6` instances pending).

This defect predates and is independent of the hot-swap reload: `src/tick.ts`'s hot-swap change adds only the `hotSwap` call after `reconcile`, and `settleRounds`, `gateOpen`, `allTerminalRange`, and `eligible` are untouched.

## Approach

1. **Make the round decision independent of the ordered-action gate for an unsettled reset.** Decide a round from its records' terminal status and its `until` predicate, ignoring a record whose `owedAction` is `"reset"` and whose `settledActionApplied` is still false. `allTerminalRange` (`src/tick.ts`, its `record.owedAction !== undefined && !record.settledActionApplied` guard) currently defers on any `owedAction` that has not been applied, and that condition is what holds a round undecided behind another lane's pending work. Keep the deferral for `owedAction === "failure"`: `failed` is a member of `TERMINAL_STATUSES` (`src/state.ts`), `settleAll` phase 1 sets `status = "failed"` with `owedAction = "failure"` (`src/tick.ts`, the `else` branch after `record.status = "done"`), and `applyFailure`'s `retry(n)` branch sets the record back to `pending` (`src/tick.ts`, the `record.retries += 1` branch), so deciding such a round as unmet would release `r+1` beside the retried `r`. Keep the existing `owedAction` ordering for the counter and the failure policy; only the reset case stops feeding the round decision.
2. **Keep an undecided round from starting its successor.** Add the decided check to the scheduler's repeat gate: an instance in round `r+1` is eligible only when every earlier round of the same repeat is terminal and decided. Reuse `state.decidedRounds` and `exitRepeat`'s marking, and let a round that has rounds left record its key with `markDecided` as `settleRounds` already does.
3. **Preserve the current semantics.** A round whose predicate fails with rounds left still releases the next round; a round that meets `until` still marks the remaining rounds `skipped` and exits; `max_rounds` plus `on_unmet` still applies when the last round is unmet. `exitRepeat` still marks the skipped remainder and nested rounds decided.
4. **Test the parallel case.** Add a case to `test/parallel.test.ts` (or `test/state-machine.test.ts`) with a two-item `parallel 2` foreach whose body is a `repeat` around one `audit` step: settle the earlier item's audit so its repeat exits, keep the later item's audit returning `audited: done`, tick once, and assert the later item dispatches exactly `s3@t2.r1` and never `s3@t2.r2`. Add a second case where the earlier item stays `dispatched` across several ticks and the later item still dispatches only its first round. Add a regression case for the existing serial behaviour so the fix does not change it.

**Out of scope:** changing the ordered-action gate for the consecutive-error counter or the failure policy; changing `until` predicate semantics; hot-swap spec reload; the `do` loop's iteration advance, which carries its own placeholder gating.

## Acceptance

1. A test with a `parallel 2` foreach over two items, each body a `repeat { step audit } until audit_stamped`, where both audits return `audited: done`, dispatches only `s3@t1.r1` and `s3@t2.r1`, and `state.decidedRounds` carries both repeats' round-one keys.
2. The same shape with the earlier item's audit left `dispatched` and the later item's audit returning `audited: done` dispatches only the later item's round one across several ticks and never its round two.
3. A round that does not meet its predicate with rounds left still releases the next round, and a round that meets it still marks the remainder `skipped`; `test/state-machine.test.ts`'s existing repeat cases keep passing unchanged.
4. `bun test` and `bun run typecheck` pass from `harness-plugins/opencode_v2/macro-loop`, and `make lint` is clean.

5. A `repeat { step audit } until audit_stamped` whose audit returns a failure that `retry(n)` will retry does not release its next round: while that record carries `owedAction: "failure"` and `settledActionApplied: false`, `state.decidedRounds` carries no key for the round and no `r+1` instance is dispatched, and the retry then re-dispatches the same round's step.
