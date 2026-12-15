---
description: "Fix foldLane to cherry-pick lane commits oldest-first from graph order instead of reversing git cherry output, and cover multi-commit folds with a regression test."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-15T03:07:42Z
updated: 2026-12-15T19:53:54Z
status: finished
implemented-by: Andreas Hoffmann
design-extended: false
reported-by: Andreas Hoffmann
---

# Cherry-pick lane commits oldest-first independent of git cherry order

## Goal

A lane fold with two or more commits cherry-picks them parent-before-child so multi-commit lanes apply cleanly against their target. The ordering comes from the commit graph, not from an assumed `git cherry` output order.

## Context

`src/lanes.ts` `foldLane` selects commits from `git cherry HEAD <branch>` and calls `.reverse()` under the comment ``// `git cherry` lists newest first; cherry-pick wants oldest first.`` On the installed Git (`git version 2.54.0 (Apple Git-157)`), `git cherry` lists commits oldest-first, so `.reverse()` produces newest-first and causes artificial conflicts whenever a lane has multiple commits. The intended contract in [lane isolation](macro-loop_lane-isolation.md) and `../../wiki/concepts/macro-loop-lane-isolation.md` is oldest-first; existing `test/lane.test.ts` folds only one commit per invocation, so the multi-commit path is untested.

## Approach

1. In `foldLane`, use `git cherry HEAD <branch>` only to select the commits marked `+`. Order those selected commit ids by ancestry from the lane branch (for example, filter the order of `git rev-list --reverse --topo-order <branch>` to the selected set) and pass that oldest-first list to one `git cherry-pick` invocation. Do not rely on `git cherry` output order or on `.reverse()`.
2. Add a regression test in `test/lane.test.ts` that accumulates two dependent commits in one lane before a single folding step (for example, an implement child creates a file in one commit and edits that same file in a second commit, then the lane's `finish` or `commit` step folds once). Assert both commits land on the target in oldest-first order, the final file carries the second commit's content, and the fold logs an `event: "fold"` record carrying `commits: 2` with the step record's `foldStatus` set to `folded` rather than failing.
3. Keep existing single-commit and empty-selection fold behavior unchanged, including abort-and-restore behavior for a genuine conflict.
4. Update `README.md` or `wiki/concepts/macro-loop-lane-isolation.md` only if their existing oldest-first wording needs clarification; keep one canonical statement.

**Out of scope:** LLM conflict resolution for genuine merge conflicts, owned by [the conflict-resolution task](../macro-loop_fold-conflict-resolution.md).

## Acceptance

- `foldLane` passes the selected commits to `git cherry-pick` in parent-before-child order even when `git cherry` emits them oldest-first, and no `.reverse()` assumes a newest-first output.
- A `test/lane.test.ts` test stages two dependent commits in one lane before a single fold and asserts both commits apply cleanly in order with the expected final content, with an `event: "fold"` log record carrying `commits: 2` and the step record's `foldStatus` set to `folded`; the test fails against the current reversed implementation and passes after the fix.
- Existing lane fold tests still pass, including the single-commit fold, the empty-selection clean fold, and the genuine-conflict abort behavior.
