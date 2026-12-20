---
description: "Make macro-loop completion folds solve merge conflicts with the existing AI fold resolver and isolate a terminal lane fold failure so other lanes keep running instead of the whole run stopping."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-20T23:06:28Z
updated: 2026-12-20T23:06:28Z
status: open
reported-by: Andreas Hoffmann
---

# Resolve lane completion-fold conflicts and isolate lane failures

## Goal

When a finished lane's completion fold into its target hits a genuine merge conflict, the runtime dispatches an AI fold-conflict resolver to resolve and verify it, as a settle-time fold already does. When a lane still cannot be folded after its resolver and retry budget are spent, only that lane is marked failed and retained; the other lanes keep running, settle, and fold normally instead of the whole run stopping and abandoning every dispatched child.

## Context

- A settle-time fold in `foldSettled` (`src/tick.ts`) calls `foldLane` with `keepConflict: true`; on a genuine conflict it calls `dispatchFoldResolver`, which spawns a fold-conflict resolver child with `foldResolverPrompt`, validates its mailbox return through `readResolverReturn`/`adoptResolverReturn`, verifies the resolution, and holds the folding step pending until the resolver settles. `foldResolver` state lives on the step record (`src/state.ts`) and its bound/pause handling already exists in `tick.ts`.
- The completion fold in `finalizeLanes` (`src/tick.ts`) does not use the resolver: it calls `foldLane` without `keepConflict`/resolver dispatch, retries three times with backoff, logs `lane_fold_failed` and `lane_fold_escalated`, then sets `state.run.status = "stopped"` and `state.run.stopReason = "lane_fold_failed"`, and calls `abandonDispatched`, which stops every lane's in-flight children.
- Observed on run `run-20261220152555-824f0d`: lane `s191/t1` conflicted with main only on `.opencode/macros/six-lane-slice-ship.macro` after another lane folded its own edit of that file into main. The run stopped after 3 retries with 10 of 25 tasks still open, abandoning the other lanes' work. Resuming cleared the terminal marker and retried the same fold with the same outcome.
- `finalizeLanes` also treats a terminal `laneFolds[key].terminal === true` entry by skipping the lane, but the run-level stop already aborted everything else. The operator had to resolve the conflict by hand and fold the lane with cherry-pick.

## Approach

1. **Completion-fold conflict resolution.** In `finalizeLanes`'s completion fold, call `foldLane` with `keepConflict: true` and, when it returns a conflict, dispatch the existing fold-conflict resolver through `dispatchFoldResolver` for the lane's folding step and record, against the lane's fold target, holding that lane's completion fold pending while the resolver runs. Reuse the settle-time resolver's prompt, return validation, commit verification, bound/pause clock, and retry accounting rather than adding a second resolver mechanism; on a resolved fold verify the lane commits are integrated and clear the lane's fold state as a clean fold does.
2. **Per-lane terminal failure instead of a run-wide stop.** When a lane's completion fold still fails after its resolver and three-attempt retry budget, mark only that lane terminal in `state.laneFolds[key]` with `terminal: true`, mark the lane's folding record `foldStatus: "failed"` with its `foldErrorClass` and summary, retain the lane worktree and branch, and log `lane_fold_failed`/`lane_fold_escalated` as today. Do not set `state.run.status = "stopped"`, do not set `stopReason = "lane_fold_failed"`, and do not call `abandonDispatched`; other lanes keep scheduling, settling, and folding. `finalizeLanes` continues to skip a terminal lane so it is not retried every tick.
3. **Run completion with failed lanes.** Let the run keep running until every lane is terminal (completed, failed, or skipped). When no work remains, complete the run with `failed` status naming the retained failed lane keys in the run summary, or `done` when no lane failed; a lane fold failure never stops a lane that has not finished its own tasks. `macro status` and the snapshot surface the failed/retained lane beside the existing `retainedWorktrees`/lane-fold view, and the registry entry reflects the final status.
4. **Docs, wiki, and tests.** Update `README.md`'s failure-policy and lane passages and the affected `wiki/concepts/macro-loop-*.md` pages (`macro-loop-lane-isolation.md`, `macro-loop-bounds-and-retry-budget.md`, `macro-loop-run-ownership.md`) plus `wiki/index.md` and `wiki/log.md` per the standing wiki rule. Add deterministic Bun tests in `test/state-machine.test.ts` and/or `test/lane.test.ts` covering: a completion-fold conflict dispatches a resolver child, a resolved return integrates the lane and removes its worktree; an unresolved/failed resolver marks only that lane terminal and retained; with two lanes, one failing its completion fold, the other lane continues to schedule, settle, and fold its commits and the run does not set `stopReason = "lane_fold_failed"` or abandon the other lane's dispatched child; and the final run status and summary name the failed lane.

**Out of scope:** changing the merge-conflict resolution policy for settle-time folds, adding a new resolver agent or prompt variant, automatically rebasing or force-pushing a lane branch, and changing how a macro spec avoids concurrent edits of itself.

## Acceptance

- A tick test in a temp repository with two lanes makes one lane's completion fold hit a genuine conflict, proves the runtime dispatches a fold-conflict resolver child with the existing resolver brief and mailbox contract, and proves a resolver return that resolves and verifies the conflict folds the lane into the target, clears `laneFolds[key]`, and removes the lane worktree as a clean completion fold does.
- A tick test proves a completion-fold conflict whose resolver fails or remains unresolved after its retry budget marks only that lane `terminal: true` in `state.laneFolds`, retains its worktree and branch, records `foldStatus: "failed"` with its `foldErrorClass` and summary, and leaves `state.run.status` `"running"` with no `lane_fold_failed` stop reason.
- A tick test with two lanes, one terminal fold failure and one lane still working, proves the other lane continues to schedule and settle its steps, its dispatched child is not abandoned, and its commits still fold into the target; when all work is terminal the run completes with `failed` status and a summary naming the failed lane key, while a run with no failed lane completes `done`.
- `macro status` and the snapshot expose the failed/retained lane beside the existing lane-fold/retained-worktree view, and the registry entry carries the run's final status.
- The package gate `make test-packages PKG=macro-loop` passes with the added tests alongside the existing suite, `make lint` passes, and the README and affected wiki pages record the resolver-backed completion fold and per-lane failure isolation.
