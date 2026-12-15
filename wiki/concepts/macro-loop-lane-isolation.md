---
title: Macro-loop lane isolation
created: 2026-12-03
updated: 2026-12-16
type: concept
tags: [opencode, plugin]
confidence: high
---

# Macro-loop lane isolation

The macro-loop runtime dispatches several children per tick when a `foreach` block declares a parallel width, and without isolation those children would share one working tree and one git index. The runtime therefore gives each **lane** its own git worktree and branch, folds its commits back into the tree it belongs to, and pushes the folded run branch; this page records how a lane is named, where it lives, and how its commits return.

## What a lane is

A lane is the set of instances belonging to one work item in one `foreach` body. Its key is hierarchical: for each enclosing frame outermost first, the declaring block's node id followed by that level's `w…` iteration frame or `t…` item frame, joined by `/`, giving `s3/t1` for a work item and `s3/t1/s7/w1` for a `do` iteration inside it. A `foreach` frame always opens a lane boundary; a `do` frame opens one only after a `foreach` sits above it, so a `foreach` inside a top-level `do` still branches from the run repository rather than from a nonexistent lane. An enclosing lane's key is a path-segment prefix of every nested lane's key, which is what makes "the enclosing lane" simply the longest prefix ([`lanes.ts`](../../harness-plugins/opencode_v2/macro-loop/src/lanes.ts), `laneKeysOf` and `enclosingLaneKey`).

A lane's instances are those whose derived key set contains the lane key, so a lane that opens with a nested `foreach` still has members, and completion reads that same subtree.

## Worktree and branch per lane

Each lane worktree lives at `<runDir>/lanes/<sanitized key>`, and its branch is `macro-lane/<runId>/<sanitized key>`; the sanitizer replaces every character outside `[A-Za-z0-9._-]` with `-`. A top-level lane branches from the run repository's `HEAD`; a nested lane branches from its enclosing lane's branch, so the enclosing item's own `commit` folds the whole item as one unit.

The worktree is created when the lane's first instance is handled, whatever its verb, so a lane opening with a `do` placeholder or a `checkpoint` still has a tree. Creation is a no-op when the worktree and branch already exist, so a retried or resumed first instance reuses them instead of failing on `git worktree add`.

A non-git repository has no tree to isolate: `startRun` probes `git rev-parse` once, records `state.run.isGit`, and a false answer clamps every block to width 1 with no worktree, branch, or fold. A state written before frames carried `kind`/`id` derives no lanes and is likewise clamped, so two lanes can never collide on one path.

## Seeding the run repository

A run started on a dirty tree would otherwise leave the operator's uncommitted work outside every lane, and the first fold would meet a target that is not clean. After the run root's `.macro-loop/.gitignore` is written, `startRun` stages tracked and untracked changes with `git add -A` and commits them onto the checked-out branch as a seed commit. A clean tree records no commit; a repository with no configured git identity skips the commit and logs `seed_skipped` rather than failing the run. Every lane therefore branches from a clean tree that already carries the operator's work, and a lane's commit carries none of it.

## Folding on settle

A lane folds when its `commit` or `finish` step settles ok; a lane whose body carries neither folds at lane completion. The fold cherry-picks, in one `git cherry-pick` invocation and in oldest-first order, the lane-branch commits the fold target does not already carry — the commits `git cherry` lists with a `+`. An empty selection runs no pick, performs no push, and settles as a clean fold, so a `finish` after a folded `commit` folds nothing.

The fold target is the run repository for a top-level lane and the enclosing lane's worktree for a nested one. Folds landing in the same tick apply deepest lane first and then in ascending first-instance index, so a nested lane reaches its enclosing tree before that lane folds into the run repository, while a lane whose own step settles never waits on a lower lane.

A genuine settle-time fold conflict — unmerged index paths in a clean fold target — dispatches one resolver child in the target worktree with the conflicting paths, the selected commit range, the target branch, and the lane branch; the folding step stays pending across ticks while the resolver works under the folding step's bound, and the resolver's tokens count like any other child's. The dispatch logs `fold_resolver_dispatched`, the outcome logs `fold_resolver_resolved` or `fold_resolver_failed`, and the run status lists each resolver with its status and outcome. A verified resolution completes the fold and settlement and the run continues. On resolver failure, an unresolved conflict, an operator stop, or a bound overrun the cherry-pick aborts to the clean pre-fold target, the lane worktree is retained as evidence, and the folding step's record becomes `failed` with its `foldStatus` so the step's existing `on_error` policy decides the run: `stop` halts, `escalate` parks the record, `skip` marks it skipped and abandons the lane's remainder except its `finish` step, and `retry(n)` is treated as `stop` because re-running the committing child would only commit and fold again. Non-conflict fold failures such as a dirty target or missing branch, and a conflict in a target that already carried uncommitted changes, dispatch no resolver and keep the operator's changes untouched.

## Push and cleanup

After a fold whose target is the run repository lands, the runtime pushes that checked-out branch to `origin`, recording the branch as `runBranch` on the folding record. A failed push logs `push_failed` and leaves the record settled; the next tick retries while `pushFailures` is below three, and `completeRun` runs the remaining attempts back to back before marking the run done, so a fold that is the run's last work still reaches the remote. A repository with no `origin` takes the same path and logs the failure each attempt.

A completed lane's worktree is removed and its local and remote branch deleted: `lane_removed` marks the successful removal, while a removal that fails logs `lane_remove_failed` with the lane, its worktree path, and the git error, and retries on the next tick. A failed local branch deletion logs `lane_branch_delete_failed` with the lane and branch, and a failed or absent remote-branch deletion logs `lane_remote_delete_failed` and is tolerated. A lane keeps its worktree as evidence when its tree is dirty (logging `lane_dirty`), an instance was abandoned, a fold failed, or a folding step settled `skipped` or `abandoned` and its lane branch still carries commits not integrated into the fold target — a commit counts as integrated when `git cherry <target> <laneBranch>` does not list it with a `+`. A lane whose skipped or abandoned folding steps were later superseded by a clean fold and whose tree is clean proceeds to removal and logs `lane_removed`.

A completion fold — the fold of a lane with no `commit`/`finish` step, or of commits left after its last folding step — has a bounded failure lifecycle recorded per lane in `state.laneFolds[key]` with the lane key, its folding step when it has one, a bounded error class (`conflict`, `dirty-target`, or `git-error`, never raw git stderr or commit text), and the consecutive failure count. Each failed attempt logs one `lane_fold_failed` and waits `nextBackoff(failures)` (30 seconds, doubling) before the next attempt; the third consecutive failure logs one terminal `lane_fold_escalated`, marks the lane's record `terminal`, and stops the run with `stopReason: "lane_fold_failed"` after abandoning other lanes' children, so no further `lane_fold_failed` is appended for that lane. A successful fold clears the lane's entry, and a `resume` deletes terminal entries so the next tick retries with a fresh three-attempt budget. `macro status` and the registry expose each failed or stuck lane with its lane key, folding step, bounded error class, and retry count. Before skipping a lane for a failed fold, a resumed or recovered tick probes the lane branch read-only with `git cherry HEAD <laneBranch>` in the fold target and, when the selection is empty and the worktree is clean, clears the stale `foldStatus: "failed"` where set and deletes the lane's `state.laneFolds` entry so the lane falls through to its normal fold and removal; a dirty tree or a non-empty selection keeps the state and retries. A run that completes with a surviving worktree appends one `lane_cleanup_pending` line per lane with its path and a `reason` of `removal_failed` or `retained`, so a failed cleanup stays visible instead of silently outliving the run.

## Related concepts

- [Macro-loop hot swap](macro-loop-hot-swap.md): how an edited spec reaches a running lane without rewriting the work already in it.
- [Macro-loop cross-repository run registry](macro-loop-run-registry.md): how a lane's worktree run is published and matched back to its main repository when another repository queries the store.
- [Macro-loop step bounds and retry budget](macro-loop-bounds-and-retry-budget.md): the step bound and `on_error` counter that decide how a failed fold settles.
- [Request concurrency queue](request-concurrency-queue.md): the sibling admission mechanism that bounds how many children run at once.
- [Task lifecycle and status rules](task-lifecycle-and-status-rules.md): what a `skip` leaves a work item's status as.
- [OpenCode plugin loading](opencode-plugin-loading.md): how the harness package carrying this runtime is deployed.

## Derived from

- `harness-plugins/opencode_v2/macro-loop/src/lanes.ts`: lane keys, worktree and branch derivation, folding, seeding, and removal.
- `harness-plugins/opencode_v2/macro-loop/src/tick.ts`: fold ordering, push retry, lane completion, and the fold-failure postures.
- `harness-plugins/opencode_v2/macro-loop/src/run.ts`: the `isGit` probe, the non-git clamp, and the seed commit at `startRun`.
- `harness-plugins/opencode_v2/macro-loop/src/prompt.ts`: the lane commit and push rules given to a child.
