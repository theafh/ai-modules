---
description: "Set the shipped specs' bounds and failure posture from the observed runs and record the operator rows, so every step carries a deliberate bound and the single-task template relies on the bound retry."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T08:09:48Z
updated: 2026-12-03T15:46:12Z
status: finished
implemented-by: Andreas Hoffmann
design-extended: false
reported-by: Andreas Hoffmann
---

# Recalibrate the macro specs' bounds, retry caps, and failure posture

## Goal

The shipped specs carry bounds and failure policies that match measured run behaviour: every step carries a deliberate `bound=`, and `single-task-implement-audit` relies on the runtime's built-in bound retry instead of stacking a policy retry on top. The shipped spec file is the source of truth for the shipped values, and each operator macro's other measured bounds are the source for its rows. As an operator step recorded under `## Implementation notes`, `bugfix-backlog-driver`, `task-implement-audit-review`, and `ready-backlog-driver` when present take a per-step-occurrence row set, adopting the shipped `implement`, `audit`, and `review` bounds and keeping their other measured bounds, and drop their no-op trailing commit.

## Context

Two runs supply the measurements. The ai-modules run `run-20261201193805-6587e6` finished, but its review step overran a `bound=2h` with no return and recovered on the runtime's single automatic retry; the retry returned `clean` about 38 minutes later. Its final standalone commit was a guaranteed no-op because the review repeat's own commit already ran, and it still cost a child. Before the inventory merge, `specs/stacked-task-loop.macro` carries `on_error retry(2)` on implement and audit, which stacks a second retry budget on top of the runtime's bound retry: a step killed at its bound twice reaches the policy with one retry already spent.

The second observed run `run-20261201195601-71fcde` stopped at an audit step with `bound=90m on_error stop`. The audit produced no return twice — one dispatch plus one runtime bound retry — and the run died before finishing the item it was working. That item is now `implemented`, because the run's implement and commit steps had already returned before the audit stopped.

The common cause is that `stop` is terminal. The `resume` control is accepted only for a `paused` run, so an `on_error stop` or `on_unmet stop` leaves a run that a new run must replace. Making a stopped run resumable is its own task ([resume-from-stopped](macro-loop_resume-from-stopped.md)); reaching an `implemented` item is [the selector task](macro-loop_selector-status-list.md).

The retry rationale is not "one retry survives a bound kill" for `retry(1)`: the runtime bound retry consumes the cap, so `retry(1) escalate` escalates on the second overrun, while `retry(2) escalate` leaves one policy retry.

Every step already carries a per-step kill through `DEFAULT_BOUND = "30m"`; the defect is that an unbound shipped step silently gets 30 minutes, not that it is unbounded.

The bound values should come from measured runs rather than hand samples; [the duration task](macro-loop_step-duration-logging.md) builds that measurement. Until it lands, the values here come from the two observed runs and the macros' own measured comments.

The shipped `stacked-task-loop` is the one backlog loop after [the inventory task](macro-loop_spec-inventory-pruning.md) merges the set. That task owns the merged tail (`repeat { review, commit }` then `push`, with no trailing commit) and the `skip` posture on select, implement, audit, and finish, so one item's overrun abandons that item and the run continues.

## Approach

This task runs after the inventory task merges the shipped set: edit the spec files present at implementation time.

1. **Set the bounds.** Give every shipped `specs/*.macro` step an explicit `bound=`: `audit` 3h, `implement` 3h, and `review` 4h. `review` 4h sits above the observed 2h38m review and `audit` 3h above the observed 90m audit overrun; `implement` 3h is a deliberate default because neither run measured it. Write the 30m `DEFAULT_BOUND` out on every other verb so the default is a deliberate choice. Raise the run budget of `single-task-implement-audit` and `git-review-loop` to `wallclock=10h`, so one attempt of each bounded step in a round fits inside the run budget instead of being pre-empted by `exceedsBudget`. Leave the backlog loop's `wallclock` at its shipped value; a budget stop at a clean boundary pauses the run without failing an item.
2. **Fix the retry stack.** In `single-task-implement-audit`, change `implement` and `audit` from `on_error retry(2)` to `on_error retry(1) escalate`. The runtime's bound re-dispatch already increments the shared `retries` counter, so the target leaves that bound retry as the only retry and escalates on the second overrun instead of adding a policy retry on top. Leave every other policy as its file carries it.
3. **Pin the failure posture as a table.** Write one row per step occurrence for each shipped spec under `## Implementation notes`: step, current policy, target policy, and a reason. The reason column carries both the policy rationale — `escalate` where a human decision should park the run, `skip` where the loop should abandon one item and continue, `retry(1)` where a single policy retry is kept, `retry(1) escalate` where the runtime's bound retry should be the only retry, `retry(2) …` where a policy retry is kept, and `stop` where a failed commit or push must halt the run — and, where a bound changes, its derivation. A row this task does not edit carries the same policy in both columns.

4. **Update the pinned tests.** Update `test/specs.test.ts`'s `stepPolicies` expectation for `single-task-implement-audit` to the edited policy; the node lists and spec-file list are unchanged by a `bound=` or `on_error` edit.
5. **Record the operator step.** Under `## Implementation notes`, record a per-step-occurrence row set for `bugfix-backlog-driver`, `task-implement-audit-review`, and `ready-backlog-driver` when present, at `~/.config/opencode/macros/`. Each takes the shipped `implement` 3h, `audit` 3h, and `review` 4h and keeps its own measured bounds for every other verb, so `bugfix-backlog-driver`'s 90m audit rises to 3h and each macro's own `commit` bounds stay as they are. `task-implement-audit-review`'s `implement` and `audit` move from `retry(2)` to `retry(1) escalate`, matching the shipped template. Mark each row whose target posture differs from that macro's current policy. `ready-backlog-driver`, when present, takes the same rows. The record is a record: the operator applies it, and this task changes no file outside the repository. Also record the operator instruction to delete the standalone `step commit` that follows `review` from each macro, because the review repeat's own commit already ran.

**Out of scope:** the resume path for a stopped run, owned by the resume-from-stopped task, and the selector status list, owned by the selector task. Automatic bound selection has no owning task yet; the duration task builds the measurement it would consume.

## Acceptance

1. Every `step` line in `specs/*.macro` carries a literal `bound=`; from the package directory, `rg -n 'bound=' specs/*.macro` returns one line per `step` line, with `audit` 3h, `implement` 3h, `review` 4h, and every other verb 30m.
2. `single-task-implement-audit.macro` and `git-review-loop.macro` each carry `budget wallclock=10h`, so one attempt of each bounded step in a round fits inside the run budget, and `stacked-task-loop.macro` still carries its shipped `wallclock=10h`.
3. `single-task-implement-audit.macro` carries `on_error retry(1) escalate` on `implement` and `audit` and carries no `on_error retry(2)`.
4. `bun test test/specs.test.ts` passes with the edited `stepPolicies` expectation, and its node lists and spec-file list are unchanged.
5. The `## Implementation notes` section of this task file carries one row per step occurrence for each shipped spec.
6. Every row Acceptance 5 requires carries a target policy matching the policy the spec carries after the edit, including rows this task leaves unchanged.
7. The `## Implementation notes` operator step lists `bugfix-backlog-driver`, `task-implement-audit-review`, and `ready-backlog-driver` when present with a per-step-occurrence target policy and target bound each, sets `implement` 3h, `audit` 3h, and `review` 4h on each, keeps each macro's measured bounds for every other verb, sets `task-implement-audit-review`'s `implement` and `audit` to `retry(1) escalate`, marks each row whose target posture differs from that macro's current policy, and carries the instruction to delete the standalone `step commit` after `review` from each.
8. For every row Acceptance 5 requires, the current-policy column matches the spec's policy before the edit and the reason states both the policy rationale and, where the bound changes, its derivation.
9. The user-store macro files are unchanged after the run; the operator step is a recorded instruction, not an edit.

## Implementation notes

One row per step occurrence for each shipped spec. "Differs" is `no` when the target keeps the spec's current policy and effective bound, `policy`, `bound`, or `policy+bound` when it changes one. Every step now carries a literal `bound=`; where the effective bound is unchanged the reason names the 30m `DEFAULT_BOUND` written out as a deliberate choice.

### `stacked-task-loop.macro`

| Spec | Step | Current policy | Target policy | Target bound | Differs | Reason |
| --- | --- | --- | --- | --- | --- | --- |
| stacked-task-loop | select | skip | skip | 30m | no | `skip` abandons one item and the loop continues; 30m is the `DEFAULT_BOUND` written out deliberately. |
| stacked-task-loop | custom task_auto_check | retry(2) skip | retry(2) skip | 30m | no | `retry(2) skip` keeps the readiness retry and skips a non-converging item; 30m is the `DEFAULT_BOUND` written out deliberately. |
| stacked-task-loop | implement | skip | skip | 3h | bound | `skip` abandons the item and continues; 3h is a deliberate default because neither observed run measured `implement`. |
| stacked-task-loop | commit | stop | stop | 30m | no | `stop` halts the run on a failed commit; 30m is the `DEFAULT_BOUND` written out deliberately. |
| stacked-task-loop | audit | skip | skip | 3h | bound | `skip` abandons the item and continues; 3h sits above the observed 90m audit overrun. |
| stacked-task-loop | finish | skip | skip | 30m | no | `skip` abandons the item and continues; 30m is the `DEFAULT_BOUND` written out deliberately. |
| stacked-task-loop | commit | stop | stop | 30m | no | `stop` halts the run on a failed commit; 30m is the `DEFAULT_BOUND` written out deliberately. |
| stacked-task-loop | review | retry(1) | retry(1) | 4h | bound | `retry(1)` keeps a single policy retry; 4h sits above the observed 2h38m review. |
| stacked-task-loop | commit | stop | stop | 30m | no | `stop` halts the run on a failed commit; 30m is the `DEFAULT_BOUND` written out deliberately. |
| stacked-task-loop | push | stop | stop | 30m | no | `stop` halts the run on a failed push; 30m is the `DEFAULT_BOUND` written out deliberately. |

### `single-task-implement-audit.macro`

| Spec | Step | Current policy | Target policy | Target bound | Differs | Reason |
| --- | --- | --- | --- | --- | --- | --- |
| single-task-implement-audit | implement | retry(2) | retry(1) escalate | 3h | policy+bound | `retry(1) escalate` makes the runtime's bound re-dispatch the only retry and escalates on the second overrun instead of stacking a policy retry on top; 3h is a deliberate default because neither observed run measured `implement`. |
| single-task-implement-audit | audit | retry(2) | retry(1) escalate | 3h | policy+bound | `retry(1) escalate` leaves the runtime's bound retry as the only retry and escalates on the second overrun; 3h sits above the observed 90m audit overrun. |
| single-task-implement-audit | finish | skip | skip | 30m | no | `skip` abandons the item and continues; 30m is the `DEFAULT_BOUND` written out deliberately. |

### `git-review-loop.macro`

| Spec | Step | Current policy | Target policy | Target bound | Differs | Reason |
| --- | --- | --- | --- | --- | --- | --- |
| git-review-loop | review | retry(1) | retry(1) | 4h | bound | `retry(1)` keeps a single policy retry; 4h sits above the observed 2h38m review. |
| git-review-loop | commit | stop | stop | 30m | no | `stop` halts the run on a failed commit; 30m is the `DEFAULT_BOUND` written out deliberately. |
| git-review-loop | push | stop | stop | 30m | no | `stop` halts the run on a failed push; 30m is the `DEFAULT_BOUND` written out deliberately. |

### Operator step (record only — the operator applies these; this task edits no file outside the repository)

Apply at `~/.config/opencode/macros/`. Each macro takes the shipped `implement` 3h, `audit` 3h, and `review` 4h and keeps its own measured bound for every other verb. `bugfix-backlog-driver`'s 90m audit rises to 3h; every macro's own `commit` bounds stay as they are. `task-implement-audit-review` and `ready-backlog-driver` move `implement` and `audit` from `retry(2)` to `retry(1) escalate`, matching the shipped template. Delete the standalone `step commit` that follows the `review` repeat from each macro: the review repeat's own `commit` already ran, so that trailing commit is a guaranteed no-op that still costs a child. (`mechanical-backlog-driver.macro` is present in the store but is outside this task's named set.)

#### `bugfix-backlog-driver.macro`

| Step | Current policy | Target policy | Current bound | Target bound | Differs |
| --- | --- | --- | --- | --- | --- |
| select | skip | skip | 45m | 45m | no |
| custom task_auto_check | stop | stop | 90m | 90m | no |
| implement | stop | stop | 3h | 3h | no |
| commit | stop | stop | 20m | 20m | no |
| audit | stop | stop | 90m | 3h | bound |
| finish | stop | stop | 30m | 30m | no |
| commit | stop | stop | 20m | 20m | no |
| review | stop | stop | 4h | 4h | no |
| commit | stop | stop | 30m | 30m | no |
| ~~commit (standalone after review)~~ | stop | — (delete) | 20m | — | delete |
| push | stop | stop | 20m | 20m | no |

#### `task-implement-audit-review.macro`

| Step | Current policy | Target policy | Current bound | Target bound | Differs |
| --- | --- | --- | --- | --- | --- |
| implement | retry(2) | retry(1) escalate | 3h | 3h | policy |
| audit | retry(2) | retry(1) escalate | 90m | 3h | policy+bound |
| finish | stop | stop | 30m | 30m | no |
| commit | stop | stop | 20m | 20m | no |
| review | retry(1) | retry(1) | 2h | 4h | bound |
| commit | stop | stop | 20m | 20m | no |
| ~~commit (standalone after review)~~ | stop | — (delete) | 20m | — | delete |
| push | stop | stop | 20m | 20m | no |

#### `ready-backlog-driver.macro`

| Step | Current policy | Target policy | Current bound | Target bound | Differs |
| --- | --- | --- | --- | --- | --- |
| implement | retry(2) | retry(1) escalate | 3h | 3h | policy |
| audit | retry(2) | retry(1) escalate | 90m | 3h | policy+bound |
| finish | stop | stop | 30m | 30m | no |
| commit | stop | stop | 20m | 20m | no |
| review | retry(1) | retry(1) | 4h | 4h | no |
| commit | stop | stop | 20m | 20m | no |
| ~~commit (standalone after review)~~ | stop | — (delete) | 20m | — | delete |
| push | stop | stop | 20m | 20m | no |

### Version note

The `macro-loop` harness package gains no new contract from this change (a `bound=` and an `on_error` edit keep every existing caller working), so the commit that lands this work raises its patch component from 3.3.0 to 3.3.1 and mirrors the number in the harness workspace `bun.lock`. No version is bumped in this uncommitted implementation pass.
