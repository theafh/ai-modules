---
description: "Add a desktop window-bottom bar and flyout for macro-loop showing running runs and a registry-derived health indicator, so a stranded run is visible without running a command."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-10T08:57:03Z
updated: 2026-12-10T09:51:32Z
status: checked
reported-by: Andreas Hoffmann
---

# Show macro run health in the window footer

## Goal

The desktop app shows a compact bar in the window's bottom slot (`window.bottom`) with the active macro count and a health indicator derived from registry liveness, and clicking it opens a flyout with each run's id, repository, position, heartbeat age, liveness, and per-verb statistics. A run with no live owner reads as `stalled` in the bar, so the operator sees a strand without running `macro status`.

## Context

- The Concurrency plugin ships the surface to mirror. `request-concurrency-queue/src/gui.tsx` registers the bar in `Plugin.define` with `ctx.add(Slot, { at: "window.bottom", render: () => <StatusBar /> })` and `ctx.add(Style, PANEL_STYLE + CONFIG_STYLE)` (`gui.tsx:999-1004`), renders the compact bar in `StatusBar` (`gui.tsx:963-997`), and opens the detail view with `ctx.dialogs.open(...)` (`gui.tsx:986-990`). Its package exports `"./gui-experimental": "./dist/gui.cjs"`, built by `vite` through `@opencode/plugin/gui/vite` (`vite.config.ts`), and `dist/gui.cjs` is tracked.
- macro-loop has no GUI part today: `macro-loop/package.json` exports only `"."` and carries no `solid-js` or `vite` devDependencies.
- The data already exists. `macroRpc` (`src/rpc.ts`, `export const macroRpc`) is registered in `src/index.ts` with `ctx.rpc.register(macroRpc, rpcHandlers(service))`; `service.registry(...)` (`src/service.ts`, `registry(input)`) returns a `RegistryReport` whose `active` and `stalled` counts and per-entry `liveness` come from `queryRegistry` (`src/registry.ts`, `export function queryRegistry`) and `livenessOf` (`src/registry.ts`, `function livenessOf`) over a two-minute stale window (`STALE_MS`, `src/registry.ts`, `export const STALE_MS`). `service.stats(...)` (`src/service.ts`, `stats(input)`) returns per-verb durations from `aggregateStats`/`formatStats` (`src/stats.ts`, `export function aggregateStats` and `export function formatStats`).
- The registry is cross-repository and cross-worktree: `service.registry` merges `deps.registry.read()` with `discoverRepoRuns`, so the bar can show every run rather than only the current location's.
- The operator-facing hint for a `stalled` run is owned by `macro-loop_recovery-recipe.md`; the flyout shows that hint rather than inventing its own wording.

## Approach

1. **Add the summary and runs RPC methods.** Add a `summary` method to `macroRpc` (`src/rpc.ts`) that returns only what the bar polls: active, running, and stalled counts, the health state, and one short line per active run with `runId`, repository basename, liveness, and heartbeat age. Add a `runs` method in the same definition that returns the structured `RegistryReport` as `{ report: service.registry(input) }` for the flyout's rows; the text-only `registry` method stays as it is for the TUI. The bar polls `summary`; the flyout reads `runs` for its structured rows and `stats` for the per-verb block. Keep the full registry off the bar's poll.
2. **Add the GUI part.** Create `src/gui.tsx` and `src/panel-style.ts` mirroring the Concurrency layout. `StatusBar` reads the built-in server's `macroRpc` through `ctx.servers.list()` and `ctx.servers.get(id).client.rpc(macroRpc)`, subscribes to `summary`, and stays hidden until the first fetch resolves. A click calls `ctx.dialogs.open(() => <StatusFlyout .../>)`; the flyout renders the run list with liveness, position, heartbeat age, the `stats` output, and the recovery hint, and refreshes while open. Split both surfaces into a fetching container and an exported presentational body. `StatusFlyout` is the fetching container: it reads `runs`, `stats`, and the recovery hint, and renders the exported `StatusFlyoutBody(props: { entries: RegistryReportEntry[]; stats: string; hint: string })`, which renders the rows, the per-verb statistics, and the hint from its props. `StatusBar` renders the exported `StatusBarBody(props: { summary: Summary | null; onOpen: () => void })`, where `Summary` is the `summary` method's payload type and the body derives its state with `barStateFrom`. A test renders each body with props and without a live server, as `request-concurrency-queue/test/panel.test.ts` renders `StatusBody` and `StatusBarBody`.
3. **Derive the health indicator from one pure builder.** Export a `summaryFrom(report)` builder from a new plain module `src/summary.ts` (imported by `src/rpc.ts` as `./summary.js` and by the builder test) that maps a `RegistryReport` to the bar's counts and health state by these settled rules: the `running` count is the entries whose liveness is `live`, the `stalled` count is the entries whose liveness is `stalled` or `unregistered`, so a run with no live owner reads as `stalled` in the bar; green when every active run is `live`, amber when any active run is `stalled` or `unregistered`, and green with `0 running · 0 stalled` when no run is active; `terminal` entries never count. A failed fetch renders red with the exported `STATUS_UNAVAILABLE = "Status unavailable"` constant: export a second pure builder `barStateFrom` beside `summaryFrom` from the same module, which takes the fetched summary or `null` (the failed fetch), returns red with `STATUS_UNAVAILABLE` for `null`, and otherwise returns `summaryFrom`'s health and counts, so `summaryFrom` itself stays pure over a `RegistryReport`. Both builders stay pure so a test drives them without a live server, as `request-concurrency-queue/test/panel.test.ts` drives its bar and dialog state.
4. **Package it like Concurrency.** Add `src/summary.ts`, `src/gui.tsx`, `src/panel-style.ts`, a `vite.config.ts` using `gui({ outFile: "dist/gui.cjs" })`, the `solid-js`, `vite`, and `vite-plugin-solid` devDependencies, and a `build:gui` script. Add the mirror's `"jsx": "preserve"` and `"jsxImportSource": "solid-js"` to `tsconfig.json` `compilerOptions`, and refresh `harness-plugins/opencode_v2/bun.lock` with `bun install` at that workspace root after the devDependencies land. Add `"./gui-experimental": "./dist/gui.cjs"` to `exports`, `"dist"` to `files`, and commit the built `dist/gui.cjs`.
5. **Keep the non-GUI surfaces.** The bar is the desktop GUI surface. Headless and TUI keep `macro status` and `macro registry`; their recovery hint is owned by `macro-loop_recovery-recipe.md`.

**Out of scope:** a TUI footer; changing the registry liveness definition or the two-minute stale window; the recovery-hint wording in `macro status` and `macro registry`, which `macro-loop_recovery-recipe.md` owns.

## Acceptance

1. `src/gui.tsx` registers a `Slot` at `window.bottom` and a `Style`, `package.json` exports `./gui-experimental`, and `dist/gui.cjs` is present in the tree.
2. A test over `summaryFrom` asserts a report with one `live` active run yields green and `1 running · 0 stalled`, a report with one `stalled` run yields amber and `0 running · 1 stalled`, a report with one active `unregistered` run yields amber and `0 running · 1 stalled`, a report with no active run yields green and `0 running · 0 stalled`; a test over `barStateFrom` asserts a `null` summary yields red with the exported `STATUS_UNAVAILABLE` text.
3. A test renders the exported `StatusBarBody` with an `onOpen` callback and asserts a click calls it, and renders the exported `StatusFlyoutBody` with a `stalled` entry and asserts the row carries the run id, repository, liveness, position, heartbeat age, and the recovery hint, and that the flyout renders that run's per-verb statistics.
4. `bun test`, `bun run typecheck`, and `make plugin-test` pass in the package.
5. The README's surface list names the window-bottom bar and the flyout.
