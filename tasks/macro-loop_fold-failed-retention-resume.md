---
description: "Clear a settle-time fold_failed worktree retention on resume and after a successful later fold so the worktree is removed."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Clear settle-time fold_failed retention on resume

## Goal

A `fold_failed` worktree retention created by a settle-time fold failure (a `commit` or `finish` step inside a `worktree` block) is cleared when the run resumes and the later fold succeeds, so the worktree and branch are removed and status stops reporting the stale `fold_failed` reason.

## Context

- The resume clearing block in `src/tick.ts` iterates only terminal `state.laneFolds` entries, so `state.retainedWorktrees[key]` from a settle-time fold failure survives resume.
- `finalizeLanes` skips a retained worktree key, so even a successful fold after resume never removes the worktree or branch.
- The README lane-fold section states that a resumed run clears the retention and removes the worktree once the fold succeeds.

## Approach

1. On resume, clear `state.retainedWorktrees` entries for settle-time fold failures as well as terminal lane folds, or clear the entry when the re-dispatched fold succeeds.
2. Clear the stale fold-failure reason from status once the fold succeeds.
3. Add a test in `test/lane.test.ts` that creates a settle-time fold failure in a worktree block, resumes, makes the later fold succeed, and asserts worktree removal and cleared status.

## Acceptance

- A test reproduces a settle-time fold failure inside a worktree block, resumes the run, lets the fold succeed, and asserts the retained-worktree entry is cleared, the worktree and branch are removed, and status no longer reports `fold_failed`.
- A test confirms a terminal lane-fold retention still follows its documented per-lane lifecycle.
- The package tests and type check pass.
