---
description: "Add the missing validate, pause, and resume tools and a drift guard that fails when a dispatcher verb outside the named exceptions has no tool."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-09T11:35:40Z
updated: 2026-12-10T03:33:44Z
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
- Two dispatcher verbs stay asymmetric by design: `update` returns a `prompt` delivery that hands an edit to the agent, and `list` has no tool of its own because `macro_runs` carries its capability. `macro_return` is a tool with no dispatcher verb behind it, so it is not a member of that pair.
- Observed in real use: a session with the macro tools available ran `macro validate` through the shell because no tool exists; and 14 `macro_stop` calls across nine sessions had no `macro_resume` to reach, with no attempt to call one because the tool was absent from the catalog.

## Approach

Add `macro_validate`, `macro_pause`, and `macro_resume` to `macroTools` as thin delegates: `macro_pause` and `macro_resume` delegate to the dispatcher through `executeCommand`, the way the existing command-mirroring tools do, and `macro_validate` calls `resolveMacro`, `readMacro`, and `validate` directly like `macro_show`, so a macro path containing a space validates as it shows. Extend `src/tool.ts`'s header sentence to name `validate` among the verbs that call the same handlers directly. Each takes the same arguments as its verb and returns its text. `macro_pause` and `macro_resume` each declare `repo` as an optional string and pass it to `executeCommand` through `viaCommand`'s repo option, the way the other command-mirroring run tools do, so the repository-scoped run set stays whole when they ship. Adding the three entries also extends `test/ticker.test.ts`'s `expectedTools` list in "the command is registered once, disposed, and registered again": `macro_validate` after `macro_create`, and `macro_pause` then `macro_resume` after `macro_stop`, so the list stays in `macroTools` order and the test's `toEqual` and doubled-length assertions hold. Add `macro_pause` and `macro_resume` to `test/tool.test.ts`'s `REPO_SCOPED_RUN_TOOLS` and `RUN_BY_ID_TOOLS` with a drive row for each in the second-repository test, so the cross-repository suite reaches the two new tools in the same change.

Rewrite the README tool section's exclusion sentence ("Updating a macro stays the agent's own file edit, guided by `macro_show`.") in place so it names the asymmetric pair `## Context` states, carrying the grounds recorded there, and leave the `macro_return` exception sentence in the tool intro as the delivery note it is. State the gap rule as a verb with no tool of its own and no carrying tool being a gap rather than a design choice, so `list` is a tool-name asymmetry rather than an exclusion. Add one row per new tool to the README's `### Tools` table, naming its inputs and answer in the table's existing style, so the documented set matches the shipped set.

Add a drift guard to `test/tool.test.ts` that reads `AUTHORING` and `RUN_VERBS` from `src/command.ts`, maps each verb to its tool through one explicit mapping table, and asserts a tool exists for every member outside a named exception set. The table holds the dispatcher's one irregular mapping, `new → macro_create`, and derives every other checked verb as `macro_<verb>`; the two exception-set verbs in the next sentence never reach that derivation. The exception set holds `update`, whose delivery is a prompt, and `list`, whose capability the run-list tool carries: `macro_runs` before [the run-list consolidation task](macro-loop_run-list-consolidation.md) lands and `macro_registry` after it, so the guard passes in either order. Export `AUTHORING` and `RUN_VERBS` from `src/command.ts`, and write the guard as a function that takes the verb sets and the tool names as parameters, so the test can pass it a synthetic set; the production call passes the exported sets, so a verb added to the dispatcher reaches the guard.

**Out of scope:** a tool for `update`, whose delivery is an agent prompt; a tool that edits a macro's source, since the agent's own edit tools do it once `macro_show` names the file; and the dry-run preview, owned by [the dry-run task](archive/macro-loop_dry-run-preview.md).

## Acceptance

- `macro_validate` returns `valid` for a shipped macro and a line-numbered error for a broken one, proven one row per case in `test/tool.test.ts`.
- `macro_validate` validates a macro path containing a space, proven by a row in `test/tool.test.ts` that writes a macro under a `with space` directory and asserts `macro_validate` answers `valid` for that path.
- `macro_pause` writes the pause control, proven by asserting the control file after the call.
- `macro_resume` resumes a paused run, proven by a test that pauses a running run through `macro_pause`, ticks, asserts the state reports `paused` and the pause control is consumed, then resumes through `macro_resume` and asserts the state reports `running`.
- `macro_pause` and `macro_resume` declare `repo` as an optional string and act on the run it names, proven in `test/tool.test.ts` one row per tool: each declares `input.properties.repo`, `macro_pause` with `repo` set to a second temporary repository writes that run's pause control under it, and `macro_resume` with `repo` set resumes a paused run in that repository and reports `running`.
- `macro_resume` adopts a stopped run, proven by a test that stops a running run through `macro_stop`, ticks, asserts the state reports `stopped` and no step is left `dispatched`, then resumes through `macro_resume` and asserts the state reports `running` with no step left `abandoned`.
- The drift guard fails when a dispatcher verb outside the exception set has no tool, proven three ways in `test/tool.test.ts`: a fixture that drops a tool and asserts the failure, a synthetic verb set carrying one verb absent from `macroTools` that the guard reports by name, and the mapping check — the production call over the exported sets reporting no gap, plus a synthetic `new`-only verb set that reports no gap with `macro_create` as its only tool and reports `new` as a gap without it, which proves `new` maps to `macro_create` and is not excused.
- The README tool section names only `update` and the run-list-carried `list` as asymmetric, proven by asserting the section text.
- The README `### Tools` table lists a row for every tool `macroTools` registers, proven by a test that extracts the table's tool names and asserts they equal the names `macroTools` returns.
- Each new tool returns its refusal as content rather than throwing, proven one row per tool.
- `test/ticker.test.ts`'s tool-registration test passes with the three new names at the positions Approach states, proven by `bun test test/ticker.test.ts`.
