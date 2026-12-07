---
description: "Send one nudge to a dispatched macro child that is idle with no live work and no return, then fail as before if it still writes no return."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-07T18:35:04Z
updated: 2026-12-07T18:36:19Z
status: open
reported-by: Andreas Hoffmann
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
- The [cross-location task](macro-loop_cross-location-background-and-late-return.md) edits the same `state()` mapping, grace branch, `StepRecord`, and `test/fake.ts`; when both are in flight, land that task first, and re-read those files before editing either way. The archived [child-liveness task](archive/macro-loop_child-liveness.md) owns the original grace failure.
- The [wiki page](../../wiki/concepts/macro-loop-bounds-and-retry-budget.md) and the README's liveness paragraph describe the grace as a one-shot failure; both need the nudge.
- Evidence: `s19@t1.w2.r1` logged `return_missing` at 17:35:09.997Z; attempt 2 returned at 17:58:10.041Z with `tokens: 6658615` and `durationMs: 1320042`. The child session was idle from 17:34:03Z with no live descendant.

## Approach

1. **Carry the tri-state liveness.** Add `liveDescendant: boolean | null` to `ChildState` in `src/deps.ts`. In `src/index.ts` `state()`, report `background` from the hook set alone and `liveDescendant` from `hasLiveDescendant`. Compute `backgroundHeld = childState.background || record.background === true || childState.liveDescendant === true`, so an unreadable tree holds the step rather than inviting a premature return. Update every `ChildState` literal in `test/state-machine.test.ts` and `test/token-accounting.test.ts`.
2. **Make the nudge one-shot.** Add `nudgedAt?: number` to `StepRecord` in `src/state.ts`; set it when the nudge is sent; delete it in `dispatch` beside `delete record.background`. A record that has been nudged falls through to the existing failure on the next grace window.
3. **Send the nudge from `reconcile`.** Extend the grace condition with `!runWaiting && !childWaiting`. When the child is idle, `!backgroundHeld`, `now - idleAt >= RETURN_GRACE_MS`, `record.nudgedAt === undefined`, and `childState.liveDescendant === false`, send the nudge through `deps.spawner.prompt`, set `record.nudgedAt = now`, append a `return_nudged` log line carrying the step, attempt, and session, and `continue`. Every other case keeps the existing `return_missing` failure. The nudge's new turn resets `idleAt`, so the existing grace test supplies the second window; add no second deadline.
4. **Write a return-shaped nudge.** The text restates `Step id: <id>`, the canonical mailbox path as `write the file <path>`, and the session id. It says no shell or subagent is running for the session, tells the child not to redo work, and asks it to write the return now with `macro_return` or the file contract. Keep it one short paragraph.
5. **Handle a dead session.** Wrap `deps.spawner.prompt` in `try/catch`; on a throw, append a `nudge_failed` log line and fail the record on that tick, because the session cannot be woken.
6. **Make the test seam observable.** Add a prompt log to `FakeChild` so a test can see the nudge without losing the dispatch text, and let the existing `reply` hook answer the nudge turn.
7. **Update the prose.** Rewrite the wiki page's grace paragraph and the README's liveness paragraph to state the one-shot nudge before the failure.

**Out of scope:** the upstream completion-label fix, which belongs to the OpenCode harness; the cross-location background marker and late-return adoption, which the cross-location task owns; a repeated nudge loop, because one nudge per dispatch is the contract; changing the grace period or the tick interval.

## Acceptance

1. A test drives an idle child with no return, no background, and `liveDescendant: false`; after the first grace the tick sends exactly one nudge and keeps the record `dispatched`; after the second grace it fails with `return_missing`.
2. A test has the child answer the nudge with a valid return and asserts the step settles with no second dispatch and no `return_missing` line.
3. A test gives `liveDescendant: null` and asserts no nudge is sent.
4. A test gives a child waiting on the host `question` prompt and a test gives a paused run, and both assert no nudge is sent.
5. A test gives `liveDescendant: true` or a background flag and asserts no nudge is sent.
6. A test makes `spawner.prompt` throw for the nudge and asserts a `nudge_failed` line and a failed record with no second nudge.
7. A test asserts the nudge text carries the step id and mailbox path the fake parses, and that `validReturn` accepts the return the fake writes from it.
8. The existing `liveness`, `state-machine`, `token-accounting`, and `resume` tests pass, and the package's `bun test` and `tsc --noEmit` pass.
9. The wiki page's grace paragraph and the README's liveness paragraph each state the one-shot nudge before the `return_missing` failure, with no surviving claim that the grace failure is the first response to an idle child.
