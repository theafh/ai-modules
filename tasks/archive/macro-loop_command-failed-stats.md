---
description: "Include a preflight command_failed event in the command stats row so a run whose only command fails preflight still reports durations."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-23T19:50:34Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Include preflight command failures in stats

## Goal

A command that fails before spawn registers a `command` row in `macro stats` and the flyout summary, with the failure counted and its duration or error visible.

## Context

- `src/stats.ts` `aggregateStats` touches the `command` verb only on `command_start`, `command_result`, or `bound_overrun`.
- A preflight validation failure or synchronous spawn failure logs only `command_failed`, so no `command` row is created; a run whose only command fails preflight prints no step durations.
- The README stats section says stats shows a `command` row from these events, including `command_failed`.

## Approach

1. Add a `failed: number` field to `VerbStats` (default `0` in the `row()` helper in `test/stats.test.ts`), populated from `command_failed` events in `aggregateStats` so a verb whose only command fails preflight still gets a `command` row. Because `failCommandAttempt` logs no `durationMs`, keep the latest `command_failed` `reason` string on the row and render it in `formatStats` as a `reason <text>` cell beside a `failed <n>` column.
2. Extend `summaryLine` in `src/stats.ts` so its completed-row filter admits a row with `failed > 0` even when `count === 0` and `p50 === null`, rendering a segment naming the verb and its `failed <n>` count, while a zero-count row carrying only `lost` overruns still renders `NO_STATS` (`—`); update `summaryLine`'s doc comment to state the new admission rule.
3. Keep the existing rows for successful commands and bound overruns.
4. Add a stats test in `test/stats.test.ts` with a preflight-failed command and one with a successful command.

## Acceptance

- A test runs a command that fails preflight with no `command_start` event and asserts `macro stats` reports a `command` row with `failed 1`.
- A test asserts `macro stats` output for a command that fails preflight includes the failure `reason` string.
- A test asserts that a log whose only command fails preflight renders the failed `command` row in the flyout summary (`service.stats().summary` / `summaryLine`) rather than the `—` placeholder.
- A test confirms a successful command row is unchanged.
- The package tests and type check pass.
