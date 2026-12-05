---
description: "Log and surface a failed lane-worktree removal after a completed fold, so a leftover worktree and branch are visible with the git error instead of silently surviving the run."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-05T09:39:56Z
updated: 2026-12-05T09:39:56Z
status: open
reported-by: Andreas Hoffmann
---

# Make a failed lane-worktree cleanup visible

## Goal

When a completed lane's worktree cannot be removed, the runtime records the failure instead of discarding it. `finalizeLanes` logs a `lane_remove_failed` event carrying the lane key, the worktree path, and the git error text; a failed local or remote branch deletion is logged too. A run that completes with a leftover lane worktree appends a `lane_cleanup_pending` line naming it. The worktree removal still retries on every tick while the run is tickable, and the operator can see why a worktree survived without reproducing the run.

## Context

`src/tick.ts`'s `finalizeLanes` removes a completed lane's worktree and branch after a successful fold. The run `run-20261204221912-7f4734` finished `done` with lane `s1/t1` terminal, its folds `clean` and `folded`, and its tree clean, yet the lane worktree and branch survived until an operator removed them by hand. The run's `log.jsonl` carried the `lane_worktree` creation line and none of `lane_removed`, `lane_dirty`, `lane_fold_failed`, or `lane_remote_delete_failed`. The only silent exit is `finalizeLanes`'s `if (!removal.removed) continue` after `removeLaneWorktree` returns `removed: false`.

`src/lanes.ts`'s `removeLaneWorktree` returns `removed: false` when `git worktree remove --force` fails, then attempts `git branch -D` and `git push origin --delete` regardless. Its `git` helper catches every error and returns `null`, so the stderr that explains the failure is discarded. The underlying reason the removal command failed is unverified; this task captures the evidence rather than guessing a cause.

The archived [lane-isolation task](archive/macro-loop_lane-isolation.md) established the retention policy: a dirty, abandoned, or skipped-fold lane keeps its worktree as evidence, and a completed clean lane's worktree and branch are removed. This task does not change that policy; it makes a failure of the removal step visible and keeps the completed-run state honest.

This is the lane-lifecycle cleanup path, independent of the child return-contract work. The return tasks edit `src/tick.ts`'s `reconcile` and the spawner seam; this task edits `finalizeLanes`, `completeRun`, and `src/lanes.ts`. The two changes share the file but not the function or the failure mode.

## Approach

1. **Capture the git result.** In `src/lanes.ts`, add a helper that returns the exit status, stdout, and stderr for a git invocation, or extend `removeLaneWorktree` to return `{ removed, branchDeleted, remoteDeleted, error? }` with the removal error text. Keep the existing `git` helper for callers that only need a success/failure boolean.
2. **Log every outcome.** In `finalizeLanes`, when `removal.removed` is false, append `lane_remove_failed` with `lane`, `path`, and the captured `error`; continue to the next lane. When the worktree was removed but the local branch deletion failed, append `lane_branch_delete_failed` with `lane` and `branch`. Keep `lane_remote_delete_failed` for a failed remote deletion and move it so it fires whether or not the worktree removal succeeded. The existing `lane_removed` line stays the success signal.
3. **Surface a completed-run leftover.** In `completeRun`, before the terminal `done` line, scan the lane keys for worktree paths that still exist and append one `lane_cleanup_pending` line per leftover with `lane` and `path`. This makes a completed run with a leftover worktree visible in its own log rather than only in the filesystem, and keeps the terminal `done` line last.
4. **Keep the retry.** `finalizeLanes` already runs every tick, so a failed removal retries while the run is running or stopped with non-terminal records. Do not add a new stop or fail policy for a cleanup failure; the run's work is done. The task is observability, not a change to the lane retention rules.
5. **Test the failure path.** Use a temporary git repository and a lane worktree, lock the worktree with `git worktree lock`, and tick a completed lane. Assert `lane_remove_failed` carries the lane, path, and a non-empty error, and that the branch still exists. Unlock the worktree, tick again, and assert `lane_removed` and the branch deletion. Add a `completeRun` test with a leftover worktree that asserts `lane_cleanup_pending`.
6. **Document.** Name the new events in `README.md`'s lane cleanup passage, beside the existing `lane_dirty`, `lane_fold_failed`, and `lane_removed` events.

**Out of scope:** finding or fixing the underlying git failure that made the removal command fail; changing the dirty, abandoned, or skipped-fold retention policy; sweeping worktrees from runs that are already finished; the child return contract.

## Acceptance

1. A test in `test/lane.test.ts` creates a completed lane, locks its worktree, ticks, and asserts `log.jsonl` carries `lane_remove_failed` with the lane key, the worktree path, and a non-empty git error; the worktree and its branch still exist.
2. Unlocking the worktree and ticking again removes the worktree, logs `lane_removed`, and deletes the lane branch.
3. A forced local branch-deletion failure logs `lane_branch_delete_failed` with the lane and branch instead of disappearing.
4. A test drives `completeRun` with a leftover lane worktree and asserts `lane_cleanup_pending` names the lane and path, and that the terminal `done` line follows it.
5. The existing `test/lane.test.ts` cases for a dirty worktree, an abandoned lane, and a skipped folding step still pass and still keep their worktrees.
6. `README.md`'s lane cleanup passage names `lane_remove_failed`, `lane_branch_delete_failed`, and `lane_cleanup_pending` beside the existing cleanup events.
