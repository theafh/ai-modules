---
description: "Fix stacked-task-loop: remove the in-foreach push, include checked tasks, handle implemented tasks safely, and correct the edit note and README row."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T10:35:15Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Fix the stacked-task-loop shipped preset

## Goal

`stacked-task-loop.macro` selects live `checked` tasks, handles `implemented` tasks without a skip-abandon before audit, does not push inside the `foreach`, and its fail-fast edit note and README Specs row match the actual file.

## Context

- `harness-plugins/opencode_v2/macro-loop/specs/stacked-task-loop.macro` places `step push` inside the `foreach`; the child runs in the lane worktree and pushes the temporary lane branch, while the lane fold already pushes the run branch and lane removal deletes that branch.
- Its selector is `tasks(status=open,ready,implemented)`, omitting live `checked` tasks even though `task_auto_check` accepts `checked`.
- It selects `implemented` tasks and runs `custom task_auto_check` then `implement`; `task_auto_check` stops unchanged on an implemented target and `task_implement` stops before any edit on an implemented task with no named gaps. With `implement on_error skip`, a failed return abandons the item before `audit`, while the shipped state-machine test's fake child returns `ok` for both steps so the real refusal path is not covered.
- The fail-fast edit note says to change `step implement on_error skip` to `retry(2)`, but the implement line carries a quoted argument between `implement` and `on_error`.
- The README Specs table's stacked row describes `finish, then a review/commit repeat`, omitting the `commit` step after `finish`.
- Preferred directions: remove the push from the `foreach`; include `checked` and avoid routing an implemented task through a failing implement step.

## Approach

1. Remove `step push` from the `foreach`; rely on the lane fold push for the run branch, and update the header comment accordingly.
2. Change the selector to include `checked` and route `implemented` tasks to audit without an `implement` step: keep `implemented` selected by splitting the macro into two sequential top-level `foreach` blocks — `foreach tasks(status=implemented) as task` running select, the repeat with `step implement` removed (`commit` then `audit` until `audit_stamped`), finish, commit, and the review/commit repeat — with no `custom task_auto_check` step, because on an implemented target `task_auto_check`'s `<orient>` stops unchanged without naming a return status, so under `on_error retry(2) skip` a failed return would abandon the item before the repeat and `audit`, then `foreach tasks(status=open,ready,checked) as task` running the existing body with `step push` removed as in item 1. Keep the `implemented` path covered by a state-machine test whose child returns failed for `implement` as the real skill does with no named gaps, asserting the implemented item's `audit` runs and it is not finished unaudited.
3. Fix the fail-fast edit note to quote the actual implement line verbatim, keeping its quoted argument: `step implement "Work the carried findings from the prior round when the brief relays them; otherwise implement this task." on_error skip -> retry(2)`. Update the regex in `test/specs.test.ts` that matches `step implement on_error skip\s*->\s*retry\(2\)` to match that quoted line instead.
4. Update the README Specs table's stacked row to name the ordered shape (`finish`, then `commit`, then the review/commit repeat) and rewrite its push clause in place, matching the single-task row's convention: the run carries no push *step* inside the `foreach`; the lane fold pushes the run branch.
5. Update `test/specs.test.ts`; update the existing `test/state-machine.test.ts` test `a re-run resumes an implemented item through the repeat's audit` (its fake child returns `ok` for `implement`, and its `s2@t1` step-id and selection assertions assume the current spec) so its child returns `failed` for `implement` and its assertions match the settled `implemented` path; add a state-machine scenario with an implemented task whose implement child returns failed; and update `test/cli.test.ts`'s stacked-task-loop preview test (`the stacked-task-loop foreach preview is byte-for-byte unchanged`) to expect the reduced step count once `step push` leaves the `foreach` (21 instances per item × 2 items = `steps 42` today, or derive the number from the expanded spec) and rename the test so its title no longer claims the preview is unchanged.

## Acceptance

- A spec test asserts `stacked-task-loop.macro` has no `step push` inside the `foreach`, its selector includes `checked`, its edit note quotes the actual implement line including its quoted argument and maps its `on_error skip` to `retry(2)`, and the README Specs row names the ordered shape `finish`, then `commit`, then the review/commit repeat, and states that the push is the lane-fold push rather than a step.
- A state-machine test runs an `implemented` task with a child that returns failed for `implement` as the real skill does with no named gaps; it asserts the task reaches `audit` (its audit step runs) and is not finished unaudited; a spec test asserts the `implemented` block has no `implement` step.
- A test asserts a `checked` task is selected.
- The package tests and type check pass.
