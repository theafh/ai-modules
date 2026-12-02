---
description: "Set the shipped and operator macros' bounds, retry caps, and failure posture from the two observed runs, so the next backlog run survives an overrun instead of dying on it."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T08:09:48Z
updated: 2026-12-02T08:09:48Z
status: open
reported-by: Andreas Hoffmann
---

# Recalibrate the macro specs' bounds, retry caps, and failure posture

## Goal

The shipped specs and the operator's two macros carry bounds and failure policies that match measured run behaviour. A re-run of either observed macro survives a bound overrun and continues the backlog instead of stopping on the first one.

## Context

Two runs supply the measurements. The ai-modules run `run-20261201193805-6587e6` finished, but its review step overran a `bound=2h` with no return and recovered on the runtime's single automatic retry; the retry returned `clean` about 38 minutes later. Its final standalone commit was a guaranteed no-op because the review repeat's own commit already ran, and it still cost a child. Its `on_error retry(2)` on implement and audit stacks a second retry budget on top of the runtime's bound retry: a step killed at its bound twice reaches the policy with one retry already spent.

The aurora run `run-20261201195601-71fcde` stopped at an audit step with `bound=90m on_error stop`. The audit produced no return twice — one dispatch plus one runtime bound retry — and the run died before finishing the item it was working. That item is now `implemented`, because the run's implement and commit steps had already returned before the audit stopped.

The common cause is that `stop` is terminal. The `resume` control is accepted only for a `paused` run, so an `on_error stop` or `on_unmet stop` leaves a run that a new run must replace. Making a stopped run resumable is its own task ([resume-from-stopped](macro-loop_resume-from-stopped.md)); reaching an `implemented` item is [the selector task](macro-loop_selector-status-list.md). This task changes the spec data only.

The retry rationale is not "one retry survives a bound kill" for `retry(1)`: the runtime bound retry consumes the cap, so `retry(1) escalate` escalates on the second overrun, while `retry(2) escalate` leaves one policy retry. `afk-backlog` runs implement and audit as `skip`, and `bugfix-backlog-driver` runs them as `stop`, so a single blanket edit does not apply.

Every step already carries a per-step kill through `DEFAULT_BOUND = "30m"`; the defect is that an unbound shipped step silently gets 30 minutes, not that it is unbounded.

The bound values should come from measured runs rather than hand samples; [the duration task](macro-loop_step-duration-logging.md) builds that measurement. Until it lands, the values here come from the two observed runs and the macros' own measured comments.

## Approach

1. **Set the bounds.** In `harness-plugins/opencode_v2/macro-loop/specs/` and the operator's two macros, set `audit` to 3h, keep `implement` at 3h, and set `review` to 4h. Do not lower `bugfix-backlog-driver`'s existing 4h review bound; raise `task-implement-audit-review`'s 2h to 4h. Add an explicit `bound=` to every shipped step, so the 30m default is a deliberate choice rather than an accident.
2. **Fix the retry stack per file.** Apply the retry change only where the current policy is `retry(2)`: change it to `retry(1) escalate`. Leave the skip policies that [the inventory task](macro-loop_spec-inventory-pruning.md) makes the merged `stacked-task-loop` default alone; they are the skip preset. Record the per-file posture in the task's implementation note rather than editing a policy the file did not have.
3. **Pin the failure posture as a table.** Write one per-step row for each spec: step, current policy, target policy, and the reason. Use `escalate` where a human decision should park the run, `skip` where the loop should abandon one item and continue, and `retry(1) escalate` where one policy retry is worth keeping.
4. **Delete the no-op commit.** Remove the final standalone commit that follows the review repeat from `task-implement-audit-review` and `bugfix-backlog-driver`; the repeat's own commit has already run. The merged shipped spec has no such step after the inventory merge.
5. **Update the pinned tests.** Change `test/specs.test.ts`'s `stepPolicies` expectations and the AFK-versus-stacked diff to match the edited specs.
6. **Correct the macro comments.** Fix the dispatch count and the measured-duration comment in `bugfix-backlog-driver` to the observed values.

**Out of scope:** the resume path for a stopped run and the selector status list; both are separate tasks. Choosing bounds automatically is the duration task's follow-up. The two user-store macros are operator targets outside this repository: this task's acceptance gates the shipped `specs/`, and the operator applies the same rows to the user-store files.

## Acceptance

1. Every step in `specs/*.macro` carries an explicit `bound=`, `audit` is 3h, and `review` is 4h; `bugfix-backlog-driver`'s review bound stays 4h.
2. `test/specs.test.ts` passes with the edited policy arrays, and its diff assertion reflects the merged spec rather than a surviving `afk-backlog`.
3. The task's implementation note carries one row per step for each edited spec, and every edited policy matches its row.
4. No edited macro carries `on_error retry(2)` on `implement` or `audit` unless its per-step row says to keep it, and no edited macro carries a final commit after the review repeat.
5. `bugfix-backlog-driver`'s header dispatch count and measured-duration comment match the observed run.
