---
description: "Deliver an operator answer to every retry of the answered attempt until it settles, not only to the first re-dispatch."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Keep an operator answer across retries

## Goal

An operator answer reaches every retry of the answered attempt until that attempt settles, so a retry after a failed answered attempt still carries the answer in its brief.

## Context

- `src/tick.ts` dispatch clears `record.pendingAnswer` after rendering it into the prompt, and `consumeAnswers` marks the answer consumed, so the next retry of that step receives no answer line.
- The retry branch in `src/tick.ts` re-pends the record without restoring `pendingAnswer`.
- In `run-20261220152555-824f0d`, `s94` attempt 2 carried the answer and failed; attempt 3 had no answer line and returned a stale summary, while attempt 2's child later wrote the passing return.

## Approach

1. Keep the answered state and `pendingAnswer` until the step settles (done, failed, abandoned, or a new question is answered) or restore it when the retry branch re-pends the record.
2. Render the answer line on every retry of the answered attempt.
3. Clear the answer once the step settles so a later unrelated dispatch does not carry it.
4. Update the README answer/resume section to state retry delivery.

## Acceptance

- A test parks a step, answers it, fails attempt 2, retries, and asserts attempt 3's prompt carries the `Operator answer to your earlier question:` line.
- A test settles the step after the answer and dispatches an unrelated step; the unrelated prompt carries no answer line.
- Existing inbox and state-machine tests pass, and the package tests and type check pass.
