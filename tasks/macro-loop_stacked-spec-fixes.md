---
description: "Fix stacked-task-loop: remove the in-foreach push, include checked tasks, handle implemented tasks safely, and correct the edit note and README row."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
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
2. Change the selector to include `checked` and resolve the `implemented` path so an implemented task reaches audit (or is selected only when a gap path exists) without a skip-abandon; keep the `implemented` no-op behavior covered by a test using a failed-return child.
3. Fix the fail-fast edit note snippet to match the actual implement line, or name the line by its step verb.
4. Update the README Specs table's stacked row to name the `commit` step after `finish`.
5. Update `test/specs.test.ts` and add a state-machine scenario with an implemented task whose implement child returns failed.

## Acceptance

- A spec test asserts `stacked-task-loop.macro` has no `step push` inside the `foreach`, its selector includes `checked`, its edit note matches the implement line, and the README Specs row names `finish`, `commit`, and the review/commit repeat.
- A state-machine test runs an `implemented` task with a child that returns failed for `implement` as the real skill does with no named gaps; it asserts the task is not finished unaudited and the audit step still runs (or the task is skipped without an unaudited finish).
- A test asserts a `checked` task is selected.
- The package tests and type check pass.
