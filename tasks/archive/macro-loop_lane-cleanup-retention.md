---
description: "Clean up completed lanes whose skipped folding steps come from early-exit repeats, while retaining dirty, abandoned, or failed lanes as evidence."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-15T03:07:42Z
updated: 2026-12-15T23:45:57Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Clean up completed lanes whose skipped folds came from early-exit repeats

## Goal

A completed lane whose skipped folding steps are later superseded by a successful clean fold is removed with its worktree and branch. Lanes that carry unintegrated commits, a dirty tree, an abandoned instance, or an actual failed fold still retain their worktree as evidence.

## Context

`finalizeLanes` computes `skippedFold` as any folding `commit` or `finish` step with status `skipped` or `abandoned`, and skips lane removal whenever that matches. In one observed run, every task's `repeat max_rounds=4 ... until review_clean` exited after round 1 and marked the later `commit` steps `skipped`, so all 13 completed lane worktrees remained even though every lane folded cleanly and had a clean tree. [The lane-isolation task](macro-loop_lane-isolation.md) established retention for a skipped folding step so the operator can inspect work the fold did not take; this task preserves that intent for genuine unintegrated or abandoned work while allowing cleanup once the lane branch is fully integrated and the tree is clean.

## Approach

1. Replace the blanket `skippedFold` retention check in `finalizeLanes` with an evidence-based check. Retain a lane when it has an abandoned instance, a failed fold, a dirty worktree, or — for a lane with a folding step that settled `skipped` or `abandoned` only — a lane branch with commits not yet integrated into the fold target, where a commit counts as integrated when `git cherry <target> <branch>` does not list it with a `+`. Evaluate the unintegrated-commit check before the completion fold, leaving a lane with no skipped or abandoned folding step to fold at completion as it does today. A lane whose skipped folding steps were later superseded by a clean fold and whose tree is clean proceeds to removal and logs `lane_removed`.
2. Preserve the existing retention and cleanup events and reasons (`lane_dirty`, `lane_fold_failed`, `lane_cleanup_pending`, `lane_removed`) so operators can still tell why a worktree survived.
3. Add tests in `test/lane.test.ts` for: an early-exit repeat whose later `commit` steps are skipped and whose final fold succeeds removes the lane worktree and branch; a skipped folding step that leaves unintegrated commits still retains the worktree; abandoned, dirty, and failed-fold lanes still retain their worktrees.
4. Rewrite the retention wording in `README.md` and `wiki/concepts/macro-loop-lane-isolation.md` in place so the documented rule matches the evidence-based cleanup condition.

**Out of scope:** stale `foldStatus` recovery after a failed fold, owned by [the failure-lifecycle task](macro-loop_fold-failure-lifecycle.md); LLM conflict resolution, owned by [the conflict-resolution task](macro-loop_fold-conflict-resolution.md).

## Acceptance

- A lane whose repeat exits early, marking later folding steps skipped, and whose final fold is clean and whose tree is clean is removed with `lane_removed` and its branch deleted.
- A lane with a skipped folding step that leaves commits not present in the target keeps its worktree and branch as evidence.
- Lanes with an abandoned instance, a dirty tree, or a failed fold still keep their worktrees.
- Tests in `test/lane.test.ts` cover these cases and pass, and the existing dirty, abandoned, and skipped-fold retention tests still pass.
