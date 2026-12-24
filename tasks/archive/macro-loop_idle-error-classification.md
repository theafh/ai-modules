---
description: "Carry the child's idle error text into error-policy classification so run_backoff patterns still match on lost returns."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T02:20:50Z
status: finished
implemented-by: Andreas Hoffmann
design-extended: false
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

1. This task ships after `tasks/archive/macro-loop_background-shell-liveness.md` (ready): keep the single `ctx.session.context({ sessionID })` read that task adds in `src/index.ts` `state()` — caught once in its own `try`/`catch`, separate from the closure's outer `try` — and feed that one history to both the dependency task's background mapping and the pure idle-error selector in item 3, so `state()` issues no second history read. The selector takes the latest `type: "idle"` message's `error?.message` (a `SessionMessageIdle` carries an optional `SessionStructuredError` with a `message` field), so a rejecting history read yields a null error text while the rest of `ChildState` stands; carry it as a new nullable error-text field on `ChildState` in `src/deps.ts`, and pass it to error-policy classification when a lost return fails the step. Update the `## An idle child is a lost return` wiki section only after that task's rewrite lands. `hasLiveDescendant` in `src/liveness.ts` is not the source: it returns `boolean | null` and its `SessionSummary` carries no error text.
2. Store the child's idle error text on the failed record as its single classifier input, keeping `record.summary` as the user-facing message; both `applyFailure` and `firstOwedBlockingIndex` classify a failed record from that stored input, which falls back to `record.summary` when the failure captured no child error text. Clear the stored classifier input wherever a record starts a new attempt or replaces its classification summary: beside `record.summary = undefined` in `runCommand` and `dispatch` in `src/tick.ts`, beside `record.summary = message` in `handleDispatchError`, beside `record.summary = returned.summary` in `acceptReturn`, and in `resetStoppedRecord` in `src/state.ts`, so a lost-return error text never carries into a later attempt's classification, including a dispatch-time failure or an adopted late failed return.
3. Factor the idle-error selection out of `state()` into a pure exported helper `childIdleError(history)` in a new `src/child-state.ts`: given the history that item 1's single `ctx.session.context({ sessionID })` read returned, it returns the latest `type: "idle"` message's `error?.message`, or null when no idle message is present or the latest idle message carries no error; `state()` in `src/index.ts` calls it with that one read's history, issues no further history read, and passes null history on a rejected read. Add the idle-error selection tests, the rejecting-read null case, and the `run_backoff` classification tests in `test/error-policy.test.ts` and `test/state-machine.test.ts` importing `../src/child-state.js` and `../src/deps.js` (never `../src/index.js`, which `test/seam.test.ts` forbids in `DETERMINISTIC`); any test that drives the plugin entry's `state()` through a setup fake goes in an `EXEMPT` file such as `test/ticker.test.ts` (already listed), and a new test file importing `../src/index.js` adds itself to `EXEMPT` in the same change. Also extract the `ChildState` mapping that `state()` in `src/index.ts` builds into a pure exported helper `childStateFrom(...)` in `src/child-state.ts` (taking the session context history and the other inputs the mapping reads), and have `state()` call it, so a deterministic test can drive the mapping directly without reaching the setup closure.

## Acceptance

- A test fails a step through the lost-return path with a child idle error text matching the `run_backoff` pattern and asserts the `run_backoff` policy runs rather than retry, skip, or stop.
- A test with no child error text keeps the existing generic classification path.
- A test fails a retried record through a non-lost-return failure after a lost-return-with-error failure and asserts the second failure classifies from its own summary rather than the stale idle error text.
- A test fails a retried record through a dispatch-time failure and another through an adopted late failed return after a lost-return-with-error failure, and asserts each second failure classifies from its own summary rather than the stale idle error text.
- A test drives the exported `childStateFrom(...)` mapping over a `ctx.session.context` history containing a `SessionMessageIdle` carrying `error.message`, and asserts the returned `ChildState` error-text field equals that message.
- A test passes a null history to `childStateFrom(...)` (the value a rejecting `ctx.session.context` read yields) and asserts it still returns the other `ChildState` fields with a null error text.
- The package tests and type check pass.
- `wiki/concepts/macro-loop-bounds-and-retry-budget.md`'s `## An idle child is a lost return` section is updated in place: the sentence enumerating `ChildState`'s fields (currently `outcome`, `idleAt`/`busyAt`, the background flags, and `liveDescendant`) names the new error-text field, and the paragraph beginning "The failure path is the ordinary one" states that a lost-return failure classifies from the child's idle error text when present and falls back to the generic summary otherwise; the page's `updated:` frontmatter date is bumped and an entry is recorded in `wiki/log.md`.
