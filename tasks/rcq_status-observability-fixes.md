---
description: "Fix request-concurrency-queue status and dialog defects: a stale token-pause value, unbounded session-detail lookups, lost config edits on tab switch, and the status/gui minor bugs."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-04T16:08:41Z
updated: 2026-12-04T16:08:41Z
status: open
reported-by: Andreas Hoffmann
---

# Fix status and dialog observability defects

## Goal

The status surface reports truthful values and survives a slow runtime: an expired token pause reports zero, session-detail lookups do not stack or hang the status handler, and switching dialog tabs does not discard unsaved config edits. The small status/gui defects (token formatting, the zero-limit window, a stale provider error, a missing retry control, and two CSS mismatches) are fixed too.

## Context

- `src/budget.ts`, `snapshot`: returns the raw `pausedUntil`, which is written only by `pause()` and never reset, while the documented contract is "0 when not paused" (`budget.ts`, `status.ts`, and `rpc.ts` all carry that clause). Admission is unaffected because `waitFor` compares `now < pausedUntil`; only the required RPC field `tokensPausedUntil` is wrong.
- `src/sessions.ts`, `createSessionDescriber`: awaits `ctx.session.get` with no timeout, abort, or in-flight registry; `src/status.ts`'s `subscribeStatus` interval starts a new `publish()` every 5 s without awaiting the previous one, so up to 60 lookups per round stack, and a lookup that never settles leaves the status handler pending.
- `src/gui.tsx`, the Config tab: `ConfigForm` is mounted only inside `<Show when={tab() === "config"}>`; edits live in component-local signals and are written to the server only on Save, so switching to the Queue tab discards them and remounting refetches the server snapshot.
- `src/status.ts`, `formatTokens`: the thousands branch rounds before suffixing, so 999,500–999,999 renders as `1000k`.
- `src/status.ts`, `transitionRows` and `src/sessions.ts`, `createSessionDescriber`: `slice(-limit)` with `limit = 0` returns the whole array instead of none.
- `src/gui.tsx`, `ConfigForm`: `providerError` is cleared only inside `editProviders`, not by `set` or `save`; a failed config load leaves a static "Settings unavailable" fallback with no retry control.
- `src/gui.tsx`, the add-provider maximum input: carries the class `request-concurrency-provider-add-max`, which has no CSS rule; `src/panel-style.ts`'s `.request-concurrency-provider-add-id` `text-align: left` is defeated by the later `.request-concurrency-input` `text-align: right`.

## Approach

- **Clamp the pause value.** In `TokenBudget.snapshot`, return `pausedUntil` only while `now < pausedUntil`, else `0`, matching the `breakerRetryAfterMs` pattern in `scheduler.status()`. Add a test that a paused bucket reports a future value and an expired pause reports 0.
- **Single-flight and time-bound session lookups.** In `createSessionDescriber`, keep one in-flight promise per session ID so overlapping rounds share a lookup, and race each lookup against a timeout that falls back to the bare session ID. Remove the in-flight entry on rejection so a later round retries. Add tests for overlapping rounds sharing one `get`, and for a hung `get` resolving to the bare ID.
- **Preserve the config form across tabs.** Keep both tab panels mounted and hide the inactive one, so `ConfigForm`'s signal state survives a tab switch. Add a test that an edited field survives a switch to the Queue tab and back.
- **Fix the small defects.** Render values at or above 999,500 as `1m` so `1000k` never appears; guard `limit <= 0` in `transitionRows` and the describer to return an empty window; clear `providerError` in `set` and `save`; add a retry control to the config-load fallback; remove the inert `request-concurrency-provider-add-max` class or add its rule; raise the left-align rule's specificity or move it after `.request-concurrency-input`.

**Out of scope:** Redesigning the dialog layout or the activity feed.

## Acceptance

- A budget test passes: `snapshot().pausedUntil` is a future epoch while paused and exactly 0 after the pause expires.
- A sessions test passes: two overlapping describer calls share one `ctx.session.get` per session ID, and a lookup that never settles resolves to the bare session ID instead of leaving the handler pending.
- A panel test passes: an edited config field survives switching to the Queue tab and back (or, if the harness cannot render, a structural assertion shows both panels stay mounted and the inactive one is hidden).
- A status test passes: `formatTokens(999_999)` is `1m`, and `transitionRows(snapshot, 0)` returns an empty list.
- A gui test passes: a refused add message is cleared by a field edit and by a successful save, and the config-load fallback offers a retry.
- A panel-style test passes: every class used by `gui.tsx` has a matching selector, and the provider-ID input's left alignment is not overridden.
- The package `bun test` and `tsc --noEmit` pass.
