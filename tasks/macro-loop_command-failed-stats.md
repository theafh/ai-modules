---
description: "Include a preflight command_failed event in the command stats row so a run whose only command fails preflight still reports durations."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Include preflight command failures in stats

## Goal

A command that fails before spawn registers a `command` row in `macro stats` and the flyout summary, with the failure counted and its duration or error visible.

## Context

- `src/stats.ts` `aggregateStats` touches the `command` verb only on `command_start`, `command_result`, or `bound_overrun`.
- A preflight validation failure or synchronous spawn failure logs only `command_failed`, so no `command` row is created; a run whose only command fails preflight prints no step durations.
- The README stats section says stats shows a `command` row from these events, including `command_failed`.

## Approach

1. Include `command_failed` events in `aggregateStats` so the command verb gets a row with a count and duration or error detail.
2. Keep the existing rows for successful commands and bound overruns.
3. Add a stats test in `test/stats.test.ts` with a preflight-failed command and one with a successful command.

## Acceptance

- A test runs a command that fails preflight with no `command_start` event and asserts `macro stats` reports a `command` row with a failure count.
- A test confirms a successful command row is unchanged.
- The package tests and type check pass.
