---
description: "Record measured tokens on the step record in the operator stop, command stop, and dispatch-failure paths."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T13:49:56Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Record tokens on stop and dispatch-failure paths

## Goal

Every path that measures and logs a step's tokens also stores the value on the step record, so `state.steps[...].tokens` matches the logged stop or failure figure.

## Context

- The operator stop branch in `src/tick.ts` measures `reading.tokens`, counts the attempt via `countAttempt`, sets the record to `abandoned`, and logs tokens and source, but never assigns `record.tokens`.
- The command stop branch and `handleDispatchError` also log tokens without assigning `record.tokens`.
- `record.tokens` is assigned only in `acceptReturn` and `failMissingReturn`, so a stopped step keeps a stale value.

## Approach

1. Assign `record.tokens` on each in-scope branch to the value that branch logs: `reading.tokens` in the operator stop branch (`verb === "stop"`, non-command path) and the dispatch-failure branch (`handleDispatchError`); `0` in both command-stop branches — the operator stop command branch (`verb === "stop"`, `stopInstance?.verb === "command"`) and the policy stop command branch in `abandonDispatched` — matching the `tokens: 0` each logs; and `overrunTokens` on both `bound_overrun` paths of `src/tick.ts` — the retry branch (`record.retries < 1`) and the terminal-failure branch — matching the logged `bound_overrun` `tokens`. `StepRecord` in `src/state.ts` carries only `tokens?: number` and no token-source field, so the token source stays on the log event and no token-source field is added to the record. The `fold_resolver_failed` and `fold_resolver_resolved` logs carry the resolver child's own `resolver.tokens`, already stored on the resolver record, not the step's measured tokens, so they stay out of scope for `record.tokens`. The `post_stop_resume` log in `guardResumedSession` (`src/abandoned.ts`) measures `deps.spawner.usage({ sessionID })` and logs `tokens` keyed to `step: owner.step`, so it is in scope too: append the `post_stop_resume` log first, then re-read the run state with `readState(owner.runDir)`, assign `fresh.steps[owner.step].tokens = tokens` on that freshly read state, and persist it with `writeState(owner.runDir, fresh)`, skipping the write when `readState` returns null or that step record is absent, so a failed write — which `writeJsonAtomic` rethrows into the prompt hook's catch (`src/index.ts` prompt hook) — loses only the stored token and never the log line the guard exists to emit. The guard runs from the `prompt` hook outside the ticker's single-flight gate, and `writeState` replaces the whole `RunState` (`src/state.ts`), so writing the `owner.state` snapshot `findAbandonedSession` captured before the `spawner.state`, `spawner.interrupt`, and `spawner.usage` awaits would clobber any concurrent ticker, service, hot-swap, or second-guard write made in that interval; the re-read closes that window because `readState`, the field assignment, and `writeState` are synchronous with no `await` between them, so no other in-process writer can interleave. The write changes only the step record's `tokens` field in the state it re-read and keeps the status and every other field that re-read returned; this amends the `guardResumedSession` doc comment's "leaves the run exactly as it found it" sentence and the `test/ticker.test.ts` comment that the guard rewrites no state to record this task as that decision, while the `findAbandonedSession` no-write test stays as it is because that scan still performs no write.
2. Keep `countAttempt` once per session so `spentTokens` is not double-counted.
3. Add tests in `test/state-machine.test.ts`, `test/command-tick.test.ts`, and `test/ticker.test.ts` (for the guard's `post_stop_resume` path) asserting the stored value equals the logged figure.

**Out of scope:** The policy-stop non-command branch in `abandonDispatched` and the early `run_backoff`/`recover_fresh` returns in `handleDispatchError` measure and count session usage but log no `tokens` figure; the Goal's "measures and logs a step's tokens" condition does not reach them, so leave their logging and `record.tokens` unchanged, and add no logged tokens field to the policy stop.

## Acceptance

- A test stops a dispatched step through the operator stop path and asserts the step record's `tokens` equals the logged stop `tokens`.
- Tests for a stopped command step and a dispatch failure assert the same equality.
- Tests for the bound-overrun retry and terminal-failure paths assert the step record's `tokens` equals the logged `bound_overrun` `tokens`.
- A test asserts the step record's `tokens` equals the logged `post_stop_resume` `tokens`.
- A test asserts `spentTokens` counts each session once across these paths.
- The package tests and type check pass.
