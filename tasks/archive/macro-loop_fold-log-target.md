---
description: "Add the fold target to fold log events so an inner-lane fold into its enclosing lane is distinguishable from a fold into the run repository."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-23T22:27:18Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
---

# Name the fold target in fold log events

## Goal

Every `fold` log event names its target (the run repository or the enclosing lane), so a reader can tell whether `main` was updated or a lane was folded into an outer lane.

## Context

- The `fold` log events in `src/tick.ts` (regular fold, resolver-success fold, and completion fold) carry step, lane, and commits but no target field.
- In `run-20261220231127-d29af4`, an inner lane's fold into its enclosing lane read like a fold into the run repository, and the control session could not tell whether `main` had been updated.
- The lane nesting rule already determines the target: a top-level lane folds into the run repository and a nested lane folds into its enclosing lane worktree.

## Approach

1. Add a `target` field to every `fold` log event carrying the fold-target path that `foldTargetForKey` already computes — `state.run.repo` for a top-level lane and `laneWorktreePath(runDir, parent)` for a nested lane — matching the existing `fold_resolver_dispatched.target` vocabulary (`conflict.target`); the resolver-success emitters already hold this path in `resolver.target`.
2. Keep existing event fields unchanged for compatibility.
3. Add tests in `test/lane.test.ts` for a top-level fold and a nested-lane fold asserting the target value.

## Acceptance

- A test folding a top-level lane asserts the `fold` log event's `target` equals `state.run.repo`.
- A test folding a nested lane asserts the `fold` log event's `target` equals the enclosing lane's worktree path (`laneWorktreePath(runDir, parent)`).
- The resolver-success and completion-fold events carry the same target field in their tests.
- The package tests and type check pass.
