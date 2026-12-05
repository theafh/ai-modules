---
description: "Make git_refresh worktree-aware: prune dead records, explain branches pinned by worktrees, remove only provably safe worktrees behind exact confirmation, and ask on anything indeterminate."
scope: plugins/ai_dev/skills/git_refresh
created: 2026-12-05T10:05:08Z
updated: 2026-12-05T10:05:08Z
status: open
reported-by: Andreas Hoffmann
---

# Make git_refresh worktree-aware

## Goal

Teach `git_refresh` to account for linked git worktrees without ever guessing. After a default run, the repository has its dead worktree administrative records pruned, every surviving worktree is reported with its branch and state, and every cleanly-merged branch the run could not delete is reported with the worktree that pins it and the reason. A gated `--prune-worktrees` action removes only worktrees whose removal is provably safe, after an exact confirmation, and never uses `--force`. Any worktree whose state the helper cannot determine reliably is printed as a `Needs decision:` item and left untouched, so the skill asks the user instead of acting.

The user-visible outcome: a refresh run never leaves the user believing cleanup is complete when worktrees silently pin merged branches, and no worktree holding work, owned by a live session, or unreadable is ever removed on the skill's own judgment.

## Context

The skill's default run promises to delete local branches already merged into the default branch ([SKILL.md](../plugins/ai_dev/skills/git_refresh/SKILL.md), `<clean_delete_only>`). That promise silently fails whenever the merged branch is checked out in a linked worktree: `git branch -d` refuses it, and the helper prints only `Merged branch retained after git branch -d refused it`, with no cause and no follow-up offer. A real repository on this machine carried ten lane worktrees, every one on a branch already merged into the default branch, each with no upstream, so the upstream-gone offer in `<upstream_gone_pruning>` could not reach them either. They were invisible to every cleanup path the skill has.

Two worktree states make a naive "branch is merged, so remove it" rule wrong. A worktree locked by a live session can sit on a merged branch with a dirty tree, so a merged-branch test would delete a running session's uncommitted work. A clean, merged, unlocked worktree can still be deliberately retained evidence: the macro-loop runtime keeps a dirty, abandoned, or skipped-fold lane's worktree on purpose, and [the lane-cleanup task](macro-loop_lane-cleanup-failure.md) owns that retention policy and its observability. This task leaves that policy alone and only makes `git_refresh` conservative around it.

Verified git behaviour this task relies on: `git worktree list --porcelain` marks a missing-directory worktree `prunable` and a locked one `locked <reason>`; `git worktree prune` removes only the administrative record for a missing directory and skips locked records; `git worktree remove` refuses a locked worktree (`fatal: cannot remove a locked working tree`) and refuses a dirty one (`fatal: ... contains modified or untracked files`) unless `--force` is passed.

## Approach

Implement the change in the bundled helper `scripts/refresh_repo.sh` and the skill body beside it, keeping the existing shape of a safe default run plus gated extensions.

1. **Classify every linked worktree once.** Add one function that reads `git worktree list --porcelain` and, for each record, resolves path, branch or `detached`, `locked` with its reason, `prunable` with its reason, whether the path equals the current worktree, and for an existing directory whether `git -C <path> status --porcelain` reports a dirty tree. Treat the main worktree, a `bare` record, and the current worktree as never removable. Treat a record with no parsable path, a branch ref that `git show-ref` cannot resolve, an existing directory whose `status` exits non-zero, or a `prunable` record whose directory still exists as **indeterminate** rather than assuming any state.

2. **Report the inventory in the default run.** Print one line per surviving worktree with its path, branch (or `detached`), and state (`clean`, `dirty`, `locked: <reason>`, `prunable`, `indeterminate: <reason>`), so the user sees what exists before any cleanup. In `delete_cleanly_merged_branches`, when `git branch -d` refuses a merged branch, look the branch up in the inventory and print the pinning worktree path and state instead of the bare refusal message.

3. **Prune only provably dead records.** In the default run, run `git worktree prune` and report each record it removed. Skip the prune entirely and print a `Needs decision:` item for the affected path when any `prunable` record lives outside the repository root, because that path can be an external volume that is merely unmounted.

4. **Gate live-worktree removal behind an exact confirmation.** Add `--prune-worktrees [path ...]` that lists candidates and removes nothing, and `--prune-worktrees [path ...] --confirm-prune-worktrees <path>` that removes candidates only when the confirmation argument matches the run's candidate set exactly, mirroring the existing `--force-delete` confirmation shape. A bulk candidate is a worktree that is unlocked, clean, inside the repository root, not the current worktree, and whose branch is an ancestor of the default branch. A path named explicitly on the command line may be detached or outside the root, and still must be unlocked and clean. Re-check every candidate's state immediately before `git worktree remove` and skip any that changed since listing. Remove a candidate with `git worktree remove` and never `--force`, then delete its branch with `git branch -d` in the same run.

5. **Never remove a determinable-unsafe worktree.** Report and skip, with the reason: locked, dirty, on a branch not merged into the default branch, the current worktree, the main worktree, a `bare` record, and any worktree the default run's own policy protects.

6. **Ask on anything indeterminate.** Print each indeterminate worktree as `Needs decision: <path> (<reason>)` and leave it untouched in both the default and gated runs. The skill asks the user how to proceed with those paths and takes no action without an answer. The helper exits 0 after reporting these items, because the run completed its safe work and the open question belongs to the user.

7. **Document and test the behaviour.** Update the skill body's `<default_run>`, `<safe_default_policy>`, `<gated_extensions>`, `<output_contract>`, and `description:` (adding worktree trigger phrases such as "clean up stale worktrees" and "prune worktrees" while keeping the explicit-request guard), and add the matching manual recovery steps to [manual_fallback.md](../plugins/ai_dev/skills/git_refresh/references/manual_fallback.md). Extend the harness described in [tests/git_refresh/README.md](../tests/git_refresh/README.md): add `scenario` entries in `tests/git_refresh/script_tests/run.sh` using the existing `fresh_repo` helper, and add eval cases under `tests/git_refresh/evals/`.

**Out of scope:** creating, moving, or locking worktrees; sweeping or changing the retention of macro-loop lane worktrees, which the linked task owns; force-removing a dirty or locked worktree; a separate `git_worktree` skill; cleanup across repositories other than the one the skill runs in.

## Acceptance

- A default run on a staged repository with a worktree whose directory was deleted prints the pruned record and leaves no stale administrative entry, and a branch previously pinned by that record is deleted by `git branch -d` in the same run.
- A default run on a staged repository with a merged branch checked out in a clean linked worktree deletes no branch, prints the worktree path and its state, and prints a gated worktree-cleanup offer; the worktree and branch still exist.
- `--prune-worktrees` with no confirmation prints the candidate list and removes nothing; the candidate worktree and its branch still exist.
- `--prune-worktrees --confirm-prune-worktrees <path>` on a clean, merged, unlocked, non-current worktree removes the worktree with `git worktree remove` (no `--force`) and deletes its branch; the script call log contains no `--force` argument for the removal.
- A worktree with a dirty tree is reported and survives both the default run and a confirmed `--prune-worktrees` run.
- A locked worktree is reported with its lock reason and survives both runs; a worktree on an unmerged branch survives both runs; the current worktree and the main worktree are never listed as candidates.
- A detached worktree, a worktree whose directory is unreadable, and a worktree whose branch ref is missing each print a `Needs decision:` line naming the path and reason and survive both runs.
- A `prunable` worktree outside the repository root prints a `Needs decision:` line and the run skips `git worktree prune`.
- `tests/git_refresh/script_tests/run.sh` passes with new `scenario` entries covering each of the behaviours above, and the existing scenarios still pass.
- `tests/git_refresh/evals/evals.json` carries an eval whose response reports the pinned merged branch and its worktree, offers the gated cleanup only when a candidate exists, and asks the user about a `Needs decision:` worktree instead of claiming it handled it.
- The skill body and `references/manual_fallback.md` describe the worktree inventory, the gated action, the never-remove set, and the `Needs decision:` ask, with one canonical statement of each rule.
- `plugins/ai_dev/skills/git_refresh/SKILL.md` carries `version: 1.1.0`, and the `ai_dev` plugin version is raised by a minor increment in both plugin manifests and both marketplace registrations, per the standing repo versioning rules.
