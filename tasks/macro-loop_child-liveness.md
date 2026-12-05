---
description: "Fail a macro step within a short grace period when its dispatched child is idle with no return, while waiting for busy or background-running children and keeping the step bound as the last resort."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-05T09:34:52Z
updated: 2026-12-05T09:34:52Z
status: open
reported-by: Andreas Hoffmann
---

# Fail a macro step whose idle child wrote no return

## Goal

A dispatched macro child that is idle and has written no canonical or adoptable return is treated as a lost return within a short grace period, not as a child still working. The runtime logs `return_missing`, counts the child's measured usage, and applies the step's `on_error` policy through the existing failure path. A child that is busy, in provider retry, or has background work still running keeps waiting, and the step bound remains the last resort. A resumed run reconciles the same way on its first tick, so a restart no longer leaves a finished child's step waiting for hours.

## Context

`src/deps.ts`'s `ChildSpawner` exposes `create`, `prompt`, `interrupt`, and `usage`, but no liveness read. `src/tick.ts`'s `reconcile` therefore treats a missing mailbox as "still working" until `dispatchedAt + instance.boundMs` passes; an `implement` step's bound can be 8 h, so a child that finished at 07:00 leaves the run stalled until 14:48. The archived [error-policy task](archive/macro-loop_error-policy-and-backoff.md) named the rule "no return is not done"; this task completes it: no return from an idle child is a failure, not an indefinite wait.

`ctx.session.get` returns the session's `outcome` and its `time.idle` and `time.busy` values. The schema records that `time.idle` still holds the previous execution's end while a new execution runs, so the runtime must compare the two: a session is currently idle only when `idleAt !== null && (busyAt === null || idleAt >= busyAt)`. The `experimental.idle` hook exposes the `background` list for shells and subagents still running after a turn; a session can be idle while that work continues, so the liveness check must treat a non-empty background list as "still working".

The sibling tasks are [the return-tool task](macro-loop_return-tool.md) and [the return-adoption task](macro-loop_return-adoption.md). This task runs its check only after the adoption scan finds nothing, so it ships after the adoption task. It shares `src/index.ts` and `test/fake.ts` with the return-tool task; re-read both files before editing and keep each task's edit to its own region.

## Approach

1. **Extend the spawner seam.** In `src/deps.ts`, add a `ChildState` carrying `outcome` (`"succeeded" | "failed" | "interrupted" | null`), `idleAt`, `busyAt`, and `background`, and add `state(input: { sessionID })` to `ChildSpawner`. Implement it in `src/index.ts` with `ctx.session.get`, mapping the session's `outcome` and `time.idle`/`time.busy`, and return null when the read throws. Keep `usage` unchanged so existing token accounting is untouched.
2. **Track background work.** In `src/index.ts`, register `ctx.session.hook("experimental.idle", ...)` and keep a set of dispatched child session ids whose `background` list is non-empty. Clear a session when it goes idle with an empty list. Return that flag from `state()` and dispose the hook registration in the plugin cleanup. This prevents a macro child that spawned a background shell or subagent from being failed while that work is still running.
3. **Detect the idle-without-return case.** In `src/tick.ts`'s `reconcile`, after the canonical read and the adoption scan both fail, and only once `now - dispatchedAt >= RETURN_GRACE_MS` (60 s), read the child state. When the session is currently idle, `background` is false, and `now - idleAt >= RETURN_GRACE_MS`, set the record `failed` with `returnStatus: "failed"`, a summary naming the session and outcome, and `owedAction: "failure"`; count the measured usage through the existing `measuredUsage` helper; append a `return_missing` log line carrying `step`, `verb`, `session`, `outcome`, `idleAt`, and `durationMs`. Let `settleAll` phase 3 apply the step's `on_error` policy, so a `retry(n)` re-dispatches and a `skip` or `stop` behaves exactly as it does for any other failure. Keep the existing bound branch unchanged as the fallback when the state read is null or the child never goes idle.
4. **Keep the signal honest.** Treat `outcome: null` on an idle session as a finished turn with an unknown outcome and fail it; an idle macro child has no other legitimate reason to stop without a return. Do not fail a session whose `busyAt` is newer than its `idleAt`, a session in provider retry, or one with background work. Do not interrupt an already-idle child.
5. **Test the states.** Extend `test/fake.ts` with a `stateOf(sessionID)` hook defaulting to `null`, so every existing test keeps waiting for the bound. Add tests for an idle successful child with no return, a busy child, a background child, an idle child that writes a return during the grace period, and a resumed run whose state already holds an idle child with no return. Keep the existing `re-dispatches a lost child once, then fails, honouring the spec bound` test passing unchanged.

**Out of scope:** the `macro_return` tool, which the return-tool task owns; content-based adoption, which the return-adoption task owns; changing the tick interval or the step-bound semantics; a new operator status line for a live child's idleness.

## Acceptance

1. A test in `test/state-machine.test.ts` dispatches a step whose `on_error` is `skip`, gives the fake child `stateOf` an idle session with `outcome: "succeeded"` and no mailbox reply, advances the fake clock past the grace period, ticks, and asserts the record is `skipped` with a summary naming the session and outcome and `log.jsonl` carries `return_missing`.
2. A test with a step whose `on_error` is `retry(1) stop` asserts the same idle state re-dispatches the step once after the backoff, and that a second idle-without-return attempt reaches the retry cap and stops the run.
3. A test gives the fake child a busy session (`busyAt` newer than `idleAt`) and no reply, advances past the grace period, ticks, and asserts the record stays `dispatched`.
4. A test gives the fake child an idle session with `background: true` and no reply, advances past the grace period, ticks, and asserts the record stays `dispatched`; clearing the flag and ticking again fails it.
5. A test writes the return during the grace period and asserts the step settles as a normal return, with no `return_missing` line.
6. A test starts from a run directory whose state holds a dispatched record and an idle child with no return, ticks once after the grace period, and asserts the record is failed rather than re-dispatched or left waiting.
7. The existing `test/state-machine.test.ts` bound test and `test/resume.test.ts` still pass, and `test/token-accounting.test.ts` still passes.
