---
description: "Emit a run_backoff log event from macro-loop's settle path with the step and provider backoff count, matching the dispatch path."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-29T12:15:51Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Log a settle-path run_backoff event

## Goal

`applyFailure` in `harness-plugins/opencode_v2/macro-loop/src/tick.ts` appends a `run_backoff` log entry carrying the step and `state.providerBackoffCount` when it handles a classified provider backoff, so provider waits are visible in `log.jsonl` the same way the dispatch path already records them.

## Context

- `handleDispatchError` logs `{ event: "run_backoff", step: record.id, count: state.providerBackoffCount }`; the `run_backoff` branch of `applyFailure` increments `providerBackoffCount` and sets `record.backoffUntil` but appends no log entry.
- In run `run-20261226225828-40fcce`, `state.json` records `providerBackoffCount: 3` and `backoffUntil` while `log.jsonl` has zero `run_backoff` events.
- The archived `macro-loop_error-policy-and-backoff.md` established the policy and backoff behavior; this is the missing observability line on the settle path.

## Approach

1. Add `appendLog(runDir, { event: "run_backoff", step: record.id, count: state.providerBackoffCount }, now)` in `applyFailure`'s `run_backoff` branch, matching `handleDispatchError`'s fields. Coordinate with [the consecutive-errors backoff task](macro-loop_run-backoff-consecutive-errors.md), which leaves `state.consumed = countFailure(state.consumed)` ahead of the `record.foldStatus === "failed"` branch and skips that count for `run_backoff` and `recover_fresh`, and with [the API-key binding error task](macro-loop_error-policy-api-key-binding.md), which adds a `run_backoff` classification row on the same branch; keep each other's log and counting changes.
2. Add a test asserting the log carries one `run_backoff` event with the step id and count after a settle-path backoff, and that the dispatch path event stays unchanged.

## Acceptance

- A settle-path `run_backoff` writes a `log.jsonl` entry with `event: "run_backoff"`, the failing step id, and the updated `providerBackoffCount`.
- The dispatch-path `run_backoff` event keeps its existing shape, and existing error-policy/state-machine tests pass.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
