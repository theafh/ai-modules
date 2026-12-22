---
description: "Remove stale completion-fold-stop comments and dead lane_fold_failed guards and refresh the laneKeysOf doc comment."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Clean up stale lane-fold comments and dead guards

## Goal

The macro-loop source describes the current per-lane fold behavior: stale completion-fold-stop comments and dead `lane_fold_failed` guards are removed, and the `laneKeysOf` comment matches the worktree-frame behavior it implements.

## Context

- `src/tick.ts` still carries comments describing a completion-fold stop and compares `state.run.stopReason` against `lane_fold_failed`, while the value is never assigned at HEAD after the per-lane isolation change.
- `test/lane.test.ts` has a legacy test hand-writing the old stop reason to preserve a dead guard.
- `src/lanes.ts` `laneKeysOf` doc comment says a `foreach` frame always opens a lane and a `do` opens one only after a `foreach`, while the body also opens a lane on a `worktree` frame and allows a `do` inside a worktree block to open a nested lane; the file header already describes the worktree rule.

## Approach

1. Rewrite the `src/tick.ts` comments to the per-lane fold contract and remove the dead `lane_fold_failed` comparisons and the test that pins them (or rewrite it to the current behavior).
2. Rewrite the `laneKeysOf` comment to match the function body and the file header.
3. Keep the per-lane fold tests passing.

## Acceptance

- `rg "lane_fold_failed" harness-plugins/opencode_v2/macro-loop/src` reports no dead stop-reason comparison or stale completion-fold-stop comment.
- The `laneKeysOf` doc comment states that a `worktree` frame opens a lane and that a `do` inside a worktree block opens a nested lane.
- The package tests and type check pass.
