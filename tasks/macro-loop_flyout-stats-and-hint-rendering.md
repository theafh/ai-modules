---
description: "Show a compact per-verb summary in the flyout's Statistics cell, render a neutral placeholder for missing run data, and word recovery hints for the tool surface the desktop user can call."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-11T22:15:36Z
updated: 2026-12-12T08:34:04Z
status: implemented
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Render flyout statistics and recovery hints for the surface that shows them

## Goal

The flyout's Statistics cell shows a compact per-verb summary rather than the duplicated run id or a raw resolver error, and a recovery hint names an action the desktop user can take (`macro_resume` or `macro_answer`) instead of a `macro` binary that is not on `PATH`.

## Context

- `formatStats` returns `run <runId>\n<verb> count … p50 … p95 … max … lost …` (`src/stats.ts`, `export function formatStats`). `flyoutRows` places that whole string, or the `stats` error string, into the row's `stats` field (`src/summary.ts`, `stats: "text" in result ? result.text : result.error`).
- The cell renders with `white-space: nowrap`, `overflow: hidden`, and `text-overflow: ellipsis` (`.macro-loop-flyout-stats` in `src/panel-style.ts`), so only the first line survives. In practice the column shows `run run-<id>`, duplicating the Run column.
- `service.stats` returns `{ error: "no run matches '<run>' in <repo>; macro_registry lists runs across every repository" }` when the run directory is gone (`src/service.ts`, the `stats(input)` method). The flyout renders that error string verbatim in the Statistics cell.
- `recoveryHintOf` builds its recipe from the literal `macro resume …` (`src/registry.ts`, ``const resume = `macro resume ${entry.runId} --repo ${entry.repo}` ``). `which macro` returns nothing in the current environment, while the desktop user's callable surface is the `macro_resume` and `macro_answer` tools.
- Tests: `test/summary.test.ts`, `test/panel.test.ts`, and the hint assertions in `test/recovery.test.ts` (`describe("recovery hints")` and the test `"the CLI status and an in-process service render one stalled entry identically"`, which pins the `macro resume` recipe in the CLI `status` output).

## Approach

- Add a pure one-line formatter `summaryLine(rows: readonly VerbStats[]): string` in `src/stats.ts` beside `formatStats`. It returns `—` when no row has a completed step (`count > 0`); otherwise it returns `<n> verbs · <verb> count <c> p50 <m> · …` (for example `8 verbs · review count 8 p50 37m · implement count 5 p50 18m`), where `n` is the number of rows, each segment covers one verb with a completed step, at most three segments appear ordered by descending `count` with ties kept in the log-first order `aggregateStats` returns, and `m` is `p50` rounded to whole minutes (`Math.round`). A unit test drives it without a live server.
- Carry the compact line to the flyout through the `stats` result. `service.stats` returns `{ text, summary }` on a successful read and keeps `{ error }` for an unresolved run (`src/service.ts`, `stats(input)`); the `stats` RPC result carries the same `summary` beside `text` (`src/rpc.ts`, the `stats` handler), and `StatsResult` in `src/summary.ts` becomes `{ readonly text: string; readonly summary: string } | { readonly error: string }`. `flyoutRows` fills the row's `stats` from `result.summary` and keeps the full `text` on the result. The two service callers read `.text` for the full report: `src/cli.ts` `case "stats"` prints it and returns 0, and `src/command.ts` `case "stats"` answers it.
- Render `—` in the Statistics cell for both missing-data cases: `flyoutRows` puts `—` in `stats` when the `stats` result is an `error`, and `summaryLine` returns `—` for a zero-row log, so a run whose directory exists but whose `log.jsonl` is missing or empty also shows `—` rather than `run <id>`. The resolver error string never reaches the cell.
- Add a `surface: "cli" | "tool"` parameter to `recoveryHintOf` with `"cli"` as the default, and drop the sibling-builder alternative. On the `tool` surface the recipe reads `run macro_resume …` and `macro_answer …`; `src/rpc.ts`'s `runs` handler passes `"tool"`, while `src/registry.ts`'s `formatRegistryReport` and `src/service.ts`'s `withLiveness` keep the default `"cli"` wording.
- Update the `stats` fixtures in `test/panel.test.ts`, `test/status-position.test.ts`, and `test/dom-harness.ts` to the `{ text, summary }` result, and update the two `MacroService`-typed test doubles in `test/command.test.ts` and `test/tool.test.ts` — the override type `stats?: () => string | { error: string }` and the default return `"run run-abc\n…"` in each `fakeService` — so both become `{ text, summary }` on success and stay `{ error }` on failure. Move `test/panel.test.ts`'s error-cell test to expect `—` in the statistics slot instead of the resolver error, add the `summaryLine` unit test plus a real-`service.stats` test in a new `test/stats.test.ts` that copies the `done` fixture into a temp repo, builds the service through `makeService` (`test/fake.ts`), and asserts the returned `summary` is the compact line and does not begin with `run <id>`, and move `test/summary.test.ts`'s `runs` hint assertion onto the `"tool"` surface the `runs` handler now returns.
- Rewrite the `## Desktop bar and flyout` sentence in `harness-plugins/opencode_v2/macro-loop/README.md` in place: its clause that the flyout shows "the same recovery hint `macro status` prints" now states the flyout's recovery hint is worded for the tool surface (`macro_resume` / `macro_answer`), leaving no claim that it repeats the `macro status` hint.

**Out of scope:** changing the percentile computation; changing how `resolveRun` searches for a run; adding new RPC methods beyond the `stats` result extension; the hover overview that reveals a flyout cell's full text, which [the flyout-readability task](macro-loop_flyout-width-and-hover-overview.md) owns.

## Acceptance

- A flyout row with statistics renders one line of the form `<n> verbs · <verb> count <c> p50 <m> · …`: at least two verbs, at most three, each with its count and a whole-minute p50, in descending count order, and the line does not begin with `run <id>`.
- The `summaryLine` unit test pins the top-three cap, the descending-`count` order with log-first ties, whole-minute `p50` rounding, and `summaryLine([])` returning `—`.
- A row whose run directory is missing renders `—` and never the `no run matches` text.
- A row whose run directory exists but whose `log.jsonl` is missing or holds zero rows renders `—` and never `run <id>`.
- The GUI hint for a stalled running run names `macro_resume`, and the CLI `macro registry` output still contains `macro resume`.
- An `awaiting_operator` stalled entry driven through the `runs` handler yields tool wording that names `macro_answer` and does not contain the `macro answer` command.
- `macro stats <run>` prints the full multi-line report and exits 0, and the `macro_stats` tool answers the same text.
- The real `service.stats` (a `makeService` instance from `test/fake.ts`, not a stubbed client) on the `done` fixture run copied into a temp repo returns a `summary` of the compact `<n> verbs · <verb> count <c> p50 <m>` form with at least two verb segments that does not begin with `run <id>`, while its `text` still carries the full multi-line report.
- The README `## Desktop bar and flyout` sentence describes the flyout's recovery hint as worded for the tool surface, with no claim that it repeats the `macro status` hint.
- `make plugin-test` passes.
