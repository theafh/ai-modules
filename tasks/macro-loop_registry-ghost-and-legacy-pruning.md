---
description: "Prune macro registry entries whose run directory is gone and stop legacy stopped entries from reading as stalled, so the flyout and bar show only runs that still exist."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-11T22:15:36Z
updated: 2026-12-11T23:44:18Z
status: ready
reported-by: Andreas Hoffmann
---

# Prune macro registry entries that no longer resolve

## Goal

The registry stops advertising runs it cannot address and stops reporting deliberately stopped runs as stalled. A published entry whose `runDir` no longer exists is removed by the next prune even when its stored `active` flag is true, and an entry published before stopped runs became inert reads `terminal` at read time and is pruned after the seven-day retention.

## Context

- The cross-repository store keeps one JSON entry per run under `defaultRegistryDir`, and every ticker cycle calls `pruneSafely` (`src/registry.ts`, `export function pruneSafely`).
- `prune` skips every entry whose stored `active` flag is true: `if (parsed.active) continue` in the `prune(now)` method. Nothing republishes a stopped run, so a legacy entry with `active: true` is never pruned.
- The meaning of `active` changed in commit `c28d01e1` (2026-12-09, "macro-loop: apply bounds-only hot swaps and make a stopped run inert"). Before it, `isActiveRun` returned true for a `stopped` run that still had non-terminal steps (`git show fdaa5e64:harness-plugins/opencode_v2/macro-loop/src/state.ts`); after it, `isActiveRun` returns true only for `running`, `paused`, and `awaiting_operator` (`src/state.ts`, `export function isActiveRun`). Entries published before that commit keep `active: true` on disk.
- `livenessOf` returns `terminal` only when `!entry.active`, so a legacy stopped entry reads `stalled` forever and keeps the desktop bar amber (`src/registry.ts`, `export function livenessOf`).
- Observed in the local store before this task: nine entries whose `runDir` was already gone, and six stopped entries still labelled `stalled` four days after their last tick.
- Tests that already cover the store: `test/registry.test.ts` and `test/summary.test.ts`.

## Approach

- Derive terminality from the entry's status as well as its flag: an entry whose `status` is `stopped` reads `terminal` in `livenessOf`, matching `isActiveRun`. Keep `live`, `stalled`, and `unregistered` unchanged for active statuses.
- Make `prune` use that derived liveness instead of the raw `active` field, so a legacy stopped entry becomes eligible once its heartbeat passes `RETENTION_MS`.
- Remove any entry whose `runDir` does not exist on the prune pass, regardless of `active`, because no ticker, resume, or stats call can reach it.
- Leave `recoveryHintOf` unchanged: it already returns null for every non-stalled entry, so the new terminal label needs no hint branch.
- Keep the disk fallback and the live-entry path as they are.

**Out of scope:** deleting run directories on disk; changing the seven-day retention; changing the store's schema version.

## Acceptance

- A test builds a legacy entry with `active: true`, `status: "stopped"`, an existing `runDir` (a temp directory), and a heartbeat older than `RETENTION_MS`, and asserts `livenessOf` returns `terminal` and `prune` removes it through the retention path.
- A test builds an `active: true` entry whose `runDir` does not exist and asserts `prune` removes it, while a live entry beside it, with an existing `runDir`, survives.
- A test asserts a stopped entry with an existing `runDir` inside the retention window stays in the store.
- `summaryFrom` counts the legacy stopped entry as neither running nor stalled when its report is built by `queryRegistry` over a published `active: true`, `status: "stopped"` entry.
- `make plugin-test` passes.
