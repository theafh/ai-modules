---
description: "Add a top-level worktree scope to macro-loop so a macro can create a dedicated worktree and branch and run following steps there, reusing the lane worktree and fold model."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-19T10:49:34Z
updated: 2026-12-19T22:01:54Z
status: open
reported-by: Andreas Hoffmann
---

# Run top-level macro steps in a dedicated worktree and branch

## Goal

A macro can create a dedicated git worktree and branch at top level and run a block of steps there, expressed directly in the spec instead of only through the runtime's internal per-`foreach`/`do` lane worktrees. The block uses one compact grammar form, derives a predictable worktree path and branch name, and reuses the existing lane worktree creation, fold, conflict resolver, push, and retention machinery rather than adding a second worktree mechanism.

## Context

Today a worktree exists only for a lane. `src/lanes.ts`'s `laneKeysOf` derives lane keys solely from `instance.foreachs` once a `foreach` frame appears, `src/do-loop.ts`'s `repoOf` returns the lane worktree path only for `ownLaneKey(instance) !== null`, and `src/tick.ts`'s `schedule` calls `ensureLaneChain` only for a non-null `ownLaneKey`. Every top-level `step`, top-level `repeat` body, and top-level `do` body therefore runs in `state.run.repo` with no worktree, branch, or fold. A macro cannot express "create a worktree and branch and run the following steps there" without wrapping the steps in a synthetic `foreach`, which ties the worktree to a work item and gives it a `macro-lane/<runId>/<key>` branch that is folded and removed like any other lane.

The existing lane model already owns the pieces a top-level worktree needs: `ensureLaneWorktree` creates a worktree and branch idempotently and branches a nested lane from its parent lane branch; `foldLane` cherry-picks a lane branch into a target with the conflict-resolver path; `removeLaneWorktree` removes a worktree and deletes its local and remote branch; `src/tick.ts`'s `foldSettled` and `finalizeLanes` run settle-time folds, completion folds, bounded fold-failure retries, push retries, and the retention policy (a dirty tree, an abandoned instance, a failed fold, or a skipped folding step with unintegrated commits keeps the worktree). The archived foundation is [lane isolation](archive/macro-loop_lane-isolation.md). The grammar lives in `src/language/ast.ts` (`MacroNode`, `ForeachNode`, `DoNode`), `src/language/parser.ts` (`parseForeachOptions`, `parseStep`, `parseSource`), `src/language/render.ts` (`renderNode`), and `src/expander.ts` (`collectDrafts`, `expandDoIteration`); `src/state.ts` defines `StepInstance`, `ForeachFrame`, `StepRecord`, and `RunState`; `src/prompt.ts`'s `renderPrompt` prints `Lane branch:`; `src/help.ts`'s `renderHelp` renders the language reference; and `README.md` documents lanes under `## Run directory` and `### Parallel blocks`. Tests live in `test/lane.test.ts`, `test/parser.test.ts`, `test/help-reference.test.ts`, and `test/params.test.ts`.

**Coordination:** `src/language/ast.ts`, `src/language/parser.ts`, `src/language/render.ts`, `src/help.ts`, and `README.md` under `harness-plugins/opencode_v2/macro-loop/` are co-edited with [macro-loop_command-step.md](macro-loop_command-step.md) and [macro-loop_prompt-step.md](macro-loop_prompt-step.md); the shared regions must be coordinated when the edits land.

## Approach

1. **Grammar.** Add a top-level block node `worktree <name>` closed by `end`, with optional `retain` on the header:

   ```text
   worktree feature-a retain
     step implement $task
     step commit
   end
   ```

   `<name>` matches `^[a-z0-9][a-z0-9-]*$`; reject a malformed name, a duplicate worktree name in one spec, a `worktree` nested inside any block (`foreach`, `do`, `repeat`, or another `worktree`), and an unknown header option as line-numbered parse errors. Extend `MacroNode`, the parser, and `renderNode` so `parse(render(ast))` stays equal and `renderHelp`'s language reference includes the new construct. Keep the header minimal: no `base` or `branch` option, and no per-step `workdir` option.

2. **Naming and identity.** Give the block a node id like any other AST node and make it a frame in the instance's enclosing-frame list so lane keys and `foreachs` consumers keep working. Use the worktree name for the user-visible names: worktree path `<runDir>/worktrees/<sanitized name>` and branch `macro-worktree/<runId>/<sanitized name>`, using the existing `sanitizeLaneKey` rule. Extend `src/lanes.ts` with path and branch helpers for a top-level worktree ref and a way to distinguish a worktree key from an ordinary lane key, so `laneWorktreePath`/`laneBranch` keep their current behavior for `foreach` lanes. Branch base is the run repository's `HEAD`, matching a top-level lane; creation is idempotent on retry or resume via the existing worktree-exists and branch-exists checks in `ensureLaneWorktree`.

3. **Scope and composition.** Instances under a `worktree` block run in that worktree and carry its key as their outermost lane key. A `foreach` or `do` inside the block opens a nested lane whose parent is the worktree key, so it branches from and folds into the worktree branch by the existing longest-prefix rule; `repoOf`, `ensureLaneChain`, `foldTargetForKey`, `laneKeysOfRun`, `foldSettled`, and `finalizeLanes` handle the worktree frame as a lane boundary with the worktree path and branch helpers. A `repeat` inside the block runs in the same worktree. Selectors of a top-level `do` inside the worktree block resolve against the worktree path, matching a `do` inside a lane.

4. **Failure semantics.** In a git run repository with lanes active, worktree creation failure fails the block's first handled instance through the existing `lane_failed` path, so its step's `on_error` policy applies instead of dispatching into the run repository. In a non-git repository or a run with `lanesDisabled`, refuse creation with a clear failure on that first instance's step rather than silently running in `state.run.repo`. Fold failures use the existing lane fold lifecycle unchanged: conflict resolver dispatch, bounded `lane_fold_failed` backoff, terminal escalation, and the folding step's `on_error` policy.

5. **Fold, push, cleanup, and retention.** When every instance in the worktree block is terminal, fold its branch into the run repository's checked-out branch with the existing completion-fold path, and on a fold that carries commits push that run branch with the existing retry. After a clean fold with a clean tree, remove the worktree and delete its local and remote branch by default, logging worktree-specific events beside the lane events. Retain the worktree and branch, logging one retention event, when the tree is dirty, an instance was abandoned, a fold failed, a skipped folding step left unintegrated commits, or the block header carries `retain`. A retained worktree survives until the operator removes it; it is listed in `macro status` through the existing lane/fold state surface.

6. **Brief and docs.** `renderPrompt` names the worktree path as `Repository:` and the worktree branch on the branch line, so the child knows which branch it is on; the commit and push rules keep the lane behavior for a worktree-scoped instance. Rewrite the affected passages of `README.md` (`## Run directory` and the lane/parallel sections) and the `src/help.ts` reference to describe the worktree block, its naming, fold, cleanup, and retention, superseding the claim that only `foreach`/`do` items get worktrees.

**Out of scope:** arbitrary shell or command execution in a step, owned by `macro-loop_command-step.md` if added; a per-step workdir override; nested `worktree` blocks; changing the branch or path naming of existing `foreach`/`do` lanes; and changing the lane worktree mechanism's conflict, fold, or push semantics beyond reusing it for a top-level worktree.

## Acceptance

- `src/language/parser.ts` parses `worktree <name>` with optional `retain` and nested body nodes, `render.ts` round-trips it so `parse(render(ast))` equals the parsed AST, and parser tests reject a bad name, duplicate worktree names, a nested `worktree`, and an unknown header option as line-numbered errors.
- A test in `test/lane.test.ts` runs a top-level worktree block in a git-initialized temporary repository and asserts the block's children are dispatched in `<runDir>/worktrees/<sanitized name>` on branch `macro-worktree/<runId>/<sanitized name>`, that the brief names that repository and branch, and that top-level steps outside the block still run in `state.run.repo`.
- A test asserts a `foreach` and a `do` inside a worktree block open nested lanes branching from and folding into the worktree branch before the worktree block folds into the run repository, and that a `repeat` inside the block runs in the same worktree.
- A test asserts the worktree branch's commits fold into the run repository's checked-out branch at block completion, the folded run branch is pushed when an `origin` remote exists, and a clean completed worktree with no `retain` is removed with its local and remote branch deleted.
- A test asserts a `worktree <name> retain` block keeps its worktree and branch after completion, and a dirty tree, abandoned instance, failed fold, or skipped folding step with unintegrated commits retains the worktree and logs the retention reason.
- A test asserts worktree creation failure in a git repository fails the block's first instance with `lane_failed` and applies that step's `on_error` policy, while a non-git repository or `lanesDisabled` run refuses creation with a failed first instance instead of dispatching in the run repository.
- A test asserts a fold conflict in a worktree completion dispatches the existing resolver and that a failed fold follows the bounded retry and terminal escalation path.
- `README.md` and the `renderHelp` language reference describe the `worktree` block and no longer state that only `foreach`/`do` items run in worktrees; a test asserts the rendered help includes the construct.
