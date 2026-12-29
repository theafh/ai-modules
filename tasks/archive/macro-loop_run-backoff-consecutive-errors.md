---
description: "Stop a settle-path run_backoff or recover_fresh from consuming macro-loop's consecutive_errors budget, matching the dispatch path."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-29T10:33:44Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Do not count a settle-path provider backoff toward consecutive_errors

## Goal

`applyFailure` in `harness-plugins/opencode_v2/macro-loop/src/tick.ts` classifies a failed return before counting it and skips `countFailure` for `run_backoff` and `recover_fresh`, so provider queue backpressure stays a run-level wait bounded by the 30-minute backoff ceiling instead of pausing the run at the consecutive_errors budget.

## Context

- `applyFailure` computes `classify(record.classifierInput ?? message)` and then calls `state.consumed = countFailure(state.consumed)` before any response branch, so its `run_backoff` branch increments `state.providerBackoffCount` and sets `backoffUntil` while the failure still counted; `handleDispatchError` does not count a failure for `run_backoff` or `recover_fresh`.
- In run `run-20261226225828-40fcce`, attempts 2-4 of `s5@w2.r1` each ended `return_missing` with "request-concurrency-queue: no slot within 240s…"; `providerBackoffCount` reached 3 and `consecutive_errors` reached 3/3, pausing the run at 02:28:25.102Z.
- The 2026-12-27 review recorded a fork on whether provider backoff should count toward `consecutive_errors` (options neither, both, settle-only; preferred neither). This task takes the dispatch-path parity option: neither path counts `run_backoff` or `recover_fresh`.
- Archived `macro-loop_error-policy-and-backoff.md` and `macro-loop_bound-clock-stall-gap.md` established the policy and backoff ceiling.

## Approach

1. In `applyFailure`, keep the existing `classify(record.classifierInput ?? message)` ahead of counting and keep `state.consumed = countFailure(state.consumed)` in place ahead of the `record.foldStatus === "failed"` branch, but skip that count only when `record.foldStatus !== "failed"` and `classification.response` is `run_backoff` or `recover_fresh`. Every fold failure still counts regardless of classification, since the fold branch's `skip`, `escalate`, and `default` cases all return inside it, and a non-fold failure counts unless it classifies as `run_backoff` or `recover_fresh`, matching `handleDispatchError`. Coordinate with [the run-backoff log-event task](../macro-loop_run-backoff-log-event.md), which edits the same `applyFailure` `run_backoff` branch to append a log entry, and with [the API-key binding error task](../macro-loop_error-policy-api-key-binding.md), which classifies provider API-key binding errors as `run_backoff` and relies on this task's counting rule; keep each other's log and counting changes.
2. Keep counting ordinary failures, retries, skips, escalations, and fold failures as today; keep `providerBackoffCount` and `backoffUntil` behavior unchanged.
3. Add tests in `test/error-policy.test.ts` or the state-machine/ticker suites proving a settle-path `run_backoff` and `recover_fresh` do not increment `consecutiveErrors`, an ordinary failure still does, and the run does not pause at the consecutive_errors budget under repeated provider backoff.

## Acceptance

- A settle-path `run_backoff` failure increments `providerBackoffCount` and sets `backoffUntil` without incrementing `consecutive_errors`; a settle-path `recover_fresh` likewise does not count.
- An ordinary policy failure still increments `consecutive_errors`, and the existing retry/skip/escalate paths keep their current counting.
- A fold failure (`foldStatus === "failed"`) still increments `consecutive_errors` regardless of its classification.
- Repeated provider backoff to the ceiling does not pause the run on the consecutive_errors budget.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
