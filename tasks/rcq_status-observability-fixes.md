---
description: "Fix request-concurrency-queue status and dialog defects: a stale token-pause value, unbounded session-detail lookups, lost config edits on tab switch, and the status/gui minor bugs."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-04T16:08:41Z
updated: 2026-12-06T12:53:15Z
status: ready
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

- **Clamp the pause value.** In `TokenBudget.snapshot`, return the epoch `pausedUntil` only while `now < pausedUntil`, else `0`, keeping the field's epoch contract (`rpc.ts` `tokensPausedUntil`) rather than a relative countdown. Add a test that a paused bucket reports a future value and an expired pause reports exactly 0.
- **Single-flight and time-bound session lookups.** In `createSessionDescriber`, keep one in-flight promise per session ID so overlapping rounds share a lookup, and race each lookup against a timeout that falls back to the bare session ID. Export `DEFAULT_SESSION_LOOKUP_TIMEOUT_MS = 2000` and expose it as a `timeoutMs` option on `SessionDescriberOptions` so a test can shrink it; keep the default below `status.ts`'s `DEFAULT_REFETCH_INTERVAL_MS` (5000 ms) so a round clears before the next `publish()` starts. Clear the in-flight entry whenever that shared promise settles: a resolution caches the detail for the TTL, while a rejection and a timeout both remove the entry so the next round starts a fresh `get`, and a timeout's bare-ID fallback is returned for that round only without being written to the TTL cache. Add tests for overlapping rounds sharing one `get`, for a hung `get` resolving to the bare ID, and for a `get` that times out on one round and succeeds on the next returning the resolved detail rather than the bare-ID fallback.
- **Preserve the config form across tabs.** Keep both tab panels mounted and hide the inactive one, so `ConfigForm`'s signal state survives a tab switch. Hide each panel through a conditional inline `style={{ display: tab() === "queue" ? "flex" : "none" }}` on a wrapper `<div>` around it in `StatusDialog` (mirrored for the config panel), rather than through a `hidden` attribute: `.request-concurrency-status` and `.request-concurrency-config` in `src/panel-style.ts` both declare `display: flex`, and that author declaration beats the user-agent `[hidden] { display: none }` rule, so `hidden` would leave both panels stacked and visible. The panel harness cannot exercise that interaction, so the check is a source/structural assertion instead: `test/panel.test.ts` renders only through `renderToString` from `solid-js/web` (one-shot SSR, no click dispatch, no state across renders), `package.json`'s devDependencies carry no DOM library, and `StatusDialog` — which owns the `tab` signal and both tab panels at `src/gui.tsx` — is unexported. Assert that both panels are mounted unconditionally (neither sits inside a `<Show when={tab() …}>` gate) and each panel's wrapper carries the conditional `display` style expression whose inactive branch is `none`, so a panel hidden with the `hidden` attribute fails the check.
- **Fix the small defects.** Render values at or above 999,500 as `1m` so `1000k` never appears; guard `limit <= 0` in `transitionRows` and the describer to return an empty window; clear `providerError` in `set` and `save` through one exported `clearedMessages` helper both call; add a retry control to the config-load fallback, driven by a `reload` counter signal that the load `createEffect` reads in its body and that the Retry control's click handler bumps, so a click re-runs the same `props.client.config({})` load instead of leaving the fallback static; that same click handler calls `setErrors([])` and `setLoading(true)` before it bumps `reload`, so the fallback reads "Loading settings…" while the retry is in flight and a successful retry leaves no previous load error rendered below the loaded form; remove the inert `request-concurrency-provider-add-max` class from the add-row maximum input so it inherits the right-aligned `.request-concurrency-input`; change `.request-concurrency-provider-add-id` to the compound selector `.request-concurrency-input.request-concurrency-provider-add-id` so its left alignment wins over the later `.request-concurrency-input` rule.

**Out of scope:** Redesigning the dialog layout or the activity feed.

## Acceptance

- A budget test passes: `snapshot().pausedUntil` is a future epoch while paused and exactly 0 after the pause expires.
- A sessions test passes: two overlapping describer calls share one `ctx.session.get` per session ID, a lookup that never settles resolves to the bare session ID instead of leaving the handler pending, a `get` that times out on one round and succeeds on the next returns the resolved detail rather than the bare-ID fallback, and `DEFAULT_SESSION_LOOKUP_TIMEOUT_MS` is 2000, below `DEFAULT_REFETCH_INTERVAL_MS`.
- A panel test passes: an edited config field survives switching to the Queue tab and back or, since the harness cannot exercise that interaction, a structural assertion shows both panels stay mounted unconditionally and each panel's wrapper carries the conditional `display` style expression whose inactive branch is `none`, so a panel hidden with the `hidden` attribute fails the check.
- A status test passes: `formatTokens(999_999)` is `1m`, and `transitionRows(snapshot, 0)` returns an empty list. A sessions test passes: `createSessionDescriber(get, { limit: 0 })` resolves a snapshot whose `sessionDetails` is empty and calls `get` zero times.
- A gui test passes: `clearedMessages({ providerError: "Provider \"acme\" is already configured.", notice: "Saved." })` returns both messages empty, the `ConfigForm` source calls `clearedMessages` in both `set` and `save`, and the `ConfigForm` source renders a `Retry` control in its config-load fallback whose click handler bumps the `reload` signal the load effect reads in its body and calls `setErrors([])` and `setLoading(true)` before it does, so an inert `Retry` button with no handler, and a retry that leaves a previous load error rendered below the loaded form, each fail the check.
- A panel-style test passes: every class used by `gui.tsx` has a matching selector, and the provider-ID input's left alignment is not overridden.
- The package `bun test` and `tsc --noEmit` pass.
