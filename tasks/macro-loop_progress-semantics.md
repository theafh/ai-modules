---
description: "Make macro-loop progress output honest: report completed/skipped/failed work counts, current verb with elapsed/bound, last failure reason, and a non-misleading position label."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T22:03:33Z
status: open
reported-by: "Andreas Hoffmann"
---

# Make macro-loop progress semantics honest

## Goal

Status and registry progress output reports completed, skipped, and failed work-item counts, the current verb with elapsed/bound, the last failure reason, and a position label that names the loop iteration and step honestly, instead of presenting a `stepIndex` over a planned total as progress.

## Context

- The large run reported `stepIndex: 4` of `totalSteps: 3888` while `loopIteration: 134` and `iterations.used: 1360` counted dispatches.
- `formatSnapshot` omits `currentWorkItem`; the aurora run had `currentWorkItem: null` while working because its macro uses repeat blocks with the task path in step args. The registry entry carries `currentWorkItem` only from `instance.workItem.id`.
- No failed/skipped item count or last failure reason is published in snapshot or registry output.
- Archived `macro-loop_status-do-position.md` and `macro-loop_status-position-label.md` improved the do-loop position and step label; this task adds the missing progress block and failure counts.

## Approach

1. Add an explicit progress block to the snapshot/registry detail with completed, skipped, and failed work-item counts, current verb with elapsed/bound, and last failure reason (bounded text).
2. Make the step label honest: render `iteration K · step N/M` where a loop iteration applies, and keep `stepIndex` display-only rather than a progress claim; carry `currentWorkItem` when it is available from step args or work item metadata, and show an explicit unknown/absent state when the macro does not bind one.
3. Add tests over a repeat-block run and a linear run asserting the counts, current verb/elapsed/bound, last failure reason, and the loop-aware label.

## Acceptance

- Snapshot and registry detail report completed/skipped/failed counts, current verb with elapsed/bound, and last failure reason; a run with no failures reports zero and no reason.
- A repeat-block run labels its position as `iteration K · step N/M` and no longer presents `stepIndex` as a progress count; a linear run keeps the flat position.
- `currentWorkItem` is shown when bound and reported as absent rather than silently null when the macro does not bind one.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
