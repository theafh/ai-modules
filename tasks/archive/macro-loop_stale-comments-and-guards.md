---
description: "Remove stale completion-fold-stop comments and dead lane_fold_failed guards and refresh the laneKeysOf doc comment."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T11:19:52Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Clean up stale lane-fold comments and dead guards

## Goal

The macro-loop source describes the current per-lane fold behavior: stale completion-fold-stop comments and dead `lane_fold_failed` guards are removed, and the `laneKeysOf` comment matches the worktree-frame behavior it implements.

## Context

- `src/tick.ts` still carries comments describing a completion-fold stop and compares `state.run.stopReason` against `lane_fold_failed`, while the value is never assigned at HEAD after the per-lane isolation change.
- `test/lane.test.ts` has a legacy test hand-writing the old stop reason to preserve a dead guard.
- `src/lanes.ts` `laneKeysOf` doc comment says a `foreach` frame always opens a lane and a `do` opens one only after a `foreach`, while the body also opens a lane on a `worktree` frame and allows a `do` inside a worktree block to open a nested lane; the file header already describes the worktree rule.

## Approach

1. Rewrite the `src/tick.ts` comments to the per-lane fold contract, remove the dead `lane_fold_failed` comparisons, and rewrite `test/lane.test.ts` `"a deferred failure policy preserves the lane_fold_failed stop reason"` to assert the current behavior: a failed step under the default `on_error` policy stops the run with `stopReason: "on_error"`.
2. Rewrite the `laneKeysOf` comment to match the function body and the file header.
3. Keep the per-lane fold tests passing.

## Acceptance

- `rg "lane_fold_failed" harness-plugins/opencode_v2/macro-loop/src` reports only the log-event site (`event: "lane_fold_failed"`), with no dead stop-reason comparison left, and `rg "terminal completion-fold failure stops the run|stops the run with a terminal escalation|terminal completion-fold stop keeps its own reason" harness-plugins/opencode_v2/macro-loop/src` reports no stale completion-fold-stop comment.
- The `laneKeysOf` doc comment states that a `worktree` frame opens a lane and that a `do` inside a worktree block opens a nested lane, and no longer claims a `do` opens a lane only after a `foreach` (it describes a `do` opening a lane once any enclosing `foreach` or `worktree` frame has opened one).
- The package tests and type check pass.
