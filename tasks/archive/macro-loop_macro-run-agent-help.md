---
description: "Name valid agent values or their discovery path in macro_help and the macro_run tool description."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T03:52:13Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Document valid macro_run agent values

## Goal

`macro_help` and the `macro_run` tool description tell a caller which `agent` values are valid or how to discover them, so a caller does not have to copy one from a prior run.

## Context

- `src/tool.ts` requires an `agent` argument on `macro_run`; `src/help.ts` mentions the agent only once without listing values or a discovery path.
- `src/run.ts` refuses an unknown agent with `unknown agent '<name>' (pass --agent with a configured agent name)` through `deps.agentExists`, which `src/index.ts` wires to the host `ctx.agent.get({ agentID: name })`. No shipped `macro_*` surface names the valid host agents: `macro_registry` reports only the agent of existing runs, so a caller had to copy one from a prior run.

## Approach

1. State the discovery path — the harness agent list (the host's configured agent ids, which the plugin validates through `ctx.agent.get`) — in `macro_help` and the `macro_run` tool description.
2. Keep the existing validation behavior.
3. Update help-text tests in `test/help-text.test.ts` or `test/help-reference.test.ts`.

## Acceptance

- A test over `renderHelp()` asserts the `macro_help` output names the discovery path for valid `agent` values that `## Approach` settles on, without pinning a list of host-configured agent names.
- A test over the `macroTools` `macro_run` description asserts it names that same discovery path.
- The package tests and type check pass.
