---
description: "Ensure a stop or abandon actually interrupts the child's running turn before archiving, instead of leaving a post-stop child spending and writing returns."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Interrupt the child's running turn before archiving an abandoned session

## Goal

An abandoned dispatched child is interrupted and its running turn stops before or as the session is archived; a session that was not interrupted is surfaced rather than silently left to keep spending and write a discarded return.

## Context

- `src/tick.ts` `abandonDispatched` calls `spawner.interrupt` and then `abandonChild`, which archives the session; interrupt errors are caught and swallowed.
- Archiving a session does not stop a running turn, so in `run-20261220152555-824f0d` stopped step `s32@t1.w1.r1` continued to 22:25Z, succeeded, and wrote `mailbox/s32@t1.w1.r1.json` at 22:24Z, a return the stopped run discarded.
- The README says a stop abandons and interrupts a dispatched child without a valid return; the abandoned-child prompt hook only re-interrupts a session already reading busy at prompt time.

## Approach

1. Confirm the interrupt reached the child or retry/verify the session is stopped or idle before archiving; do not silently swallow an interrupt failure.
2. Record the interrupt outcome in the run log so a post-stop active session is attributable.
3. Add a test in `test/state-machine.test.ts` with a fake spawner whose interrupt throws or whose session stays busy, asserting the outcome is surfaced and not silently treated as interrupted.

## Acceptance

- A test stops a run with a dispatched child and asserts the child's interrupt is called before the session is archived.
- A test with a failing interrupt asserts the run log records the interrupt failure or the session's non-idle state instead of reporting a clean abandon.
- A test confirms an abandoned session's later return is not accepted into the stopped run.
- The package tests and type check pass.
