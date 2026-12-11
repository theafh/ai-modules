---
description: "Make the macro flyout readable: use the widest host surface, give every cell a hover overview of its full text, and show a do-loop run's iteration beside its step position."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-11T22:15:36Z
updated: 2026-12-11T22:15:36Z
status: open
reported-by: Andreas Hoffmann
---

# Make the macro flyout readable: wider surface, hover overviews, loop position

## Goal

Every flyout cell is readable in full. The flyout uses the widest surface the host exposes, each cell reveals its complete text on hover, and a `do`-loop run shows its loop iteration beside the step position instead of a bare `2/692`.

## Context

- The flyout opens `<ctx.ui.Dialog title="Macro loop" size="x-large">` (`src/gui.tsx`, the `StatusBar` open callback). `UiDialogProps` documents `x-large` as "up to 980 by 600px, smaller in a small window" and offers no larger size (`node_modules/@opencode/plugin/dist/gui/host-apis.d.ts`, `interface UiDialogProps`).
- The row grid is `minmax(0, 1fr) minmax(0, 1.4fr) 5em 3.5em 5em minmax(0, 1.6fr) minmax(0, 2fr)`, and `.macro-loop-flyout-run`, `.macro-loop-flyout-repo`, `.macro-loop-flyout-stats`, and `.macro-loop-flyout-hint` are `white-space: nowrap` with `text-overflow: ellipsis` (`src/panel-style.ts`).
- Only the repository cell carries a `title` (`title={row.repo}`); the run id, statistics, and recovery hint truncate with no way to read the rest.
- The position is `positionOf(stepIndex, totalSteps)` (`src/snapshot.ts`, `export function positionOf`). For a `do` loop it reads `2/692` while the run is at iteration 23, because the step index is an instance index, not the loop round.
- The registry entry already carries the loop data: `currentStep.loopIteration` and the run's `loops` (`src/registry.ts`, `RegistryStep` and `RunSnapshot`).
- Tests: `test/panel.test.ts` renders the flyout body; `test/summary.test.ts` covers row building and position.

## Approach

- Choose the widest surface the host supports. Measure the x-large frame; when the host clips at 980px, render the flyout in a plugin-owned surface that spans a larger share of the window, or rebalance the columns so the wide fields (run, repository, statistics, hint) take the space and the narrow numeric fields stop reserving fixed `em` widths.
- Give every cell a `title` carrying its untruncated text: run id, repository, liveness, position, heartbeat, statistics, and hint. Keep the native tooltip as the baseline and use a styled popover only if it reads better.
- Include the loop iteration in the position cell for a `do`-loop entry, for example `iteration 23 · 2/692`, sourced from the loop data the entry already publishes.
- Pin the surface choice and the hover attributes in the panel test.

**Out of scope:** changing the bar's health logic; adding a new dialog size to the host API; changing what the registry publishes.

## Acceptance

- Every flyout row cell that can truncate carries a `title` equal to its full text, asserted for the run, repository, statistics, and hint cells.
- A loop entry's position cell includes its iteration count, asserted in a summary or panel test.
- The flyout renders in the widest surface the host supports: the x-large dialog with every truncation reachable by hover, or a wider plugin-owned surface pinned by a test.
- `make plugin-test` passes.
