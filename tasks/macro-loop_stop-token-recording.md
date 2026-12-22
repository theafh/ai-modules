---
description: "Record measured tokens on the step record in the operator stop, command stop, and dispatch-failure paths."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Record tokens on stop and dispatch-failure paths

## Goal

Every path that measures and logs a step's tokens also stores the value on the step record, so `state.steps[...].tokens` matches the logged stop or failure figure.

## Context

- The operator stop branch in `src/tick.ts` measures `reading.tokens`, counts the attempt via `countAttempt`, sets the record to `abandoned`, and logs tokens and source, but never assigns `record.tokens`.
- The command stop branch and `handleDispatchError` also log tokens without assigning `record.tokens`.
- `record.tokens` is assigned only in `acceptReturn` and `failMissingReturn`, so a stopped step keeps a stale value.

## Approach

1. Assign `record.tokens = reading.tokens` (and the token source where the record carries one) in the operator stop, command stop, and dispatch-failure branches.
2. Keep `countAttempt` once per session so `spentTokens` is not double-counted.
3. Add tests in `test/state-machine.test.ts` and `test/command-tick.test.ts` asserting the stored value equals the logged figure.

## Acceptance

- A test stops a dispatched step through the operator stop path and asserts the step record's `tokens` equals the logged stop `tokens`.
- Tests for a stopped command step and a dispatch failure assert the same equality.
- A test asserts `spentTokens` counts each session once across these paths.
- The package tests and type check pass.
