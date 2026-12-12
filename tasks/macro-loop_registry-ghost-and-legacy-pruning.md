---
description: "Prune macro registry entries whose run directory is gone and stop legacy stopped entries from reading as stalled, so the flyout and bar show only runs that still exist."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-11T22:15:36Z
updated: 2026-12-12T16:18:00Z
status: implemented
implemented-by: Andreas Hoffmann
design-extended: false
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
- Tests that already cover the store: `test/registry.test.ts` drives `createRegistry` and `queryRegistry` but never invokes the real `prune(now)` — its only `prune` occurrences are two fake-registry stubs that prove a failing prune leaves the ticker unbroken — `livenessOf` is already exercised — `test/registry.test.ts` `the overview lists every liveness live first, and status active narrows` asserts its four labels (`live`, `stalled`, `unregistered`, `terminal`) through `service.registry({})`, and `status active selects the non-terminal set computed at read time` reaches its `terminal` branch through `queryRegistry` — while `RETENTION_MS` appears in no test, so the prune tests in `## Acceptance` are new. `test/summary.test.ts` covers the bar and flyout builders (`summaryFrom`, `barStateFrom`, and the `summary`/`runs` RPC methods) over hand-built reports and never touches the store. Acceptance item 4's `createRegistry` → `queryRegistry` → `summaryFrom` chain is new.

## Approach

- Derive terminality from the entry's status as well as its flag: an entry whose `status` is `stopped` reads `terminal` in `livenessOf`, matching `isActiveRun`. Keep `live`, `stalled`, and `unregistered` unchanged for active statuses.
- Make `prune` use that derived liveness instead of the raw `active` field, so a legacy stopped entry becomes eligible once its heartbeat passes `RETENTION_MS`.
- Remove any entry whose `runDir` does not exist on the prune pass, regardless of `active`, because no ticker, resume, or stats call can reach it.
- Leave `recoveryHintOf` unchanged: it already returns null for every non-stalled entry, so the new terminal label needs no hint branch.
- Keep the disk fallback and the live-entry path as they are.
- Rewrite in place the passages this change falsifies, keeping one canonical statement at each site: `harness-plugins/opencode_v2/macro-loop/README.md` `## Run registry`, where "A terminal entry is pruned after a **seven-day** retention." gains the rule that a `stopped` entry reads `terminal` at read time and that an entry whose `runDir` is gone is pruned whatever its `active` flag, while the term `seven-day` stays; `wiki/concepts/macro-loop-run-registry.md` `## Publishing and pruning` ("a terminal entry older than seven days is removed") and `## Liveness is computed at read time` ("Nothing in the store decides whether a run is alive; the reader does, from `active` and the heartbeat age. A run whose `active` is false is `terminal`."); and `wiki/index.md`'s "the seven-day prune". Bump that wiki page's `updated:` and add one `wiki/log.md` entry naming `concepts/macro-loop-run-registry.md`.

**Out of scope:** deleting run directories on disk; changing the seven-day retention; changing the store's schema version.

## Acceptance

- A test builds a legacy entry with `active: true`, `status: "stopped"`, an existing `runDir` (a temp directory), and a heartbeat older than `RETENTION_MS`, and asserts `livenessOf` returns `terminal` and `prune` removes it through the retention path.
- A test builds an `active: true` entry whose `runDir` does not exist and asserts `prune` removes it, while a live entry beside it, with an existing `runDir`, survives.
- A test asserts a stopped entry with an existing `runDir` inside the retention window stays in the store.
- `summaryFrom` counts the legacy stopped entry as neither running nor stalled when its report is built by `queryRegistry` over a published `active: true`, `status: "stopped"` entry.
- `test/docs.test.ts` asserts the rewritten README `## Run registry` passage, the wiki page's `## Publishing and pruning` and `## Liveness is computed at read time` passages, and `wiki/index.md` state that a `stopped` entry reads `terminal` and that an entry whose `runDir` is gone is pruned whatever its `active` flag, and no longer state "A run whose `active` is false is `terminal`" or present the seven-day retention as the only prune rule; the README keeps the term `seven-day` that `test/registry.test.ts` `documents macro_registry and the Run registry section` pins, the wiki page's `updated:` is bumped, and `wiki/log.md` carries an entry naming the page.
- `make plugin-test` passes.
