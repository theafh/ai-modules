---
description: "Set the shipped specs' bounds, retry caps, and failure posture from the observed runs, so every step carries a deliberate bound and the single-task template relies on the bound retry alone."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T08:09:48Z
updated: 2026-12-02T14:34:16Z
status: checked
reported-by: Andreas Hoffmann
---

# Recalibrate the macro specs' bounds, retry caps, and failure posture

## Goal

The shipped specs carry bounds and failure policies that match measured run behaviour: every step carries a deliberate `bound=`, `single-task-implement-audit` relies on the runtime's built-in bound retry instead of stacking a policy retry on top, and the operator's user-store macros (`bugfix-backlog-driver`, `task-implement-audit-review`) record the same policy rows and drop their no-op trailing commit as an operator step recorded under `## Implementation notes`. The shipped spec file is the source of truth for every value; the two observed runs justify the step bounds, and the 30m values come from the deliberate default rather than from the runs.

## Context

Two runs supply the measurements. The ai-modules run `run-20261201193805-6587e6` finished, but its review step overran a `bound=2h` with no return and recovered on the runtime's single automatic retry; the retry returned `clean` about 38 minutes later. Its final standalone commit was a guaranteed no-op because the review repeat's own commit already ran, and it still cost a child. The `specs/stacked-task-loop.macro` posture, `on_error retry(2)` on implement and audit, stacks a second retry budget on top of the runtime's bound retry: a step killed at its bound twice reaches the policy with one retry already spent.

The second observed run `run-20261201195601-71fcde` stopped at an audit step with `bound=90m on_error stop`. The audit produced no return twice — one dispatch plus one runtime bound retry — and the run died before finishing the item it was working. That item is now `implemented`, because the run's implement and commit steps had already returned before the audit stopped.

The common cause is that `stop` is terminal. The `resume` control is accepted only for a `paused` run, so an `on_error stop` or `on_unmet stop` leaves a run that a new run must replace. Making a stopped run resumable is its own task ([resume-from-stopped](macro-loop_resume-from-stopped.md)); reaching an `implemented` item is [the selector task](macro-loop_selector-status-list.md).

The retry rationale is not "one retry survives a bound kill" for `retry(1)`: the runtime bound retry consumes the cap, so `retry(1) escalate` escalates on the second overrun, while `retry(2) escalate` leaves one policy retry.

Every step already carries a per-step kill through `DEFAULT_BOUND = "30m"`; the defect is that an unbound shipped step silently gets 30 minutes, not that it is unbounded.

The bound values should come from measured runs rather than hand samples; [the duration task](macro-loop_step-duration-logging.md) builds that measurement. Until it lands, the values here come from the two observed runs and the macros' own measured comments.

The shipped `stacked-task-loop` is the one backlog loop after [the inventory task](macro-loop_spec-inventory-pruning.md) merges the set. That task owns the merged tail (`repeat { review, commit }` then `push`, with no trailing commit) and the `skip` posture on select, implement, audit, and finish, so one item's overrun abandons that item and the run continues.

## Approach

This task runs after the inventory task merges the shipped set: edit the spec files present at implementation time.

1. **Set the bounds.** Give every shipped `specs/*.macro` step an explicit `bound=`: `audit` 3h, `implement` 3h, and `review` 4h, chosen from the two observed runs, and the 30m `DEFAULT_BOUND` written out on every other verb so the default is a deliberate choice. Raise the run budget of `single-task-implement-audit` and `git-review-loop` to `wallclock=10h`, so one attempt of each bounded step in a round fits inside the run budget instead of being pre-empted by `exceedsBudget`. Leave the backlog loop's `wallclock` at its shipped value; a budget stop at a clean boundary ends a run without failing an item.
2. **Fix the retry stack.** In `single-task-implement-audit`, change `implement` and `audit` from `on_error retry(2)` to `on_error retry(1) escalate`. The runtime's bound re-dispatch already increments the shared `retries` counter, so the target leaves that bound retry as the only retry and escalates on the second overrun instead of adding a policy retry on top. Leave every other policy as its file carries it.
3. **Pin the failure posture as a table.** Write one row per step occurrence for each shipped spec under `## Implementation notes`: step, current policy, target policy, and the reason. The reason column explains the target: `escalate` where a human decision should park the run, `skip` where the loop should abandon one item and continue, and `retry(1) escalate` where the runtime's bound retry should be the only retry. A row this task does not edit carries the same policy in both columns.
4. **Update the pinned tests.** Update `test/specs.test.ts`'s `SPEC_FILES` list, node-list assertions, and `stepPolicies` expectations to the edited specs, so the file names the specs present after the merge.
5. **Record the operator step.** Under `## Implementation notes`, record the same bounds and retry rows for `bugfix-backlog-driver` and `task-implement-audit-review`, which live outside this repository. `bugfix-backlog-driver` already carries measured bounds: keep its values and record only the rows where this task's posture differs. Also record the operator instruction to delete the standalone `step commit` that follows `review` from both macros, because the review repeat's own commit already ran.

**Out of scope:** the resume path for a stopped run, owned by the resume-from-stopped task, and the selector status list, owned by the selector task. Automatic bound selection has no owning task yet; the duration task builds the measurement it would consume.

## Acceptance

1. Every `step` line in `specs/*.macro` carries a literal `bound=`; from the package directory, `rg -n 'bound=' specs/*.macro` returns one line per `step` line, with `audit` 3h, `implement` 3h, `review` 4h, and every other verb 30m.
2. `single-task-implement-audit.macro` and `git-review-loop.macro` each carry `budget wallclock=10h`, so one attempt of each bounded step in a round fits inside the run budget.
3. `single-task-implement-audit.macro` carries `on_error retry(1) escalate` on `implement` and `audit` and carries no `on_error retry(2)`.
4. `test/specs.test.ts` passes with the edited `stepPolicies`, node-list, and `SPEC_FILES` expectations, and its spec list names the specs present after the inventory merge.
5. The `## Implementation notes` section of this task file carries one row per step occurrence for each shipped spec.
6. Every row's target policy matches the policy the spec carries after the edit, including rows this task leaves unchanged.
7. The `## Implementation notes` operator step names `bugfix-backlog-driver` and `task-implement-audit-review`, the policy rows they take, and the instruction to delete the standalone `step commit` after `review` from both.

## Implementation notes

One row per step for each shipped spec, filled during implementation:

| Spec | Step | Current policy | Target policy | Reason |
| --- | --- | --- | --- | --- |

**Operator step:** `bugfix-backlog-driver` and `task-implement-audit-review` under the operator's OpenCode config take the rows recorded above for them and drop their trailing commit. They live outside this repository: the shipped `specs/` are checked directly, and the operator step is checked as a recorded instruction.
