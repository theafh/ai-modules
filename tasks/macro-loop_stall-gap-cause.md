---
description: "Record tick in-flight or slow diagnostics on stall_gap events so the cause of a long tick gap is identifiable."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Record the cause of a stall gap

## Goal

A `stall_gap` log event records whether a tick was in flight or slow during the gap, so the runtime can distinguish a busy tick from a host stall or sleep.

## Context

- `src/tick.ts` logs `stall_gap` with `gapMs` and the affected steps only.
- In `run-20261220224439-6e8721` and `run-20261221191210-07f697`, tick gaps exceeded the stale threshold while the host was streaming child messages; the runtime correctly excluded the gaps from step bounds, but the artifacts do not record whether a tick was in flight or slow.
- The bound-pause exclusion is correct and stays unchanged.

## Approach

1. Track tick-in-flight state and the last tick's duration, and add fields to the `stall_gap` event (for example `tickInFlight`, `lastTickDurationMs`, or `busy`) that distinguish an in-flight tick from a slow tick or a suspended host.
2. Keep the existing `gapMs` and `steps` fields and the bound-pause banking behavior.
3. Add a test in `test/ticker.test.ts` or `test/bound-overrun.test.ts` that produces a stall gap and asserts the diagnostic fields.

## Acceptance

- A test simulates a long tick or an in-flight tick across the stale threshold and asserts the `stall_gap` event carries diagnostic fields that distinguish in-flight from slow or suspended.
- Existing bound-pause tests pass.
- The package tests and type check pass.
