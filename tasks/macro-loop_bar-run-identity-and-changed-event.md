---
description: "Name the active runs in the macro-loop status bar and emit the declared events.changed event when the summary changes instead of counts-only polling."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T23:14:17Z
status: open
reported-by: "Andreas Hoffmann"
---

# Name active runs in the bar and emit events.changed

## Goal

The macro-loop status bar names which runs are active instead of showing counts alone, and the plugin emits the already-declared `events.changed` RPC event when a run's summary changes, with the existing polling retained as a fallback.

## Context

- `summaryFrom` in `src/summary.ts` produces only the text `N running · M stalled`; it carries no run identities, so the bar cannot tell an operator which runs are live or stalled.
- `macroRpc` in `src/rpc.ts` declares `events: { changed: { schema: emptySchema } }` but no code emits it; the bar and flyout poll on a 5-second timer in `gui/init.js`.
- Archived `macro-loop_status-bar-flyout.md` built the bar and flyout; `macro-loop_flyout-stats-and-hint-rendering.md` built the flyout statistics; neither adds run identities to the bar or emits the declared event.

## Approach

1. Extend the summary/bar payload with the active run identities (run id and repository, bounded) and render them in the bar or its tooltip/detail while keeping the count line.
2. Emit `events.changed` when a run's summary changes (for example on tick publish/terminal transition), and keep the 5-second poll as a fallback for clients that miss or do not subscribe to events. This task owns the single emission source; [the flyout progress task](macro-loop_flyout-progress-and-controls.md) consumes the event and keeps the poll, and both edit `src/summary.ts`, so keep each other's summary fields.
3. Add tests asserting the summary carries active run identities, the bar renders them, and the changed event is emitted on a summary transition; keep the existing summary/bar/panel tests green.

## Acceptance

- The status bar summary/detail names each active run by id and repository alongside the running/stalled counts.
- `events.changed` is emitted when the run summary changes, and the polling fallback still refreshes the bar.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
