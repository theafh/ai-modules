---
description: "Add the missing validate, pause, and resume tools and a drift guard that fails when a dispatcher verb outside the named exceptions has no tool."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-09T11:35:40Z
updated: 2026-12-09T12:23:43Z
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

Add `macro_validate`, `macro_pause`, and `macro_resume` to `macroTools` as thin delegates to the dispatcher, the way the existing command-mirroring tools delegate through `executeCommand`. Each takes the same arguments as its verb and returns its text.

Rewrite the tool-surface exclusion in the README's tool section so it names only the verbs whose audience is not the model, and states that a run verb without a tool is a gap rather than a design choice.

Add a drift guard to `test/tool.test.ts` that reads `AUTHORING` and `RUN_VERBS` from `src/command.ts`, maps each verb to its tool, and asserts a tool exists for every member outside a named exception set. The exception set holds `update`, whose delivery is a prompt, and `list`, whose capability the run-list tool carries: `macro_runs` before [the run-list consolidation task](macro-loop_run-list-consolidation.md) lands and `macro_registry` after it, so the guard passes in either order.

**Out of scope:** a tool for `update`, whose delivery is an agent prompt; a tool that edits a macro's source, since the agent's own edit tools do it once `macro_show` names the file; and the dry-run preview, owned by [the dry-run task](macro-loop_dry-run-preview.md).

## Acceptance

- `macro_validate` returns `valid` for a shipped macro and a line-numbered error for a broken one, proven one row per case in `test/tool.test.ts`.
- `macro_pause` writes the pause control, proven by asserting the control file after the call.
- `macro_resume` resumes a paused run, proven by a test that pauses a run and resumes it.
- `macro_resume` adopts a stopped run, proven by a test that stops a run and resumes it.
- The drift guard fails when a dispatcher verb outside the exception set has no tool, proven by a fixture that drops a tool and asserts the failure.
- The README tool section names only `update` and the run-list-carried `list` as asymmetric, proven by asserting the section text.
- Each new tool returns its refusal as content rather than throwing, proven one row per tool.
