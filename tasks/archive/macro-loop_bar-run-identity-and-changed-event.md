---
description: "Name the active runs in the macro-loop status bar and emit the declared events.changed event when the summary changes instead of counts-only polling."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-29T00:42:19Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Name active runs in the bar and emit events.changed

## Goal

The macro-loop status bar names which runs are active instead of showing counts alone, and the plugin emits the already-declared `events.changed` RPC event when a run's summary changes, with the existing polling retained as a fallback.

## Context

- `summaryFrom` in `src/summary.ts` produces only the text `N running · M stalled`; it carries no run identities, so the bar cannot tell an operator which runs are live or stalled.
- `macroRpc` in `src/rpc.ts` declares `events: { changed: { schema: emptySchema } }` but no code emits it; the bar and flyout poll on a 5-second timer in `gui/init.js`.
- Archived `macro-loop_status-bar-flyout.md` built the bar and flyout; `macro-loop_flyout-stats-and-hint-rendering.md` built the flyout statistics; neither adds run identities to the bar or emits the declared event.

## Approach

1. Extend the summary/bar payload with the active run identities (run id and repository) for every active run, and render them inline in the bar's display text (`state.text` in `renderBar` in `gui/init.js`), keeping the count line.
2. Emit `events.changed` through `registration.events.emit("changed", {})` in `src/index.ts` (from the handle returned by `const registration = await ctx.rpc.register(macroRpc, rpcHandlers(service))`, mirroring `request-concurrency-queue/src/index.ts` and swallowing the promise) from one change-detecting wrapper: compare successive `summaryFrom(service.registry({}))` values, emit only when the fresh summary differs, and run the check after each interval tick and after every RPC mutator (`run`/`pause`/`stop`/`resume`/`requeue`/`answer`, including `message` and `budget` added by live sibling tasks) and each tool/command invocation, so a start or stop reached outside the ticker emits without waiting for the 30 s tick. The bar subscribes to `rpc.macro-loop.changed` through `server.OnEvent` (feature-detected with `typeof server.OnEvent === "function"`, mirroring `request-concurrency-queue/gui/init.js`) and refreshes its summary on each event, while the existing 5-second poll stays as the fallback for clients that miss or do not subscribe to events. This task owns the single emission source; [the flyout progress task](../macro-loop_flyout-progress-and-controls.md) consumes the event and keeps the poll, and both edit `src/summary.ts`, so keep each other's summary fields. The transition test lives in `test/changed-event.test.ts`, driving `plugin.setup` with a fake `ctx.rpc.register` that records `events.emit` calls; the existing setup fakes in `test/ticker.test.ts` and `test/supervise.test.ts` gain an `events: { emit }` stub alongside `dispose`.
3. Add tests asserting the summary carries active run identities, the bar renders them, and the changed event is emitted on a summary transition; keep the existing summary/bar/panel tests green.

## Acceptance

- The status bar display text names each active run by id and repository alongside the running/stalled counts.
- `events.changed` is emitted when the run summary changes through the ticker or any RPC mutator (including `message` and `budget`) without waiting for the next 30 s tick, and no event fires when the summary is unchanged; the bar refreshes on the `rpc.macro-loop.changed` event without waiting for the poll, and the 5-second polling fallback still refreshes the bar.
- Tests under `harness-plugins/opencode_v2/macro-loop/test/` assert that the summary carries each active run's id and repository, that the bar renders those identities, and that `events.changed` is emitted on a summary transition, with each assertion failing against the pre-change tree.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
