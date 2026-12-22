---
description: "Carry the child's idle error text into error-policy classification so run_backoff patterns still match on lost returns."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Classify a lost return with the child's idle error text

## Goal

A child that goes idle with an error text still reaches the error-policy classifier, so a `run_backoff` pattern such as `no slot within` triggers its backoff policy instead of falling through to retry, skip, or stop.

## Context

- `src/tick.ts` `failMissingReturn` overwrites `record.summary` with an outcome-only message, and `ChildState` carries no child idle error text.
- `src/error-policy.ts` classifies by the step's summary text; its `/no slot within/i` `run_backoff` row cannot match the generic summary.
- `applyFailure` therefore classifies the generic message and falls through to the ordinary policy.

## Approach

1. Capture the child's idle error text in the liveness or child-state read and pass it to error-policy classification when a lost return fails the step.
2. Keep `record.summary` as the user-facing message while the classifier receives the child error text (or both).
3. Add tests in `test/error-policy.test.ts` or `test/state-machine.test.ts` covering an idle child whose error text matches the `run_backoff` row.

## Acceptance

- A test fails a step through the lost-return path with a child idle error text matching the `run_backoff` pattern and asserts the `run_backoff` policy runs rather than retry, skip, or stop.
- A test with no child error text keeps the existing generic classification path.
- The package tests and type check pass.
