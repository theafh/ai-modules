---
description: "Add a readiness step, use an exact-name selector, and carry audit findings in single-task-implement-audit.macro."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T09:32:17Z
status: finished
implemented-by: Andreas Hoffmann
design-extended: false
reported-by: Andreas Hoffmann
---

# Fix the single-task-implement-audit preset

## Goal

`single-task-implement-audit.macro` prepares an ordinary open or checked task through a readiness step before implementing, selects exactly the named task instead of interpreting it as a glob, and tells the round-2 implementer to work carried audit findings.

## Context

- `harness-plugins/opencode_v2/macro-loop/specs/single-task-implement-audit.macro` selects `files(glob=tasks/$task_file.md)` and immediately dispatches `implement`.
- `task_implement` stops before any edit on an `open` or `checked` task and points to `task_check`/`task_auto_check`; with `implement on_error retry(1) escalate`, naming an ordinary open task retries and then parks the run for the operator.
- `files(glob=tasks/$task_file.md)` interprets `$task_file` as a glob (a value like `*` selects every task), and a `files` work item carries no frontmatter meta, so the brief prints the path twice and omits the description.
- The `implement` step lacks the carried-findings instruction the stacked preset received, so round-2 implementers get the runtime's findings block without the instruction to work it.
- Preferred direction: add `step custom task_auto_check on_error retry(2) skip bound=30m` before the repeat, matching the stacked preset.

## Approach

1. Add a readiness step before the implement/audit repeat, matching the stacked preset's `custom task_auto_check` step.
2. Replace the `files(glob=...)` selector with the exact-name `tasks(name=$task_file)` selector.
3. Add the carried-findings instruction to the implement prompt, matching the stacked preset.
4. Update `test/specs.test.ts` and the four pinned dry-run expectations the selector and step changes break (`test/cli.test.ts` `item tasks/a_task.md` and `steps 11\nitem tasks/a_task.md`, `test/params.test.ts` `item tasks/a_task.md`, `test/command.test.ts` `["item tasks/alpha.md"]`), and add a dry-run or selector test for the exact-name behavior. The previewed item id becomes `item <name>` (from `item tasks/<name>.md`) and the expanded step count becomes 12.
5. Update the Specs "Single-task template" row in `harness-plugins/opencode_v2/macro-loop/README.md` to name the `task_auto_check` readiness step and the exact-name `tasks(name=$task_file)` selector.

## Acceptance

- A spec test asserts the macro carries a `task_auto_check` step before `implement`, uses `tasks(name=$task_file)` rather than `files(glob=...)`, and the implement prompt contains the carried-findings instruction.
- A test with `--param task_file=<name>` selects exactly the named task, and a glob-like value such as `*` does not select every task.
- The package tests and type check pass.
