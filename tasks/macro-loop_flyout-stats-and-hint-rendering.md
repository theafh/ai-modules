---
description: "Show a compact per-verb summary in the flyout's Statistics cell, render a neutral placeholder for missing run data, and word recovery hints for the tool surface the desktop user can call."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-11T22:15:36Z
updated: 2026-12-11T22:15:36Z
status: open
reported-by: Andreas Hoffmann
---

# Render flyout statistics and recovery hints for the surface that shows them

## Goal

The flyout's Statistics cell shows a compact per-verb summary rather than the duplicated run id or a raw resolver error, and a recovery hint names an action the desktop user can take (`macro_resume` or `macro_answer`) instead of a `macro` binary that is not on `PATH`.

## Context

- `formatStats` returns `run <runId>\n<verb> count … p50 … p95 … max … lost …` (`src/stats.ts`, `export function formatStats`). `flyoutRows` places that whole string, or the `stats` error string, into the row's `stats` field (`src/summary.ts`, `stats: "text" in result ? result.text : result.error`).
- The cell renders with `white-space: nowrap`, `overflow: hidden`, and `text-overflow: ellipsis` (`.macro-loop-flyout-stats` in `src/panel-style.ts`), so only the first line survives. In practice the column shows `run run-<id>`, duplicating the Run column.
- `service.stats` returns `{ error: "no run matches '<run>' in <repo>; macro_registry lists runs across every repository" }` when the run directory is gone (`src/service.ts`, the `stats(input)` method). The flyout renders that error string verbatim in the Statistics cell.
- `recoveryHintOf` builds its recipe from the literal `macro resume …` (`src/registry.ts`, ``const resume = `macro resume ${entry.runId} --repo ${entry.repo}` ``). `which macro` returns nothing in the current environment, while the desktop user's callable surface is the `macro_resume` and `macro_answer` tools.
- Tests: `test/summary.test.ts`, `test/panel.test.ts`, and the CLI hint assertion in `test/registry.test.ts` or `test/command.test.ts`.

## Approach

- Add a pure one-line formatter for `VerbStats[]` that names the busiest verbs with a duration or count, for example `8 verbs · review p50 37m · implement p50 18m`. Keep it in a module a unit test drives without a live server.
- Carry the compact line to the flyout. Extend the `stats` RPC result with a `summary` field beside the full `text`, or compute the line in `flyoutRows` from a structured payload; keep the full text available for the hover overview.
- Render `—` when a run has no readable log, and never render the resolver error string in the cell.
- Add a surface parameter to `recoveryHintOf` (`"cli"` as the default, `"tool"` for the GUI) or a sibling builder that words the recipe as `run macro_resume …` and `macro_answer …`. The `runs` payload the flyout reads passes the tool surface; the CLI keeps its existing wording.
- Update the panel and CLI tests to pin both surfaces.

**Out of scope:** changing the percentile computation; changing how `resolveRun` searches for a run; adding new RPC methods beyond the `stats` result extension.

## Acceptance

- A flyout row with statistics renders one line that names at least two verbs and their counts, and does not begin with `run <id>`.
- A row whose run directory is missing renders `—` and never the `no run matches` text.
- The GUI hint for a stalled running run names `macro_resume`, and the CLI `macro registry` output still contains `macro resume`.
- `make plugin-test` passes.
