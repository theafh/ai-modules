---
description: "Adopt a valid mailbox return already on disk when an operator stop is consumed, so the finished step is not abandoned and re-dispatched."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-13T17:15:54Z
updated: 2026-12-13T17:15:54Z
status: open
reported-by: Andreas Hoffmann
---

# Adopt a written return when an operator stop is consumed

## Goal

An operator `stop` that lands on a step whose child has already written a valid mailbox return adopts that return, settles the step `done`, and never re-dispatches it. A stop whose child has written no return keeps today's behaviour: measure the usage, interrupt the child, abandon the record, and re-dispatch it on resume.

## Context

- `tick()` in `src/tick.ts` runs `applyControl` before `reconcile` (the `openStallGap` / `applyControl` / `reconcile` sequence). The `verb === "stop"` branch of `applyControl` measures usage, interrupts the child, calls `abandonChild`, and sets `record.status = "abandoned"` without calling `readReturn`. `reconcile` then skips the record on its `if (record.status !== "dispatched") continue` guard, so a canonical `mailbox/<step-id>.json` that existed before the stop is never read on that tick or a later one.
- `resumeStopped` clears an `abandoned` record back to `pending` in its block that resets a `failed` or `abandoned` record, with no read either, and the next dispatch moves the waiting return aside and re-runs the step.
- Live evidence: run `run-20261208234531-c30ab6`, step `s8@w13.r1`. The child recorded its return at 15:14:41 and the operator stop landed at 15:40:27; the step was re-dispatched as attempt 2 and re-audited for 20 minutes. The pre-stop return survives as `mailbox/s8@w13.r1.2.json` with `status: "ok"` and a full audit summary.
- The archived core-runtime rule (`tasks/archive/macro-loop_core-runtime.md`, the sentence beginning `An operator stop moves the in-flight step to`) says `abandoned` is terminal, reconcile never promotes it, and a later mailbox return for that step changes nothing. The fix keeps that rule: a return written *after* the abandon is still ignored. It reads the return *before* the record becomes abandoned, so the rule and the fix agree and the archived task needs no body change.
- The `wind-down` test `a stop records HEAD, porcelain status, and changed paths, and leaves the tree untouched` in `test/resume.test.ts` writes its return after the stop tick and stays green. The test `an operator stop re-dispatches the abandoned step with a cleared retry state` in the same file dispatches a child that never returns and stays green. No test covers a return present at the stop tick.

## Approach

1. In the operator-stop branch, for each `dispatched` record, read `readReturn(runDir, record) ?? adoptMisnamedReturn(state, runDir, record, now)` before measuring usage. On a valid return, `await acceptReturn(...)` and `continue` past the interrupt, `abandonChild`, the `abandoned` write, the per-record `stop` line, and the checkpoint for that record.
2. Keep the stop visible. The per-record `stop` line is skipped for an adopted record, and the `first === null` fallback does not fire once any dispatched record was seen, so append one run-level `{ event: "stop", reason: "operator" }` line when the loop wrote no per-record `stop` line. `acceptReturn` logs the `return` line, and no record ever carries both `abandoned` and `returned`.
3. `acceptReturn` sets `returned`, and `settleAll` Phase 1 promotes it to `done` in the same tick because `settleAll`'s `if (state.run.status === "done" || state.run.status === "failed") return` is its only run-status gate. The derived cursor (`positionOf` in `src/state.ts`) advances with the terminal record, so no resume step is needed for an adopted record.
4. A return that carries a question parks the record, and `park` overwrites `stopped` with `awaiting_operator` (its `record.preParkStatus = state.run.status`, then `state.run.status = "awaiting_operator"`). Adopt the return and let it park: the work is finished and the question is real. The operator answers it, and the stop's remaining effect is that the run stays stopped for steps that have not returned.
5. Leave `resumeStopped` unchanged. A resume-time read cannot separate a return written before the stop from a partial return written after a best-effort interrupt, and it mis-handles a record whose failure policy already ran. The stop-branch read is the safe seam.
6. Scope the change to the operator branch. The policy-stop paths (`abandonDispatched` in `src/tick.ts`) run after `reconcile` in the same tick and carry only a sub-second race.

**Out of scope:** a resume-side adoption check; the policy-stop paths; the registry and version surfaces.

## Acceptance

1. A state-machine test drives a stop whose child has written a valid return before the stop tick, and asserts the record settles `done`, no second dispatch occurs, and one `return` line is logged.
2. A state-machine test drives a stop whose child has written no return, and asserts the record is `abandoned` and re-dispatched on resume with the retry state cleared.
3. A test asserts a return written after the stop tick is still ignored, and the two named `test/resume.test.ts` tests pass unchanged.
4. A test drives a question-bearing return at the stop tick and asserts the record parks and the run reaches `awaiting_operator`.
5. A test asserts the adopted stop still logs one run-level `stop` event and that no record holds both `abandoned` and a `return`.
