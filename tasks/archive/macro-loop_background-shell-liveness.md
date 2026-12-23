---
description: "Hold a macro step while its child's shell job still runs, so the lost-return path does not retry and duplicate a live child."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-23T19:00:28Z
status: finished
implemented-by: Andreas Hoffmann
design-extended: false
reported-by: Andreas Hoffmann
---

# Hold a step while the child's shell job runs

## Goal

A dispatched macro child that ended its turn while a shell job it started is still running keeps its step waiting; the lost-return path does not nudge or fail it and no second child is dispatched for the same step. The step bound remains the last-resort kill.

## Context

- The lost-return branch in `src/tick.ts` computes `backgroundHeld` from `childState.background`, `record.background`, and `childState.liveDescendant`, and treats an idle child with `backgroundHeld` false as a lost return after `RETURN_GRACE_MS`.
- The `experimental.idle` hook in `src/index.ts` records background only from the idle event's `background` list; `src/liveness.ts` walks subagent sessions only; `src/background.ts` reads the marker file.
- A shell tool part still `running` when the child's turn ends is invisible to both paths, so the child reads idle. In run `run-20261220152555-824f0d` five retries and 11 of 13 `return_nudged` events fired while a shell tool part was running; `s139` attempt 1 kept editing the same worktree after attempt 2 was dispatched.
- The README liveness contract states that a child with background work still running keeps waiting and that the step bound is the last resort.

## Approach

1. Treat a running shell job as held background work, reading the shell state from the session's history: in `src/index.ts` `state()`, call `ctx.session.context({ sessionID })` and look through the returned session history for a running shell job in both shapes the `SessionMessageInfo` union carries: a `type: "shell"` session message whose top-level `status` is `running`, and an assistant `type: "tool"` part named `shell` whose `state.status` is `running`. Fold that reading into the `hookBackground` and `hookObserved` arguments `state()` passes to `backgroundForSession` — a running `shell` part contributes `hookBackground: true` and `hookObserved: true`, a successful read with no running `shell` part contributes `hookObserved: true` and no background, and a failed read contributes neither so the existing hook, marker, and session-tree sources decide. The hold then reaches the lost-return branch through the existing `childState.background` path, so `src/tick.ts`'s `backgroundHeld` needs no change. Update `backgroundDecision`'s doc comment in `src/background.ts` to name the session tool-part source beside the hook and marker.
2. Keep the step bound as the kill path; a held shell job never extends past the bound.
3. Rewrite the existing liveness passages in place rather than appending new sentences beside them, and settle the restart case: a running shell tool part does not hold a step across a server restart, because a shell part that predates this process's start is ignored under the same process-start-time boundary that ignores a previous process's background marker, so a shell that outlives the restart is not held to the bound. In `harness-plugins/opencode_v2/macro-loop/README.md` (`## Run directory`), replace "a shell is not a session, so the tree cannot see it. The idle hook is the only reporter of a shell" with the shell-tool-part read, and extend the restart sentence "The marker carries the server's pid and process start time, so a file left by a previous process is ignored rather than holding a step to its bound" to name the shell-part read beside the marker. In `wiki/concepts/macro-loop-bounds-and-retry-budget.md` (`## An idle child is a lost return`), replace "Background work is the one fact the session record does not carry" and "It deliberately makes no claim that a shell is absent, because the runtime cannot see a shell whose idle event it missed", and extend the restart sentence "A server restart does not carry a shell: the new process ignores the previous process's marker, and its first definite observation clears the persisted flag, so a shell that outlives the restart is not held to the bound" to name the shell-part read beside the marker and persisted flag. State the shell-job hold and the step bound as last resort in both. Rewrite the three code comments that become false in place: `src/index.ts` "The idle hook is the only place a child's background work is visible", `src/background.ts` "The idle hook is the only reporter of a child's background work", and `src/tick.ts` `nudgeText` "because the runtime cannot see a shell whose idle event it missed".
4. Add test fixtures under `test/` for a session carrying a running shell tool part and one whose shell part completed.

## Acceptance

- A test in `test/ticker.test.ts` dispatches a child whose session has a running shell tool part and no background list, with the step carrying `on_error retry(1)` so a lost-return failure would dispatch attempt 2; after `RETURN_GRACE_MS` it asserts the record stays `dispatched`, `log.jsonl` carries no `return_nudged` or `return_missing`, and no attempt 2 is dispatched.
- A test exercises the production mapping from a session's tool parts to the background decision, through the plugin `state()` seam in `src/index.ts` (a setup fake whose `ctx.session.context` returns a `SessionMessageInfo[]` session history carrying a `type: "shell"` session message with top-level `status` `running`, while `ctx.session.get` reports the session idle and no `background` list) or a direct unit test of the extracted tool-part mapping helper. It asserts the mapping reports held background work for that running shell message, and a companion case in the same test asserts the same hold for an assistant `type: "tool"` part named `shell` whose `state.status` is `running`, so the decision is not a hand-set `ChildState` field.
- The same test marks the shell part completed and the session idle with no live descendant; advancing past the grace logs the lost-return path.
- A bound-overrun test asserts the held step is still killed at its pause-excluded bound.
- The README (`## Run directory`) and wiki (`## An idle child is a lost return`) liveness passages name the running-shell hold and the bound as last resort, and the superseded statements are rewritten in place rather than left beside the new text: README "the tree cannot see it. The idle hook is the only reporter of a shell", wiki "Background work is the one fact the session record does not carry" and "cannot see a shell whose idle event it missed", and the code comments in `src/index.ts` ("The idle hook is the only place a child's background work is visible"), `src/background.ts` ("The idle hook is the only reporter of a child's background work"), and `src/tick.ts` ("the runtime cannot see a shell whose idle event it missed") no longer appear.
- The package tests and type check pass.
