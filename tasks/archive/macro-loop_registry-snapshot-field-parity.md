---
description: "Close macro-loop output field gaps: structured JSON for status/registry tools, currentStep.status in detail, status/stopReason in search, and resolver sessionID/summary in snapshot."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-29T04:02:51Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Close macro-loop output field parity gaps

## Goal

Macro-loop's read surfaces expose the fields they already carry: `macro_status` and `macro_registry` tools can return structured JSON matching the CLI's `--json`, `formatRegistryDetail` renders `currentStep.status`, registry search matches `status` and `stopReason`, and `formatSnapshot` renders the resolver `sessionID` and `summary` its view already carries.

## Context

- `macro_status` in `src/tool.ts` renders its text through `viaCommand` (the `status` handler in `src/command.ts`, which has no `--json` flag), while `macro_registry` calls `ctx.service.registry(...)` and `formatRegistryReport(report)` directly; neither tool exposes structured JSON, while the CLI `--json` output lives in `src/cli.ts`'s `status` and `registry` cases.
- `formatRegistryDetail` in `src/registry.ts` prints the current step's id, verb, attempts, elapsed, and bound but omits `currentStep.status`, which the registry entry carries.
- `matchesSearch` in `src/registry.ts` searches repoRoot, repo, specPath, specName, runId, agent, and currentWorkItem, but not `status` or `stopReason`.
- `formatSnapshot` in `src/snapshot.ts` prints resolver step, lane, status, outcome, commits, and tokens but drops the `sessionID` and `summary` that `resolverView` already carries.
- Archived `macro-loop_run-registry.md` built the registry and `macro-loop_flyout-stats-and-hint-rendering.md` adjusted the summary line; neither covers these field omissions.

## Approach

1. Add a `json` boolean input to `macro_status` and `macro_registry`; when `json: true`, each tool returns the report the CLI `--json` prints as JSON text (`JSON.stringify(report, null, 2)`) in its tool content, matching `MacroTool.execute`'s `Promise<string>` return and the `{ content }` wrapper in `src/index.ts`; when omitted or false, the tool returns its text output, which stays the default mode and gains the fields from steps 2–3.
2. Render `currentStep.status` in `formatRegistryDetail` and include `status` and `stopReason` in `matchesSearch`.
3. Render resolver `sessionID` and `summary` in `formatSnapshot`, matching the fields `resolverView` carries: append `session <sessionID>` when `sessionID` is present and `summary <text>` when `summary` is present, collapsing whitespace runs in the summary to single spaces and truncating it to the first 80 characters followed by `…` when longer, and omitting each token when its field is absent.
4. Add tests for the tool JSON output, detail status line, search by status and stopReason, and resolver session/summary rendering.

## Acceptance

- `macro_status` and `macro_registry` tools accept a `json` boolean input and, when `json: true`, return the CLI `--json` report as JSON text content serialized as the CLI `--json` prints it; when `json` is omitted or false they return their text output, the default mode, which carries the detail and snapshot fields from the next two bullets and is otherwise unchanged.
- Registry detail prints the current step's status; registry search finds an entry by its `status` and by its `stopReason`.
- `formatSnapshot` includes each resolver's `sessionID` when present and its `summary` when present, rendered on one line with whitespace runs collapsed to single spaces and truncated to the first 80 characters plus `…` when longer; each token is omitted when its field is absent.
- New tests prove each behaviour above: the tool JSON output, the `formatRegistryDetail` status line, `matchesSearch` by `status` and by `stopReason`, and `formatSnapshot`'s resolver `sessionID`/`summary` rendering (including a multi-line summary collapsed to one line, a summary over 80 characters truncated with `…`, and absent `sessionID`/`summary` tokens omitted); these tests fail on the pre-change tree and pass after the change.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
