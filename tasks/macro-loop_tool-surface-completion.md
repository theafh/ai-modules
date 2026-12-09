---
description: "Add the missing validate, pause, and resume tools and a drift guard that fails when a dispatcher verb outside the named exceptions has no tool."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-09T11:35:40Z
updated: 2026-12-09T12:52:39Z
status: checked
reported-by: Andreas Hoffmann
---

# Complete the tool projection of the dispatcher

## Goal

Every verb the `/macro` dispatcher accepts has a tool, except the ones whose audience is not the model, so an agent validates a macro, pauses a run, and resumes a paused or stopped run without leaving the tool surface. A drift guard fails when a dispatcher verb gains no tool and is not on the named exception list.

## Context

- `src/command.ts` dispatches the `AUTHORING` verbs (`new`, `show`, `validate`, `specs`, `update`) and the `RUN_VERBS` (`run`, `status`, `list`, `pause`, `stop`, `resume`, `answer`, `logs`, `stats`, `registry`).
- `src/tool.ts`'s `macroTools` covers the authoring verbs through `macro_specs`, `macro_show`, and `macro_create`, and the run verbs through `macro_run`, `macro_status`, `macro_runs`, `macro_logs`, `macro_stats`, `macro_stop`, `macro_answer`, and `macro_registry`.
- Three dispatcher verbs have no tool: `validate`, `pause`, and `resume`. The archived tool-surface task recorded the `pause` and `resume` exclusion on the reasoning that the run tools already start, observe, stop, and answer a run; that reasoning omits both verbs that restore a run, and a stopped run stays inert until `resume` takes ownership.
- `update` returns a `prompt` delivery that hands an edit to the agent, and `macro_return` is a child-session mailbox contract, so those two stay asymmetric by design.
- Observed in real use: a session with the macro tools available ran `macro validate` through the shell because no tool exists; and 14 `macro_stop` calls across nine sessions had no `macro_resume` to reach, with no attempt to call one because the tool was absent from the catalog.

## Approach

Add `macro_validate`, `macro_pause`, and `macro_resume` to `macroTools` as thin delegates to the dispatcher, the way the existing command-mirroring tools delegate through `executeCommand`. Each takes the same arguments as its verb and returns its text. Adding the three entries also extends `test/ticker.test.ts`'s `expectedTools` list in "the command is registered once, disposed, and registered again": `macro_validate` after `macro_create`, and `macro_pause` then `macro_resume` after `macro_stop`, so the list stays in `macroTools` order and the test's `toEqual` and doubled-length assertions hold.

Rewrite the tool-surface exclusion in the README's tool section so it names both accepted asymmetries with the ground that admits each: `update`, whose audience is not the model, and `list`, whose capability the run-list tool carries. State the gap rule as a verb with no tool of its own and no carrying tool being a gap rather than a design choice, so `list` is a tool-name asymmetry rather than an exclusion. Add one row per new tool to the README's `### Tools` table, naming its inputs and answer in the table's existing style, so the documented set matches the shipped set.

Add a drift guard to `test/tool.test.ts` that reads `AUTHORING` and `RUN_VERBS` from `src/command.ts`, maps each verb to its tool, and asserts a tool exists for every member outside a named exception set. The exception set holds `update`, whose delivery is a prompt, and `list`, whose capability the run-list tool carries: `macro_runs` before [the run-list consolidation task](macro-loop_run-list-consolidation.md) lands and `macro_registry` after it, so the guard passes in either order. Export `AUTHORING` and `RUN_VERBS` from `src/command.ts`, and write the guard as a function that takes the verb sets and the tool names as parameters, so the test can pass it a synthetic set; the production call passes the exported sets, so a verb added to the dispatcher reaches the guard.

**Out of scope:** a tool for `update`, whose delivery is an agent prompt; a tool that edits a macro's source, since the agent's own edit tools do it once `macro_show` names the file; and the dry-run preview, owned by [the dry-run task](macro-loop_dry-run-preview.md).

## Acceptance

- `macro_validate` returns `valid` for a shipped macro and a line-numbered error for a broken one, proven one row per case in `test/tool.test.ts`.
- `macro_pause` writes the pause control, proven by asserting the control file after the call.
- `macro_resume` resumes a paused run, proven by a test that pauses a running run through `macro_pause`, ticks, asserts the state reports `paused` and the pause control is consumed, then resumes through `macro_resume` and asserts the state reports `running`.
- `macro_resume` adopts a stopped run, proven by a test that stops a running run through `macro_stop`, ticks, asserts the state reports `stopped` and no step is left `dispatched`, then resumes through `macro_resume` and asserts the state reports `running` with no step left `abandoned`.
- The drift guard fails when a dispatcher verb outside the exception set has no tool, proven two ways in `test/tool.test.ts`: a fixture that drops a tool and asserts the failure, and a synthetic verb set carrying one verb absent from `macroTools` that the guard reports by name.
- The README tool section names only `update` and the run-list-carried `list` as asymmetric, proven by asserting the section text.
- The README `### Tools` table lists a row for every tool `macroTools` registers, proven by a test that extracts the table's tool names and asserts they equal the names `macroTools` returns.
- Each new tool returns its refusal as content rather than throwing, proven one row per tool.
- `test/ticker.test.ts`'s tool-registration test passes with the three new names at the positions Approach states, proven by `bun test test/ticker.test.ts`.
