---
description: "Clear a settle-time fold_failed worktree retention on resume and after a successful later fold so the worktree is removed."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-23T21:53:09Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Clear settle-time fold_failed retention on resume

## Goal

A `fold_failed` worktree retention created by a settle-time fold failure (a `commit` or `finish` step inside a `worktree` block) is cleared when the run resumes and the later fold succeeds, so the worktree and branch are removed and status stops reporting the stale `fold_failed` reason.

## Context

- The resume clearing block in `src/tick.ts` iterates only terminal `state.laneFolds` entries, so `state.retainedWorktrees[key]` from a settle-time fold failure survives resume.
- `finalizeLanes` skips a retained worktree key, so even a successful fold after resume never removes the worktree or branch.
- The README lane-fold section states: "A `fold_failed` retention clears on resume of the failed lane, while a `retain`, `dirty`, or `abandoned` retention not tied to a terminal lane fold is untouched." Its resume passage currently says a `resume` "deletes terminal entries and each such lane's `state.retainedWorktrees[key]` entry", and the wiki page `concepts/macro-loop-lane-isolation.md` carries the same mechanism sentence, so both still describe terminal entries only. `test/docs.test.ts` pins both README strings ("deletes terminal entries and each such lane's `state.retainedWorktrees[key]` entry" and "A `fold_failed` retention clears on resume").

## Approach

1. On resume, keep the existing terminal lane-fold clear keyed on terminal `state.laneFolds` entries — delete `state.retainedWorktrees[key]` for every terminal lane-fold key regardless of its retention reason — and delete a remaining `state.retainedWorktrees[key]` entry whose reason is `fold_failed` when it has no terminal lane fold, covering settle-time fold failures in `worktree` blocks. Leave `retain`, `dirty`, and `abandoned` retentions not tied to a terminal lane fold untouched, and drop `state.retainedWorktrees` when it becomes empty — matching the existing terminal lane-fold resume path and the README rule "A `fold_failed` retention clears on resume of the failed lane, while a `retain`, `dirty`, or `abandoned` retention not tied to a terminal lane fold is untouched."
2. Clear the stale fold-failure reason from status at that same resume clear, so `macro status` stops printing the `worktree <path> <branch> fold_failed` line once the run resumes.
3. Refresh the README and wiki resume passages in place so they name settle-time `fold_failed` retentions alongside terminal entries, and update the pinned assertions in `test/docs.test.ts` in the same edit.
4. Add a test in `test/lane.test.ts` that creates a settle-time fold failure in a worktree block, resumes, makes the later fold succeed, and asserts worktree removal and cleared status.

## Acceptance

- A test reproduces a settle-time fold failure inside a worktree block, resumes the run, lets the fold succeed, and asserts the retained-worktree entry is cleared, the worktree and branch are removed, and status no longer reports `fold_failed`.
- A test confirms a `retain` retention tied to a terminal lane fold still clears on resume, while a `retain` retention not tied to a terminal lane fold survives resume.
- A test confirms a terminal lane-fold retention still follows its documented per-lane lifecycle.
- The package tests and type check pass.
