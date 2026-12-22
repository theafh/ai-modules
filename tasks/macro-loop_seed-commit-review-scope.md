---
description: "Keep the run seed commit's operator files out of the lane review subject so review children stay within task scope."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Keep operator files out of the lane review subject

## Goal

A lane's review child reviews the task's changes, not the operator's uncommitted tree captured by the run seed commit; review fixers do not edit operator files such as the macro spec, and lane worktrees are not left dirty by out-of-scope edits.

## Context

- `src/lanes.ts` `seedRepo` runs `git add -A` and commits every dirty path with `macro-loop: seed uncommitted work` onto the checked-out branch; every lane branch bases on that HEAD.
- `git_auto_review`'s branch target starts at the merge base of the remote default ref and `HEAD`, so the seed commit's operator files appear in the review subject.
- The review step in the window macros passes only `"ignore changes to task files"`, which `git_auto_review` does not read as a contract exclusion (it reads a literal `exclude <pathspec>`).
- In `run-20261220152555-824f0d`, review children fixed findings in `.opencode/macros/six-lane-slice-ship.macro` from the seed commit; the commit steps then reported `nothing to commit` with the macro edit unstaged, leaving both lane worktrees dirty.
- Preferred direction: exclude the seed commit or its operator paths from the lane review subject (pass the lane base or an explicit exclusion for `.opencode/macros`).

## Approach

1. Make the seed commit identifiable and exclude it or its operator paths from the review subject: pass the lane base or an explicit `exclude <pathspec>` argument to the review step, or scope the review target to task changes.
2. Keep the seed commit available for the lane branch base so task work still builds on the operator's uncommitted tree.
3. Update the review step arguments in the affected macros and the README lane-isolation section to state the subject rule.
4. Add a test in `test/lane.test.ts` with an uncommitted operator file at run start.

## Acceptance

- A test stages an uncommitted operator file such as `.opencode/macros/example.macro` before run start, dispatches a lane review, and asserts the operator file is not in the review subject while task-file changes are.
- A test asserts the seed commit remains the lane branch base.
- The README lane-isolation section states that the seed commit's operator paths are excluded from the lane review subject.
- The package tests and type check pass.
