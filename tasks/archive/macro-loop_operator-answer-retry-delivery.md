---
description: "Deliver an operator answer to every retry of the answered attempt until it settles, not only to the first re-dispatch."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T04:24:49Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Keep an operator answer across retries

## Goal

An operator answer reaches every retry of the answered attempt until that attempt settles, so a retry after a failed answered attempt still carries the answer in its brief.

## Context

- `src/tick.ts` dispatch clears `record.pendingAnswer` after rendering it into the prompt, and `consumeAnswers` marks the answer consumed, so the next retry of that step receives no answer line.
- The retry branch in `src/tick.ts` re-pends the record without restoring `pendingAnswer`.
- In `run-20261220152555-824f0d`, `s94` attempt 2 carried the answer and failed; attempt 3 had no answer line and returned a stale summary, while attempt 2's child later wrote the passing return.

## Approach

1. Keep the answered state and `pendingAnswer` on the step record until the record reaches a final terminal transition — one of the `TERMINAL_STATUSES` statuses (`done`, `failed`, `skipped`, `abandoned`) that the `on_error` policy leaves with no automatic re-pend. A `failed` record the policy re-pends is not settled: `applyFailure` `retry(n)`/`recover_fresh`/`run_backoff`, `reconcile` bound-overrun retry, and `handleDispatchError` `run_backoff`/`recover_fresh` return it to `pending` and keep `pendingAnswer`. A fresh question's answer overwrites `pendingAnswer` in `consumeAnswers`, and `park` resets `answered`.
2. Render the answer line on every retry of the answered attempt.
3. Clear `pendingAnswer` at that final terminal transition so a later dispatch of the record carries no answer line.
4. Rewrite in place the two README passages that state the answer re-dispatch, so both say the answer reaches every retry of the answered attempt until it settles: in `## Commands`, the paragraph beginning "`resume` accepts a paused run" (the clause "so the answered step re-dispatches with the answer in its brief"), and in `## Restart and ownership`, the paragraph beginning "A parked `awaiting_operator` run splits the recovery" (the same clause "so the answered step re-dispatches with the answer in its brief"). Replace each one-dispatch clause rather than appending a new sentence, so neither passage still states only the first re-dispatch.

## Acceptance

- A test parks a step, answers it, fails attempt 2, retries, and asserts attempt 3's prompt carries the `Operator answer to your earlier question:` line.
- A test answers a parked step, fails attempt 2 and retries, then settles the step; it asserts `state.steps[id].pendingAnswer` is still set after the retry dispatch, that it is cleared once the step settles, and that a re-dispatch of that same step after settlement carries no `Operator answer to your earlier question:` line.
- Existing inbox and state-machine tests pass, and the package tests and type check pass.
