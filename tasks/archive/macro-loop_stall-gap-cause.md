---
description: "Record tick in-flight or slow diagnostics on stall_gap events so the cause of a long tick gap is identifiable."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T11:45:55Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Record the cause of a stall gap

## Goal

A `stall_gap` log event records whether a tick was in flight or slow during the gap, so the runtime can distinguish a busy tick from a host stall or sleep.

## Context

- `src/tick.ts` logs `stall_gap` with `gapMs` and the affected steps only.
- In `run-20261220224439-6e8721` and `run-20261221191210-07f697`, tick gaps exceeded the stale threshold while the host was streaming child messages; the runtime correctly excluded the gaps from step bounds, but the artifacts do not record whether a tick was in flight or slow.
- The bound-pause exclusion is correct and stays unchanged.

## Approach

1. Carry the tick-in-flight marker and the last tick's duration on `RunState.run` in `src/state.ts`, beside `lastTickAt`: `tick()` in `src/tick.ts` reads the prior marker and duration in `openStallGap` at tick entry, sets its own marker and persists it early so a crash leaves it set, and records the tick's duration and clears the marker before its final `writeState` beside `state.run.lastTickAt = now`. Because `src/ticker.ts` `tickOne` skips an overlapping tick (`if (inFlight.has(runDir)) return false`) and keeps its in-flight set in memory, invisible to `openStallGap`, a slow tick is inferred from the recorded duration rather than observed concurrently. Add a `gapCause` field to the `stall_gap` event, always present, classified in `openStallGap` when `gapMs` exceeds `STALE_MS` from those two persisted signals: `"in-flight"` when the persisted marker is still set, so the prior tick began and never recorded completion; `"slow"` when the marker is clear and the prior tick's recorded duration exceeds `STALE_MS`; and `"suspended"` when the marker is clear and the prior tick's duration is at or below `STALE_MS` or absent, meaning the runtime did not tick during the gap.
2. Keep the existing `gapMs` and `steps` fields and the bound-pause banking behavior.
3. Add a test beside the existing `stall gap exclusion` suite in `test/state-machine.test.ts` that produces a stall gap and asserts the diagnostic fields.

## Acceptance

- A test produces a `stall_gap` event in each of three scenarios using the suite's `FakeClock` and `writeState`, and asserts the event's `gapCause` field equals the expected value: `"slow"` when the prior tick's recorded duration exceeds `STALE_MS` (produced by advancing the `FakeClock` while that tick is in flight); and `"in-flight"` when the marker is still set as the gap opens — the test drives a real tick whose `FakeChild` `reply` callback reads `readState(runDir)` from inside that tick and asserts the in-flight marker is already persisted there while the tick is in flight, lets the tick return, then re-reads state with `readState`, sets that marker, writes it back with `writeState`, advances the `FakeClock` past `STALE_MS`, and asserts the next tick logs `gapCause: "in-flight"`; and `"suspended"` when the clock advances past `STALE_MS` between two ticks with the marker clear and the prior tick's duration at or below `STALE_MS`. The three scenarios log pairwise-distinct `gapCause` values, so a constant value across scenarios fails the test.
- Existing bound-pause tests pass.
- The package tests and type check pass.
