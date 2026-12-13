---
description: "Refuse macro pause on a run the tick cannot pause, and log a consumed pause that reaches a non-running run instead of silently discarding it."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-13T17:25:31Z
updated: 2026-12-13T17:25:31Z
status: open
reported-by: Andreas Hoffmann
---

# Make macro pause report a run it cannot pause

## Goal

`macro pause` on a run that is not running returns an error naming the current status and writes no control file, and a pause control that reaches a non-running run logs one `pause_ignored` line instead of being discarded silently.

## Context

- `service.pause` writes the control file and returns `{ ok: true }` with no status check (`src/service.ts`, `pause(input)`).
- The tick's pause branch acts only when `state.run.status === "running"` (`src/tick.ts`, the `verb === "pause" && state.run.status === "running"` condition) and logs nothing when the condition is false, so the verb prints success and does nothing for a `stopped`, `paused`, or `awaiting_operator` run.
- `applyControl` unlinks the control file before any verb guard, so a pause written for a non-running run is consumed and lost with no record.
- A stopped run needs `macro resume`; a paused run is already paused; an `awaiting_operator` run needs `macro answer`. Extending pause to an awaiting run is out of scope.

## Approach

1. In `service.pause`, read the run state and refuse with an error naming the current status unless it is `running`, so no control file is written.
2. In the tick's pause branch, append one `{ event: "pause_ignored", status }` line when a consumed pause control reaches a non-running run, so a control written by another path is still visible.
3. Keep the running path's transition and its `pause` log line unchanged.

## Acceptance

1. `macro pause` on a stopped run returns an error naming `stopped` and writes no control file.
2. `macro pause` on a running run still pauses it and logs one `pause` line.
3. A pause control consumed on a non-running run logs exactly one `pause_ignored` line and changes no status.
