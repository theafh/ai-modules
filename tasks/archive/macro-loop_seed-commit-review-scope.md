---
description: "Keep the run seed commit's operator files out of the lane review subject so review children stay within task scope."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T08:35:20Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Keep operator files out of the lane review subject

## Goal

A lane's review child reviews the task's changes, not the operator's uncommitted tree captured by the run seed commit; review fixers do not edit operator files such as the macro spec, and lane worktrees are not left dirty by out-of-scope edits.

## Context

- `src/lanes.ts` `seedRepo` runs `git add -A` and commits every dirty path with `macro-loop: seed uncommitted work` onto the checked-out branch; every lane branch bases on that HEAD.
- `git_auto_review`'s branch target starts at the merge base of the remote default ref and `HEAD`, so the seed commit's operator files appear in the review subject.
- The review step arguments across `.opencode/macros/` take three shapes today: `four-lane-scope-ship.macro`, `five-lane-scope-ship.macro`, `macro-loop-full-ship.macro`, and `macro-backlog-driver.macro` pass the bare phrase `"ignore changes to task files"`; `six-lane-slice-ship.macro`, `tests-single-lane-ship.macro`, and `backlog-single-lane-ship.macro` pass that phrase followed by the unattended clause (`This run is unattended: never ask the operator a question; when blocked, return status failed with a concrete summary naming the blocker.`); and `git-rcq-dual-lane.macro` passes `exclude tasks/`. `git_auto_review` does not read `"ignore changes to task files"` as a contract exclusion — it reads a literal `exclude <pathspec>`. The edit replaces the phrase with the `exclude <pathspec>` form while preserving each macro's unattended clause and `git-rcq-dual-lane.macro`'s existing `exclude tasks/` exclusion.
- In `run-20261220152555-824f0d`, review children fixed findings in `.opencode/macros/six-lane-slice-ship.macro` from the seed commit; the commit steps then reported `nothing to commit` with the macro edit unstaged, leaving both lane worktrees dirty.
- Preferred direction: exclude the seed commit or its operator paths from the lane review subject with an explicit exclusion for `.opencode/macros`.

## Approach

1. Exclude the seed commit's operator paths from the lane review subject by passing an explicit `exclude <pathspec>` argument on the lane review step, which `git_auto_review` `<inputs>` already reads. The excluded operator path set is the single pathspec `.opencode/macros/`, covering the macro specs (the Acceptance example `.opencode/macros/example.macro` lives under it).
2. Keep the seed commit available for the lane branch base so task work still builds on the operator's uncommitted tree.
3. Update the review step arguments in the lane macros — every macro under `.opencode/macros/` whose `step review` runs inside a lane: `four-lane-scope-ship.macro`, `five-lane-scope-ship.macro`, `six-lane-slice-ship.macro`, `tests-single-lane-ship.macro`, `backlog-single-lane-ship.macro`, and `git-rcq-dual-lane.macro` — so task-file changes stay out of the review subject: each review step passes `exclude tasks/` as its exclusion argument alongside the operator-path exclusion, converting the `ignore changes to task files` phrasing to `exclude tasks/` while preserving any unattended clause and `git-rcq-dual-lane.macro`'s existing `exclude tasks/`. Rewrite the lane-worktree passage under `## Run directory` in `harness-plugins/opencode_v2/macro-loop/README.md` (the passage beginning "A parallel lane runs in its own git worktree under") in place to state the subject rule: the run seed commit bases every lane branch, and the lane review step excludes the seed commit's operator paths from the review subject.
4. Add a test in `test/lane.test.ts` with an uncommitted operator file at run start.

**Out of scope:**

- Non-lane runs' review subject: `macro-loop-full-ship.macro` and `macro-backlog-driver.macro` run their `step review` top-level in the run repository on the checked-out branch, where `git_auto_review`'s default-branch target includes the seed commit through the `local-commits lane`. This task changes only the lane review subject, so the default-branch `local-commits lane` exposure for non-lane runs stays as it is. The consequence is accepted here: an operator's uncommitted file captured by the run seed commit remains inside a non-lane run's review subject until a separate task scopes it.

## Acceptance

- A test in `test/lane.test.ts` stages an uncommitted operator file such as `.opencode/macros/example.macro` before run start, drives a lane review step, and asserts that the review step's dispatch brief carries `exclude .opencode/macros/` and `exclude tasks/`, and that a git command over the lane worktree with those exclusions shows the operator paths and task files outside the review subject while the lane's code changes are inside.
- A test reads every macro under `.opencode/macros/` whose `step review` runs inside a lane and asserts each review step's arguments carry `exclude .opencode/macros/` and `exclude tasks/`, and that the non-lane macros `macro-loop-full-ship.macro` and `macro-backlog-driver.macro` keep their existing review arguments.
- A test asserts the seed commit remains the lane branch base.
- A test seeds an uncommitted operator file `.opencode/macros/example.macro`, drives a lane round through its review and commit steps with a fake review child that edits that file whenever its dispatch brief does not exclude it, and asserts the operator file's bytes are unchanged and the lane worktree's `git status --porcelain` is clean with no `lane_dirty` event logged.
- The `## Run directory` lane-worktree passage in `harness-plugins/opencode_v2/macro-loop/README.md` states that the seed commit's operator paths are excluded from the lane review subject.
- The package tests and type check pass.
