---
description: "Send one nudge to a dispatched macro child that is idle with no live work and no return, then fail as before if it still writes no return."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-07T18:35:04Z
updated: 2026-12-08T16:12:20Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Nudge a macro child that goes idle with no live work and no return

## Goal

A dispatched macro child that goes idle with no return and no live work receives one nudge prompt naming that nothing is running and asking for its return; if it still writes no return after the next grace window, the existing `return_missing` failure fires. The nudge reacts to the runtime's own liveness read, so it recovers the false wait whether the harness's completion label is stale or has been fixed upstream. The motivating case is `s19@t1.w2.r1`: the child received its `Dry run round 1` follow-up's result under the session's original `placeholder` label, believed a second round was outstanding, ended its turn, and cost a 6,658,615-token, 22-minute retry.

## Context

- `src/tick.ts` `reconcile` fails a dispatched record when the child is idle, `backgroundHeld` is false, and `now - idleAt >= RETURN_GRACE_MS`. `StepRecord` has no nudge marker, so a nudge followed by `continue` would re-nudge on every tick and the failure would never fire.
- `src/index.ts` `state()` reports `background: background.has(sessionID) || live === true` and `backgroundObserved: backgroundObserved.has(sessionID) || live !== null`. `hasLiveDescendant` is tri-state, but the boolean folds `null` into "not running", so the runtime cannot prove the nudge's claim that no subagent is running.
- `childWaiting` is computed before the grace branch and only opens a bound pause; the grace branch never consults it, so a child blocked on the host `question` prompt can be nudged or failed while it waits.
- `deps.spawner.prompt` is the same path dispatch uses. `test/fake.ts` `FakeChild.prompt` overwrites the recorded dispatch text and re-runs `reply`, so a test cannot tell a nudge from a dispatch.
- `validReturn` requires the candidate's `step` and `session` to match the record; a bare "write your return" nudge can yield a reply the runtime rejects.
- The [cross-location task](macro-loop_cross-location-background-and-late-return.md) edits the same `state()` mapping, grace branch, `StepRecord`, and `test/fake.ts`; when both are in flight, land that task first, and re-read those files before editing either way. The archived [child-liveness task](macro-loop_child-liveness.md) owns the original grace failure.
- The [wiki page](../../wiki/concepts/macro-loop-bounds-and-retry-budget.md) and the README's liveness paragraph describe the grace as a one-shot failure; both need the nudge.
- Evidence: `s19@t1.w2.r1` logged `return_missing` at 17:35:09.997Z; attempt 2 returned at 17:58:10.041Z with `tokens: 6658615` and `durationMs: 1320042`. The child session was idle from 17:34:03Z with no live descendant.

## Approach

1. **Carry the tri-state liveness.** Add `liveDescendant: boolean | null` to `ChildState` in `src/deps.ts`. In `src/index.ts` `state()`, keep the cross-location task's background derivation: its exported helper keeps ORing the hook set and the cross-location marker into `background`, and it stops folding the `hasLiveDescendant` result into that value, reporting that result as the separate `liveDescendant` field instead. Compute `backgroundHeld = childState.background || record.background === true || childState.liveDescendant !== false`: a marker-held lane child and an unreadable tree each hold the step rather than inviting a premature return, matching `hasLiveDescendant`'s documented contract that a `null` read keeps the hook-based state instead of treating the tree as idle, so `null` never fails a child at the grace period and never sends a nudge. Update every `ChildState` literal in `test/state-machine.test.ts` and `test/token-accounting.test.ts`, giving the `idle()` helper and the token-accounting fake `liveDescendant: false` for a definite empty read, and move the first-tick expectations to the nudge sequence in every test of `test/state-machine.test.ts` and `test/token-accounting.test.ts` whose final tick advances past `RETURN_GRACE_MS` with a child state carrying `liveDescendant: false`, no return written, and no background still held, then asserts a terminal `state.steps.<id>.status` — found by that selector at implementation time, never from a list written here — renaming each moved test to the behaviour it now checks: one nudge after the first grace, `return_missing` after the second.
2. **Make the nudge one-shot.** Add `nudgedAt?: number` to `StepRecord` in `src/state.ts`; set it when the nudge is sent; delete it in `dispatch` beside `delete record.background`. A record that has been nudged falls through to the existing failure on the next grace window.
3. **Send the nudge from `reconcile`.** Extend the grace condition with `!runWaiting && !childWaiting`. When the child is idle, `!backgroundHeld`, `now - idleAt >= RETURN_GRACE_MS`, `record.nudgedAt === undefined`, and `childState.liveDescendant === false`, send the nudge through `deps.spawner.prompt`, set `record.nudgedAt = now`, append a `return_nudged` log line carrying the step, attempt, and session, and `continue`. Every other case keeps the existing `return_missing` failure. The second window is measured from the nudge, not from `idleAt`: `src/deps.ts` documents that `idleAt` keeps its value while a new execution runs, and `reconcile`'s idle test is `idleAt >= busyAt`, so a returning `prompt` call leaves the old `idleAt` in place and `now - idleAt` is already past `RETURN_GRACE_MS`. For a record with `record.nudgedAt !== undefined`, instead of the existing `idleAt`-measured window, keep the existing idle and `!backgroundHeld` guards and measure the window as `now - record.nudgedAt >= RETURN_GRACE_MS`, so a nudged record fails one grace window after the nudge only once the child is idle again, never while it is still busy.
4. **Write a return-shaped nudge.** The text restates `Step id: <id>`, the canonical mailbox path as `write the file <path>`, and the session id. It says nothing is running for the session as far as the runtime's liveness read shows — no live subagent and no background work held — so the child learns the wait is over without being told that a shell whose idle event was missed is gone. It tells the child not to redo work, and asks it to write the return now with `macro_return` or the file contract. Keep it one short paragraph.
5. **Handle a dead session.** Wrap `deps.spawner.prompt` in `try/catch`; on a throw, append a `nudge_failed` log line and fail the record on that tick through the same steps the `return_missing` branch takes: count the attempt's measured usage into `record.tokens` and the run's `spentTokens`/`consumed`, set `status` and `returnStatus` to `failed` with a summary, and set `record.owedAction = "failure"` so `settleAll` runs `applyFailure` and the record's `on_error` policy applies, because the session cannot be woken.
6. **Make the test seam observable.** Add a prompt log to `FakeChild` so a test can see the nudge without losing the dispatch text, and let the existing `reply` hook answer the nudge turn.
7. **Update the prose.** Rewrite the wiki page's grace paragraph and the README's liveness paragraph to state the one-shot nudge before the failure.

**Out of scope:** the upstream completion-label fix, which belongs to the OpenCode harness; the cross-location background marker and late-return adoption, which the cross-location task owns; a repeated nudge loop, because one nudge per dispatch is the contract; changing the grace period or the tick interval.

## Acceptance

1. A test drives an idle child with no return, no background, and `liveDescendant: false`; after the first grace the tick sends exactly one nudge and keeps the record `dispatched`; after the second grace it fails with `return_missing`.
2. A test has the child answer the nudge with a valid return and asserts the step settles with no second dispatch and no `return_missing` line.
3. A test gives `liveDescendant: null` and asserts that after the first grace window the record stays `dispatched` with no nudge sent and no `return_missing` line, proving the unreadable tree holds the step rather than inviting a premature return.
4. A test gives a child waiting on the host `question` prompt and a test gives a paused run, and both assert no nudge is sent.
5. A test gives `liveDescendant: true` or a background flag and asserts no nudge is sent.
6. A test makes `spawner.prompt` throw for the nudge and asserts a `nudge_failed` line, the attempt's measured usage counted into `record.tokens` and `state.spentTokens`, and the record's `on_error` policy applied — a `retry` policy re-dispatches the step — with no second nudge.
7. A test asserts the nudge text carries the step id and mailbox path the fake parses, and that `validReturn` accepts the return the fake writes from it.
8. A test gives a child with `liveDescendant: false`, no background flag, and `backgroundObserved: false`, so the idle hook never reported its shells; it asserts the tick still sends the nudge, that the nudge text carries the two facts the tick read (`no live subagent`, `no background work held`), that the text makes no claim that a shell is absent, and that it tells the child not to redo work.
9. The `liveness`, `state-machine`, `token-accounting`, and `resume` suites pass with the idle-child expectations moved to the nudge sequence, and the package's `bun test` and `tsc --noEmit` pass.
10. The wiki page's grace paragraph and the README's liveness paragraph each state the one-shot nudge before the `return_missing` failure, with no surviving claim that the grace failure is the first response to an idle child.
11. A test drives a nudged attempt to `return_missing` under `on_error retry(1)`, lets the retry re-dispatch, and asserts the new attempt sends its own nudge, proving `dispatch` clears the nudge marker so each attempt gets one.
