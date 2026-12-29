---
description: "Classify provider API-key binding errors as non-retryable run_backoff in macro-loop's error policy instead of burning step retries and skipping the step."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-29T11:34:09Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Back off on a provider API-key binding error

## Goal

`ROWS` in `harness-plugins/opencode_v2/macro-loop/src/error-policy.ts` matches provider API-key binding errors such as "This API key is currently in use from another IP address" with response `run_backoff` and `retryable: false`, so a run backs off and waits for the key to free instead of spending its retry cap and skipping an implemented task.

## Context

- `ROWS` currently matches provider circuit open, no slot within, context-limit, tool aborted, CHARTER protected, No tool named, and agent missing key; none matches a provider API-key binding message, so `classify` returns `policy`.
- In run `run-20261223223759-fde32a`, step `s5@w129.r2` attempts 2-3 failed with "This API key is currently in use from another IP address. Free again from 2026-12-26 11:33 (Europe/Berlin)…"; `classify` returned `policy`, `retry(2) skip` spent the retries, and the step skipped at 10:31:03.492Z about two minutes before the stated 10:33Z free time. Work item `w129` was abandoned with acceptance item 4 unverified and `tasks/gateway_audit-signals-shared-test-process.md` left at `implemented`.
- The archived `macro-loop_error-policy-and-backoff.md` established the classification table; no row covers provider API-key binding.
- The provider queue and circuit-open rows use `run_backoff` with `retryable: false`; this failure is the same run-level provider wait.

## Approach

1. Add a `ROWS` entry matching the observed provider API-key binding wording (for example `/API key is currently in use/i`) with `response: "run_backoff"` and `retryable: false`, placed before the catch-all policy fallback.
2. Add a test in `test/error-policy.test.ts` asserting the observed message classifies to `run_backoff` with `retryable: false`, and that an ordinary unknown failure still classifies to `policy`.
3. On the `run_backoff` branch of `applyFailure` in `src/tick.ts` (beside `state.providerBackoffCount += 1`), add no counting change of its own: the counting rule is owned by [the run-backoff consecutive-errors task](macro-loop_run-backoff-consecutive-errors.md), which lands first or with this task and skips `countFailure` for `run_backoff` and `recover_fresh`, so a provider wait does not accumulate `consecutive_errors` toward the default budget of 3 and pause the run with `stopReason: "budget"` before the key frees. [The run-backoff log-event task](../macro-loop_run-backoff-log-event.md) adds the log entry on the same branch; keep each other's counting and log changes.
4. Add or extend a step test showing the classified failure sets `backoffUntil` and does not consume step retries or skip, and that three consecutive failures with the message keep `run.status` `running` and re-dispatch the step past `backoffUntil` with no `budget` pause, with the consecutive-errors task's counting rule in place.

## Acceptance

- `classify` returns `{ response: "run_backoff", retryable: false }` for the observed "This API key is currently in use from another IP address" message.
- A step failure with that message backs off instead of retrying or skipping; existing error-policy tests stay green.
- Three consecutive step failures with the observed message keep `run.status` `running` and re-dispatch the step past `backoffUntil`, with no `budget` pause and no skipped step.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
