---
description: "Hold a macro step while its child's shell job still runs, so the lost-return path does not retry and duplicate a live child."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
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

1. Treat a running shell job as held background work, matching the hold-shell direction: read shell or job state from the session (tool parts or host event) and include it in the background decision (`ChildState`, the background helper, and the idle hook path).
2. Keep the step bound as the kill path; a held shell job never extends past the bound.
3. Update the README and wiki liveness paragraphs to state the shell-job hold.
4. Add test fixtures under `test/` for a session carrying a running shell tool part and one whose shell part completed.

## Acceptance

- A test in `test/liveness.test.ts` or `test/ticker.test.ts` dispatches a child whose session has a running shell tool part and no background list; after `RETURN_GRACE_MS` it asserts the record stays `dispatched`, `log.jsonl` carries no `return_nudged` or `return_missing`, and no attempt 2 is dispatched.
- The same test marks the shell part completed and the session idle with no live descendant; advancing past the grace logs the lost-return path.
- A bound-overrun test asserts the held step is still killed at its pause-excluded bound.
- The README and wiki liveness paragraphs name the running-shell hold and the bound as last resort.
- The package tests and type check pass.
