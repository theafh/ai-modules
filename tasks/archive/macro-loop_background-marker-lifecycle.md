---
description: "Clear a stale background marker when background work ends, on a fresh dispatch, or when the plugin archives an abandoned child, so it no longer holds an idle finished child until its bound."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-23T18:07:22Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Clear or ignore a stale background marker

## Goal

A stale background marker for an archived or finished session stops holding an idle, finished child until its bound: the marker clears when its background work ends through a later empty observation, on a fresh dispatch, or when the plugin archives the abandoned child. A marker left on a still-dispatched session with no host event remains bounded by the step bound, and an active marker still holds the step even when the session tree shows no live descendant.

## Context

- `src/index.ts` idle hook writes the marker on an idle event with a non-empty background list and clears it only on a later idle event with an empty list; `src/background.ts` owns the marker read, write, and clear.
- `src/tick.ts` treats an active marker as `backgroundHeld` in the lost-return branch, and clears markers only at a fresh attempt dispatch; its plugin-driven archive path is `archiveAbandonedChild`, called from terminal and re-pend transitions after the record leaves `dispatched`.
- The plugin registers only the `experimental.idle` and `prompt` hooks, and its only archive and remove calls are `archiveAbandonedChild` invocations from terminal or re-pend transitions, so it does not observe an archive or removal performed outside the plugin; a removed session also makes the state seam return `null`, which skips the lost-return branch.
- The marker is written for a shell still running at an idle event, which is not a session, so the session tree can report no live descendant while the marker is active; the marker must keep holding the step in that state.
- In run `run-20261220231127-d29af4`, stale markers for finished `s39` and `s73` attempt-2 sessions held their steps from the 08:55Z resume until the operator requeued them around 10:22Z; the operator also hand-cleared markers.
- Preferred direction: clear a session's marker when its background work ends through a later empty observation, on a fresh dispatch, and in the plugin's own archive path when it archives an abandoned child, while an active marker still holds the step even when the session tree reports no live descendant. A still-dispatched session whose marker went stale with no host event remains bounded by the step bound.

## Approach

1. Clear a session's marker on a later empty background observation and on a fresh dispatch, keep the existing cross-process guard that ignores a marker from another process, and clear the marker inside `archiveAbandonedChild` (given `runDir`) whenever the plugin archives or removes an abandoned child. This archive clear is marker-file cleanup and releases no held step: every step-record terminal call site sets the record `abandoned` or `failed` before `abandonChild`, and the bound-retry call runs inside the bound branch after the bound has fired, so the hold release comes from the later empty observation, the fresh dispatch, or the step bound.
2. Keep the background decision unchanged for an active marker: an active marker still reports `background: true` regardless of the session tree, so a running shell keeps holding the step.
3. Add no step-bound expiry: a marker is written at or after dispatch and the lost-return branch runs only while `boundElapsedMs(record, now) <= instance.boundMs`, so a still-dispatched marker holds the step only until the pause-excluded bound elapses, after which it already reaches the bound branch, which stays the last resort for a still-dispatched session with no host event.
4. Update the README and wiki liveness paragraphs to state how a marker is cleared (later empty observation, fresh dispatch, plugin-driven archive) and that a still-dispatched stale marker stays bounded by the step bound.
5. Add the clearing cases in `test/background.test.ts` and `test/ticker.test.ts`; keep the existing cross-location hold test in `test/state-machine.test.ts` unchanged.

## Acceptance

- A test writes a marker for an idle, terminal session with no live descendant and asserts the background decision still reports `background: true` and the step keeps waiting until the marker is removed (the existing cross-location hold behavior).
- A test holds a still-dispatched step with an active background marker whose session reports idle with no live descendant, ticks past `instance.boundMs`, and asserts the bound branch fires rather than the marker holding the step past its bound: the tick logs a `bound_overrun` entry with `retries: 1` and re-dispatches the step for retry within the same tick (a second child dispatch with `attempts` incremented, so the persisted status is `"dispatched"` rather than `"pending"`), and with `record.retries` already spent the step fails with summary `child produced no return past its bound`.
- A test drives a terminal transition through the plugin's archive path (`archiveAbandonedChild`) for a session that still has a marker, asserts the marker file exists before the transition and is removed by that transition before any re-dispatch, so `readBackgroundMarker` reports `clear` (marker-file cleanup; the record has already left `dispatched`, so no held-step release is claimed).
- A test observes an empty background list and asserts the marker file is removed; a fresh dispatch also removes it.
- The README and wiki liveness paragraphs describe the marker's lifecycle, its clearing conditions, and that a still-dispatched stale marker stays bounded by the step bound.
- The package tests and type check pass.
