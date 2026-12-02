---
description: "Collapse the macro inventory to the loops that earn their keep: merge afk-backlog into stacked-task-loop, mark the single-task spec as a template, and split the README by kind."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T08:09:48Z
updated: 2026-12-02T23:40:11Z
status: finished
implemented-by: Andreas Hoffmann
design-extended: false
reported-by: Andreas Hoffmann
---

# Prune the macro inventory to loops that earn their keep

## Goal

The shipped macro set holds one backlog loop instead of two near-identical ones, the single-task spec reads as a template rather than a loop, and the README names each artifact's kind. The operator sees a small, legible inventory instead of a set whose relationships are undocumented.

## Context

The shipped `specs/` directory and the operator's user store together hold the macros the resolver reports across the repo, user, and shipped tiers. The two observed runs used the user-store macros; the shipped specs are unused.

The overlap is structural, not incidental. `afk-backlog` and `stacked-task-loop` share every executable body line except four policy tokens: `task_auto_check`, `implement`, `audit`, and the implement/audit repeat differ only in `skip` versus `stop`/`retry`. `single-task-implement-audit` is the shipped per-item pipeline minus select, auto-check, commit, review, and push, and its header states that its placeholder matches no real file. `git-review-loop` is a standalone review/commit/push convergence loop with no task, and the two user-store macros each carry a review/commit repeat with a final push.

Two defects ride along. The shipped backlog loops run the review once with `retry(1)` and never repeat until clean, while `git-review-loop` and both user-store macros wrap the same steps in `repeat … until review_clean`, so a shipped backlog run can push a branch whose review is not clean. And the README's Specs table lists presets, a template, and a standalone loop under one heading, which makes the inventory read as more loops than it holds.

The shipped specs carry no `bound=` values; adding them is owned by [the bound-calibration task](../macro-loop_run-bound-calibration.md). This task sets the merged default posture and leaves the bounds and retry caps to calibration. The single-task template's missing commit/review/push tail is a deliberate minimal shape, documented rather than fixed.

## Approach

1. **Merge the policy variants.** Fold `afk-backlog`'s skip tokens into `stacked-task-loop` as the default, keep the `stacked-task-loop` name, and delete `afk-backlog.macro`. Record the fail-fast posture as a four-token edit in the merged header rather than a second file. Update `test/specs.test.ts`'s spec-file list and its diff assertion, which currently pin `afk-backlog.macro`.
2. **Wrap the review tail.** Replace the merged backlog loop's single `review` step with a `repeat max_rounds=4 on_unmet stop` containing `review` and `commit`, then a final `push`. Do not add a trailing commit: the repeat's own commit already ran, and the sibling calibration task removes that no-op from the user-store macros.
3. **Mark the template.** State in `single-task-implement-audit.macro`'s header and in the README that it ends after `finish` with no commit, review, or push, and that an unedited copy selects nothing.
4. **Split the README table.** Present the shipped set as one backlog preset, one single-task template, and one standalone review loop.
5. **Keep the two user-store macros.** `bugfix-backlog-driver` adds a selection gate and measured bounds; `task-implement-audit-review` is the production single-task loop. Neither is reproducible from the shipped set.

**Out of scope:** promoting the operator's user-store macros into the shipped tier. The shipped tier stays portable; the user store carries this machine's measured values.

## Acceptance

1. `specs/` contains no `afk-backlog.macro`, and `stacked-task-loop.macro` carries the skip tokens as its default with the fail-fast edit described in its header.
2. `stacked-task-loop.macro` wraps `review` and `commit` in a `repeat max_rounds=4 on_unmet stop` … `until review_clean`, ends with `push`, and carries no trailing commit after the repeat. `test/specs.test.ts` asserts that review repeat's `max_rounds` is `4` and its `on_unmet` is `stop`.
3. `single-task-implement-audit.macro`'s header states that it ends after `finish` with no commit, review, or push and that an unedited copy selects nothing.
4. The README Specs section presents the shipped set by kind and names the template's ending point.
5. `test/specs.test.ts` lists only the remaining spec files and passes with the merged spec's policy arrays.
