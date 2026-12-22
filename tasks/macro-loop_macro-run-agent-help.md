---
description: "Name valid agent values or their discovery path in macro_help and the macro_run tool description."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Document valid macro_run agent values

## Goal

`macro_help` and the `macro_run` tool description tell a caller which `agent` values are valid or how to discover them, so a caller does not have to copy one from a prior run.

## Context

- `src/tool.ts` requires an `agent` argument on `macro_run`; `src/help.ts` mentions the agent only once without listing values or a discovery path.
- `src/run.ts` validates the agent; a control session had to query `macro_registry` and copy `general` from a prior run.

## Approach

1. State the valid agent values or the discovery path (for example the registry output or the harness agent list) in `macro_help` and the `macro_run` tool description.
2. Keep the existing validation behavior.
3. Update help-text tests in `test/help-text.test.ts` or `test/help-reference.test.ts`.

## Acceptance

- A test asserts the `macro_help` output names valid agent values or the command or surface that lists them.
- A test asserts the `macro_run` tool description carries the same information.
- The package tests and type check pass.
