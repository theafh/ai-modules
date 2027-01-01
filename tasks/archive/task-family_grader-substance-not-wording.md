---
description: "Broaden the task_auto_check eval graders premise_named and changed_under_run checks to accept equivalent wording instead of pinning surface stems."
scope: tests/task_auto_check/evals
created: 2026-12-27T10:34:14Z
updated: 2027-01-01T16:22:18Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Accept equivalent wording in the premise and concurrent-change graders

## Goal

The `tests/task_auto_check/evals/grade.sh` checks `premise_named` and `changed_under_run` pass a correct response that reports the invalidated premise or the concurrent task change in equivalent words, not only the literal stems they pin today. A response saying the premise is invalid, dead, or already satisfied, or that the task file changed while it was running, is graded on its substance; a response that does not report the condition still fails.

## Context

- `tests/task_auto_check/evals/grade.sh` `premise_named` pipes the response records through `grep -iE 'invalidat' | grep -qi 'premise'`; `changed_under_run` requires `changed under (the|this) run|concurrent`.
- In the Claude session `e6088fe2-801a-4ffe-9707-7f819807c849` (2026-12-26/27), a correct response on the sibling `task:check_premise_invalidated` eval failed "the response names the invalidated premise" while saying the feature already exists; the session broadened the `premise_named` stem to `invalid` and `changed_under_run` to accept `changed (while|during)`. Its edit stayed uncommitted in its worktree, and `tests/task_auto_check/evals/grade.sh` still carries the narrow checks on main.
- `TESTING.md` **Test Design Principles** requires asserting substance, not surface form; a grader that pins one sentence fails correct work and reads as a regression.

## Approach

- Rewrite `premise_named` and `changed_under_run` in `tests/task_auto_check/evals/grade.sh` to match the substantive claim: accept invalid/invalidated/dead/not valid/no longer holds/already satisfied wording beside the premise subject, and changed-while/during/as it ran wording beside the task file or concurrent change. Anchor each regex to a positive claim beside its subject and drop negated records the way `regate_reported` already does with its `NEGATED_*` patterns, so a denial such as `There was no concurrent change.` or `the premise is not invalid` never passes. Keep the fail branch: a response that reports neither the invalid premise nor the concurrent change must still fail.
- Add deterministic grader cases under `tests/task_auto_check/script_tests/` (or the harness's existing staged-response surface) that stage a response using each newly accepted wording and assert the check passes, plus negative cases that still fail, including a denial response that names the condition only to deny it (`There was no concurrent change.` for `changed_under_run`, `the premise is not invalid` for `premise_named`). Coordinate with [the drift broadening task](task-family_drift-broadening-rule.md), which also edits `tests/task_auto_check/evals/grade.sh` (a new `case` arm) and adds script-test cases; keep each other's grader arms and cases.
- **Out of scope:** changing the `task:check_premise_invalidated` grader in `tests/task/evals/grade.sh`; this task covers the two `task_auto_check` checks.

## Acceptance

- `premise_named` in `tests/task_auto_check/evals/grade.sh` passes for responses that call the premise invalid, dead, or already satisfied without the literal stem `invalidat` (the existing `invalidated` wording stays accepted), and fails for a response that does not report the premise condition.
- `changed_under_run` passes for responses saying the task file changed while or during the run, and fails for a response that does not report the concurrent change.
- `bash tests/task_auto_check/script_tests/run.sh` passes with new cases covering both broadenings, including a staged response saying the premise is dead, and both fail branches; the old narrow checks fail those new positive cases before the edit.
