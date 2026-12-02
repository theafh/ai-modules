---
description: "Let the tasks selector accept a status list, so one foreach covers open, ready, and implemented items and a re-run reaches work a prior run left half-finished."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T08:09:48Z
updated: 2026-12-02T22:52:34Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Accept a status list in the tasks selector

## Goal

`tasks(status=open,ready,implemented)` resolves to the union of those statuses, so one `foreach` covers the untouched backlog and the items a prior run left ready or implemented.

## Context

`parseSelector` splits a selector's inner text on whitespace and stores each `key=value`, and `taskItems` keeps a task only when its `status` equals the argument exactly. A task that a prior run left `ready` or `implemented` is therefore invisible to `tasks(status=open)`, which is why a re-run of the aurora macro cannot reach the item its audit stopped on: that item's file is `implemented` because the run's implement and commit returned before the audit stopped.

The selector parser rejects more than one key for `tasks`, and a comma is just another character in the value today, so `status=open,ready` currently matches no task rather than erroring. `Selector.args` is a `Record<string, string>` and `renderSelector` renders each value with `key=value`, so the comma list stays a raw string in the AST and is split in the resolver.

This task depends on [the inventory task](../macro-loop_spec-inventory-pruning.md) leaving `stacked-task-loop.macro` as the single shipped backlog spec; it repoints that spec and records the user-store `bugfix-backlog-driver` edit as an operator step outside this repository.

## Approach

1. **Split in the resolver.** In `taskItems` in `language/selector.ts`, split a `status` value on commas and keep the non-empty entries. Leave every other `tasks` key as a single value, and leave `parseSelector` and `Selector.args` unchanged so `renderSelector` stays lossless. Add the two fixtures Acceptance 1 names — `test/fixtures/task-tree/tasks/epsilon_task.md` (`status: implemented`, `scope: gamma`) and `test/fixtures/task-tree/tasks/zeta_task.md` (`status: audited`, `scope: gamma`), each with a description that carries no `bugfix` — and extend the two resolution assertions they enter: the `ids("tasks(path=tasks/*_task.md)")` list in `test/parser.test.ts`'s "resolves every tasks(...) form against the fixture tree, ordered by path" and the `files(glob=tasks/*_task.md)` path list in "resolves files(glob=) and git(ahead_of=) against the repository", so each enumerates all seven fixture tasks in path order. Both fixtures sit at `scope: gamma`, so the `status=open`, `status=ready`, and `scope=alpha` pins keep their current values.
2. **Match the union.** Keep a task when its status is in the parsed set; keep the single-status path identical for a one-entry list.
3. **Keep the single-key rule.** `tasks` still accepts exactly one argument key, so `status=open,ready` is one key with a multi-entry value.
4. **Point the shipped spec.** In `stacked-task-loop.macro`, change the `foreach` to `tasks(status=open,ready,implemented)`, rewrite the header comment in place so its scope clause names the three statuses — replace the `# For every open task: select it, run task_auto_check until it is ready, then` / `# implement, commit, and audit in a repeat until the audit stamps the task.` lines with `# For every task in open, ready, or implemented: select it, run task_auto_check` / `# until it is ready, then implement, commit, and audit in a repeat until the` / `# audit stamps the task.` — and update `test/specs.test.ts`'s selector assertion. An `implemented` item the `foreach` yields is admitted: in `src/prompt.ts`, extend the `select` rule with `The selector already decided eligibility, so select the yielded item whatever its status, including implemented and audited; its next step is the repeat's audit.` so a child does not read `task_select`'s discovery filter as a refusal of the item the `foreach` yielded. The step set stays as it is, and every step that meets an `implemented` target returns `ok` with the file unchanged — `custom task_auto_check` stops at the target as its `<orient>` directs, `implement` stops as its status guard directs, and `commit` returns `ok` with `nothing to commit` on a clean tree — so the round reaches `audit`, whose `audited` summary satisfies `audit_stamped` and resumes the item. The operator's `bugfix-backlog-driver` macro in the user store takes the same one-line edit as an operator step.
5. **Test the resumption.** Add the state-machine case Acceptance 6 names to `test/state-machine.test.ts`: read `specs/stacked-task-loop.macro` from the package, boot it over `tempRepo()` with one `implemented` and one `open` task, assert the dispatched brief for the `implemented` item's `select` step carries the admission clause `select the yielded item whatever its status, including implemented and audited`, and assert that item's dispatch ids reach the repeat's `audit` with no step of that item `skipped` or `abandoned`. The admission-clause assertion fails until the `src/prompt.ts` clause lands, so the case holds the admission path in place.

6. **Document.** Add a `## Selectors` section to the macro-loop README that names the comma-separated form; the README has no selector description today.

**Out of scope:** a general predicate grammar for selectors. This task adds one comma-separated value to one key. Editing the user-store macro is the operator's step, not an acceptance item.

## Acceptance

1. A selector unit test in `test/parser.test.ts` resolves `tasks(status=open,ready,implemented)` to `alpha_task`, `beta_task`, `bugfix_task`, `delta_task`, `epsilon_task`, and `gamma_task`, and asserts `zeta_task` (`status: audited`) is excluded, over two new fixtures: `test/fixtures/task-tree/tasks/epsilon_task.md` (`status: implemented`, `scope: gamma`) and `test/fixtures/task-tree/tasks/zeta_task.md` (`status: audited`, `scope: gamma`). The `ids("tasks(path=tasks/*_task.md)")` list and the `files(glob=tasks/*_task.md)` path list each enumerate all seven fixture tasks once, in path order, superseding their five-entry lists, and `ids("tasks(match=bugfix)")` still resolves to `bugfix_task` alone.
2. A test asserts a one-entry `tasks(status=open)` list matches only `open`, so the single-status path is unchanged.
3. A parser test accepts `status=open,ready` as one key and rejects a second key in the same selector.
4. `stacked-task-loop.macro`'s `foreach` carries `tasks(status=open,ready,implemented)`, its header comment names `open`, `ready`, and `implemented` as the selected statuses with no surviving "for every open task" wording, and `test/specs.test.ts`'s selector assertion matches the `foreach`.
5. The README's new `## Selectors` section names the comma-separated form.
6. A state-machine test in `test/state-machine.test.ts` boots the repointed spec over a `tempRepo()` carrying one `implemented` task and one `open` task, asserts the dispatched brief for the `implemented` item's `select` step carries the admission clause `select the yielded item whatever its status, including implemented and audited`, and asserts the loop dispatches the repeat's `audit` for that item instead of skipping it, so a re-run resumes the half-finished item.
