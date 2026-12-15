---
description: "Add an LLM-assisted resolution path for genuine lane fold conflicts so a fold can be repaired before the folding step settles failed."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-15T03:07:42Z
updated: 2026-12-15T20:41:29Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Resolve genuine lane fold conflicts with an LLM child before failing the fold

## Goal

A genuine lane fold conflict can be resolved by an LLM child in the fold target's worktree before the folding step settles failed. A successful resolution continues the cherry-pick, completes the fold and its settlement, and preserves the lane's commits and verification; an unresolvable conflict aborts cleanly to the pre-fold state, keeps the lane worktree as evidence, and applies the folding step's existing `on_error` policy.

## Context

`foldLane` in `src/lanes.ts` aborts the cherry-pick on conflict and returns `failed`; `foldSettled` marks the folding record failed and `applyFailure` applies the step's `on_error` policy. There is no policy that dispatches an agent to resolve a real conflict, and `retry(n)` is treated as stop because re-running the committing child would only commit and fold again. `macro-loop` is a harness plugin, and the macro language cannot catch a fold failure itself, so automatic resolution is a runtime capability. [The lane-isolation task](macro-loop_lane-isolation.md) defines the existing fold and fold-failure contract this extends.

## Approach

1. Add a runtime fold-conflict resolution path in `src/tick.ts` and `src/lanes.ts`. Automatic resolution applies to every genuine `foldSettled` fold conflict before the folding step's existing `on_error` policy runs, with no new `on_error` policy token. On a genuine `foldLane` conflict failure, preserve or reconstruct the conflict context in the target worktree (for example, capture the selected commits and conflicting paths, or re-run the pick in the target without leaving a partial state after resolution fails), then dispatch one dedicated child session with the conflict files, commit range, target branch, and instructions to resolve the conflict, continue the cherry-pick, run the relevant verification, and report what changed.
2. On resolver success, complete the fold and settlement so the run continues without counting the resolved conflict as a failed step; on resolver failure, error, or unresolved conflict, abort the cherry-pick to the pre-fold state, retain the lane worktree, and apply the folding step's existing `on_error` policy. The resolver is not a blocking call inside the synchronous `foldSettled`: the folding step records a pending resolver in the run state and the tick polls for its return each tick, adopting the return on the tick it arrives and holding the fold and its settlement pending until then. The resolver runs under the folding step's `bound` (its `boundMs`, defaulting to `DEFAULT_BOUND_MS` when the node omits one), resumes and stops through the same dispatched-child paths as any step child, and a stopped or bound-overrun resolver is abandoned and the folding step applies its `on_error` policy.
3. Guardrails: do not dispatch a resolver for non-conflict fold errors such as a dirty target or missing branch; never overwrite an operator's uncommitted target changes; run the resolver in the fold target worktree with the same session limits and without nesting another macro; record resolver dispatch and outcome in the run log and status, and account for its tokens like any other child.
4. Add tests using the fake child and a real temporary git repository: a conflict scenario where the resolver resolves and the fold completes with resolved content; a resolver failure that restores the clean pre-fold target, retains the lane, and applies `on_error`; and a non-conflict failure that dispatches no resolver.
5. Rewrite the fold-failure and conflict passages in `README.md` and `wiki/concepts/macro-loop-lane-isolation.md` in place to state the chosen resolution policy and fallback behavior, keeping one canonical statement in each.

**Out of scope:** the commit-ordering bug that causes artificial conflicts, owned by [the commit-order task](macro-loop_fold-commit-order.md); bounded completion-fold retry and stale-status recovery, owned by [the failure-lifecycle task](../macro-loop_fold-failure-lifecycle.md); conflict handling at the completion-fold `foldLane` call site in `finalizeLanes`, whose bounded failure handling and lane-worktree retention belong to [the failure-lifecycle task](../macro-loop_fold-failure-lifecycle.md) — this task's resolver hooks only the settle-time `foldSettled` `foldLane` call site.

## Acceptance

- A genuine fold conflict test with a stub or fake resolver child that resolves the conflict completes the fold, leaves the target clean with the resolved commit content, and settles the folding step without failure.
- A resolver that fails or leaves unresolved conflicts aborts the cherry-pick, restores the target to its clean pre-fold state, retains the lane worktree, and applies the folding step's `on_error` policy.
- Non-conflict fold failures such as a dirty target or missing branch dispatch no resolver.
- Run log and status record the resolver dispatch and outcome, and tests in `test/lane.test.ts` or a sibling test file cover all three behaviors and pass.
- With a fake resolver child whose return arrives on a later tick, the folding step stays pending rather than settling failed on the dispatch tick, adopts the return after a run pause and resume, counts the resolver's tokens in the run token total, and abandons a resolver that is stopped or past the folding step's `bound` and applies its `on_error` policy.
