---
description: "Ensure a stop or abandon actually interrupts the child's running turn before archiving, instead of leaving a post-stop child spending and writing returns."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
updated: 2026-12-23T16:53:36Z
---

# Interrupt the child's running turn before archiving an abandoned session

## Goal

An abandoned dispatched child is interrupted and its running turn stops before or as the session is archived; a session that was not interrupted is surfaced rather than silently left to keep spending and write a discarded return.

## Context

- `src/tick.ts` `abandonDispatched` calls `spawner.interrupt` and then `abandonChild`, which archives the session; interrupt errors are caught and swallowed.
- Archiving a session does not stop a running turn, so in `run-20261220152555-824f0d` stopped step `s32@t1.w1.r1` continued to 22:25Z, succeeded, and wrote `mailbox/s32@t1.w1.r1.json` at 22:24Z, a return the stopped run discarded.
- The README says a stop abandons and interrupts a dispatched child without a valid return; the abandoned-child prompt hook only re-interrupts a session already reading busy at prompt time.

## Approach

Interaction scan of every terminal site in `src/tick.ts` that interrupts or archives a child session:

| Site | Today | In scope |
| --- | --- | --- |
| `abandonDispatched` (policy stop: `on_unmet`, `on_error`, `fail_fast`, `repeat_unmet`) | interrupt, then `abandonChild`; interrupt error swallowed | yes |
| `applyControl` `verb === "stop"`: dispatched-step loop and both fold-resolver loops | interrupt, then `abandonChild`; interrupt error swallowed | yes |
| Fold-resolver bound-overrun loops (step fold and completion fold) | interrupt, then `abandonChild`; interrupt error swallowed | yes |
| Dispatched-step bound overrun: retry branch | interrupt, then `archiveAbandonedChild`; interrupt error swallowed | yes |
| Dispatched-step bound overrun: terminal branch | `abandonChild` with no interrupt | yes |
| Fold-resolver dispatch prompt throw | interrupt, then `abandonChild`; interrupt error swallowed | yes |
| `failMissingReturn` | `abandonChild` with no interrupt; reached only after `spawner.state` reads the child idle with `idleAt` set | no — the child is already idle, so no running turn exists to stop |
| `dispatch` prompt throw | interrupt with the error swallowed; the session is never recorded or archived | no — the prompt that would start its turn threw and the session is never archived |

Every in-scope site applies the policy step 1 settles; `abandonChild` and `archiveAbandonedChild` remain the archive step with their best-effort contract. Acceptance item 1's operator stop exercises the `applyControl` `verb === "stop"` row, and a policy stop exercises `abandonDispatched`.

1. After `await spawner.interrupt`, verify the child is stopped with one `spawner.state({ sessionID, runDir })` read and the existing `busy()` predicate from `src/abandoned.ts` (a single read, no retry loop, no delay): stopped means a non-null state where `busy(state)` is false. A thrown `interrupt`, a still-busy state, and a `null` state read all count as not confirmed stopped; each is recorded by step 2's log entry and the archive still proceeds (`abandonChild`), matching Goal's "before or as", so a non-interrupted session is surfaced rather than swallowed.
2. Record the interrupt outcome in the run log so a post-stop active session is attributable.
3. Add a test in `test/state-machine.test.ts` with a fake spawner whose interrupt throws or whose session stays busy, asserting the outcome is surfaced and not silently treated as interrupted.

## Acceptance

- A test stops a run with a dispatched child and asserts the run log records that child's interrupt outcome reflecting the session's post-interrupt state; the child's interrupt is called before the session is archived is asserted as a supporting check, and the test fails on the unmodified tree, which logs no interrupt outcome.
- A test with a failing interrupt, a still-busy state read after a successful interrupt, or a `null` state read asserts the run log records the interrupt failure or the session's non-idle/unverifiable state instead of reporting a clean abandon.
- A test confirms an abandoned session's later return is not accepted into the stopped run.
- The package tests and type check pass.
