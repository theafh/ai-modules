---
description: "Make the macro flyout readable: use the widest host surface, give every cell a hover overview of its full text, and show a do-loop run's iteration beside its step position."
scope: "harness-plugins/opencode_v2/macro-loop and its wiki page and log"
created: 2026-12-11T22:15:36Z
updated: 2026-12-12T10:22:56Z
status: implemented
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Make the macro flyout readable: wider surface, hover overviews, loop position

## Goal

Every flyout cell is readable in full. The flyout uses the widest surface the host exposes, each cell reveals its complete text on hover, and a `do`-loop run shows its loop iteration beside the step position instead of a bare `2/692`.

## Context

- The flyout opens `<ctx.ui.Dialog title="Macro loop" size="x-large">` (`src/gui.tsx`, the `StatusBar` open callback). `UiDialogProps` documents `x-large` as "up to 980 by 600px, smaller in a small window" and offers no larger size (`harness-plugins/opencode_v2/node_modules/@opencode/plugin/dist/gui/host-apis.d.ts`, `interface UiDialogProps`).
- The row grid is `minmax(0, 1fr) minmax(0, 1.4fr) 5em 3.5em 5em minmax(0, 1.6fr) minmax(0, 2fr)`, and `.macro-loop-flyout-run`, `.macro-loop-flyout-repo`, `.macro-loop-flyout-stats`, and `.macro-loop-flyout-hint` are `white-space: nowrap` with `text-overflow: ellipsis` (`src/panel-style.ts`).
- Only the repository cell carries a `title` (`title={row.repo}`); the run id, statistics, and recovery hint truncate with no way to read the rest.
- The position is `positionOf(stepIndex, totalSteps)` (`src/snapshot.ts`, `export function positionOf`). For a `do` loop it reads `2/692` while the run is at iteration 23, because the step index is an instance index, not the loop round.
- The iteration is already published on the entry: `entry.currentStep.loopIteration` (`src/registry.ts`, `RegistryStep`), carried beside `stepIndex` and `totalSteps` (`RegistryEntry`).
- Tests: `test/panel.test.ts` renders the flyout body and holds the `flyoutRows` row-building suite; `test/status-position.test.ts` pins the row's `position` string.

## Approach

- Keep the flyout in the host's largest surface, `size="x-large"` (`src/gui.tsx`, the `StatusBar` open callback), and make that width usable by rebalancing the row grid: the wide fields (run, repository, statistics, hint) take `fr` tracks and the narrow numeric columns stop reserving fixed `em` widths (`src/panel-style.ts`, `grid-template-columns`), so a combined `iteration 23 · 2/692` fits its cell. This is the settled surface decision, not a fork: `x-large` is the host's largest enumerated size, `UiDialogProps` exposes no width prop, and no repository code shows a child width widening the dialog (`tasks/archive/rcq_activity-feed-density-and-queue-reason.md`: "no repository code shows a child width widening the dialog"). The plugin's only other surface is a `Panel`, which `test/panel.test.ts` forbids ("contributes one window-bottom slot and one Style, and no Panel").
- Give every cell a `title` carrying its untruncated text: run id, repository, liveness, position, heartbeat, statistics, and hint. Emit the hint `title` only when the row's hint is non-null, so the live row's empty hint slot keeps rendering `<span class="macro-loop-flyout-hint"></span>` with no attribute and the shipped `test/panel.test.ts` test "renders the stalled row's hint and leaves the live row's hint slot empty" (its assertion `expect(live).toContain('<span class="macro-loop-flyout-hint"></span>')`) stays green. Use the native `title` attribute as the hover overview, because the shipped row already carries `title={row.repo}` (`src/gui.tsx`), no popover or tooltip machinery exists anywhere in the plugin today, and `## Acceptance` asserts `title` attributes alone; no styled popover or new hover component is added.
- Compose the combined position inside `flyoutRows` (`src/summary.ts`, the row's `position` field): for a `do`-loop entry read `entry.currentStep?.loopIteration` and render `iteration 23 · 2/692` from it beside `positionOf(entry.stepIndex, entry.totalSteps)`, and keep the bare count when there is no loop iteration. Leave `positionOf` and `positionLabel` (`src/snapshot.ts`) unchanged, so `formatRunList` (the `macro list` output) and the registry status lines keep their current compact output. Move the pinned `rows[0].position` expectation in `test/status-position.test.ts`, and the comment above it, from the compact count to the combined position.
- Pin the surface choice and the hover attributes in the panel test.
- Rewrite the wiki sentence this change falsifies in place. `wiki/concepts/macro-loop-run-registry.md`'s `## The published position is display-only` paragraph ends "while `formatRunList` and the flyout keep the compact count", so the flyout clause changes to state that `formatRunList` keeps the compact count while the flyout renders `iteration K · N/M` for a `do`-loop row and the bare `N/M` count for a row with no loop iteration. Bump that page's `updated:` date and append one `## [YYYY-MM-DD HH:MM] update | …` entry to `wiki/log.md`, timestamped from the local `date` command, that names the page and states the position paragraph's new split between `formatRunList`'s compact count and the flyout's combined position, because the repo rule makes a wiki update part of the work that invalidates it. `wiki/index.md` needs no edit: its catalog line for that page names no position rendering.

**Out of scope:** changing the bar's health logic; adding a new dialog size to the host API; changing what the registry publishes.

## Acceptance

- Every flyout row cell that can truncate carries a `title` equal to its full text, asserted for the run, repository, liveness, position, heartbeat, statistics, and hint cells; the hint `title` is emitted only for a non-null hint, so the live row's empty hint span carries no `title` attribute and the shipped `test/panel.test.ts` empty-hint assertion (`expect(live).toContain('<span class="macro-loop-flyout-hint"></span>')`) stays green.
- A loop entry's position cell carries both its loop iteration and its `N/M` step count, and a linear entry's position cell keeps the bare `N/M` count, both asserted in `test/status-position.test.ts`.
- The flyout uses the widest surface the host exposes: it still opens `size="x-large"`, the host's largest documented size, and its row grid gives the wide fields the space. A `test/panel.test.ts` test asserts on `PANEL_STYLE` (`src/panel-style.ts`) that the liveness, position, and heartbeat tracks no longer carry fixed `em` widths and that the run, repository, statistics, and hint tracks are sized in `fr`. Today's `grid-template-columns` reads `minmax(0, 1fr) minmax(0, 1.4fr) 5em 3.5em 5em minmax(0, 1.6fr) minmax(0, 2fr)`, so the item fails until the grid changes.
- `wiki/concepts/macro-loop-run-registry.md`'s `## The published position is display-only` paragraph states that `formatRunList` keeps the compact count while the flyout renders `iteration K · N/M` for a `do`-loop row and the bare `N/M` count for a row with no loop iteration, matched with line wrapping collapsed to single spaces, and no longer carries `and the flyout keep the compact count`; `wiki/log.md` carries an `## [YYYY-MM-DD HH:MM] update | …` entry whose bullet names `concepts/macro-loop-run-registry.md` and states that the `## The published position is display-only` paragraph now separates `formatRunList`'s compact count from the flyout's `iteration K · N/M` position on a `do`-loop row and its bare `N/M` count otherwise, and the page's `updated:` equals that entry's date.
- `make plugin-test` passes.
