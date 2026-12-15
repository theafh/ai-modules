---
description: "Bound and surface completion-fold failures, clear stale failed fold status after recovery, and expose failed lanes in status."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-15T03:07:42Z
updated: 2026-12-15T03:07:42Z
status: open
reported-by: Andreas Hoffmann
---

# Make lane fold failures bounded, recoverable, and visible

## Goal

A failed lane fold has a bounded, observable lifecycle. Settle-time fold failures apply the folding step's `on_error` policy as today, completion-fold failures stop retrying forever and transition to a bounded terminal or escalated state, recovered folds clear stale `foldStatus` so lane cleanup can proceed, and status or registry output exposes failed or stuck lanes without requiring log inspection.

## Context

`src/tick.ts` `finalizeLanes` logs `lane_fold_failed` and `continue`s on every tick when a completion fold fails; there is no retry cap, backoff, escalation, stop, or status field. One observed run emitted 515 identical `lane_fold_failed` events over more than two hours.

`foldSettled` sets `record.foldStatus = "failed"`, and `applyFailure` applies the folding step's `on_error` policy. After a later resume successfully integrated the lane commits, a recovered folding step still carried `foldStatus: "failed"`, and `finalizeLanes` skipped cleanup for that lane because the failed-fold check matched. [The lane-isolation task](archive/macro-loop_lane-isolation.md) defines fold failure policy; this task extends it with bounded completion-fold handling and stale-state recovery.

## Approach

1. Add bounded handling for completion-fold failures in `finalizeLanes`: track consecutive failures per lane in state, retry a small bounded number of times with backoff, and after the cap stop retrying and log one terminal event (for example `lane_fold_escalated` or a terminal `lane_fold_failed` marker). Park or stop the run according to a documented default, and avoid appending an identical `lane_fold_failed` every tick. Keep a real conflict's lane worktree as evidence.
2. Make the fold failure state observable in the `macro_status` and registry snapshot: include failed or stuck lanes with lane key, folding step if any, error summary, and retry count so an operator sees a lane waiting on a fold without tailing `log.jsonl`.
3. On resume or successful recovery, reconcile stale `foldStatus`: when a folding record is re-evaluated and the lane branch is already fully integrated (or `foldLane` returns clean or folded), clear `foldStatus: "failed"` and any failure counter so `finalizeLanes` can remove a clean worktree and branch. Do not clear a failed status while the lane still has unintegrated commits or a dirty worktree.
4. Add tests in `test/lane.test.ts` for: repeated completion-fold failure stops logging after the cap and records the terminal state; the status snapshot reports the failed lane; a resumed run whose lane commits are now integrated clears the stale failure and removes the lane worktree and branch.
5. Rewrite the lane fold failure passages in `README.md` and `wiki/concepts/macro-loop-lane-isolation.md` in place to state the bounded completion-fold lifecycle and stale-status recovery, keeping one canonical statement in each.

**Out of scope:** LLM conflict resolution, owned by [the conflict-resolution task](macro-loop_fold-conflict-resolution.md); the skipped-fold retention policy, owned by [the cleanup-retention task](macro-loop_lane-cleanup-retention.md).

## Acceptance

- Completion-fold failure no longer emits `lane_fold_failed` on every tick indefinitely; after the cap the lane failure reaches a terminal or escalated state with one terminal log event and the run state records it.
- `macro_status` and registry output include the failed lane's identity, error summary, and retry count.
- A resumed run whose lane branch is already integrated clears the stale `foldStatus: "failed"` and removes the clean lane worktree and branch on a later tick.
- Tests in `test/lane.test.ts` cover all three behaviors and pass, and existing fold failure policy tests still pass.
