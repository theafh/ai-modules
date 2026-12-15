---
description: "Land the request-concurrency-queue relay headers and usage reconcile reload-safe, keeping the plugin and its config as the reference the relay follows."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-15T15:55:04Z
updated: 2026-12-15T19:39:41Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Land the relay headers and usage reconcile reload-safe

## Goal

The plugin and its config file `~/.config/opencode/request-concurrency-queue.json`
stay the reference for the admission model and its limits, and the llm-gateway
relay follows them. On that basis, the plugin gains three things:

- **Identity headers.** Each request carries `x-relay-session`, `x-relay-kind` and `x-relay-agent`, taken from the hook's own `sessionID`, `kind` and `agent`, so the relay knows which session a request belongs to.
- **Usage reconcile.** After a response, the plugin corrects its token bucket to the actual new tokens the provider reports (`prompt_tokens` minus `prompt_tokens_details.cached_tokens`).
- **429 refund.** The plugin returns a request's bucket charge when the provider answers 429.

The change lands so that it keeps working when a running OpenCode reloads the
plugin.

## Context

The package's working tree holds an uncommitted change that delivers these three
things in `src/index.ts`, `src/budget.ts`, `src/scheduler.ts` and the new
`src/usage.ts`. The same change also replaces the plugin's own body measurement
and request classing with copies of the relay's (`measureRequest`, `tokenCosts`,
the derived kind, and the README passage that says a request is measured
exactly as the gateway's `tokens::facts` does). Those copies run the wrong way,
because the plugin is the reference, so they stay out of this landing.

The change failed in two places when it ran against a live OpenCode and a live
relay:

- **Reload.** `STORE_KEY` in `src/store.ts` kept its version, so the reloaded build adopted the running store and its old `RequestScheduler` objects, whose slots carry only `release`. The new `finish` closure in the response hook sets `finished = true` and then calls `entry.slot.reconcile(actual)`, which throws on an old slot. The stream's `catch` calls `finish("response-error")`, which returns early, so `releaseEntry` never runs. Every completed response leaked a slot until the queue stalled. The auxiliary path's `finishAux` has the same shape.
- **Relay.** Once `x-relay-session` arrives, the relay keys each session by it, so every session starts with no relay record. The relay's `cold_precheck` then counts the whole body against its per-turn bound and answers a large session with `413`, on every retry.

Precedent: [rcq_reload-lifecycle-hardening](rcq_reload-lifecycle-hardening.md)
set the rule that a change to what the store holds bumps `STORE_KEY`. Its store
test, which registers a store under a `previousKey` one version below
`STORE_KEY`, is the pattern the new store test follows.

## Approach

1. From the working-tree change, keep the identity headers, `src/usage.ts`, and
   the reconcile and refund support in `src/budget.ts` and `src/scheduler.ts`.
   Set `x-relay-kind` unconditionally from the hook's `kind`, outside the `estimate` guard, and `x-relay-agent` from a non-empty `event.agent` independently of whether an estimate exists, so a request that needs no estimate still carries both headers. Restore the committed body
   measurement (`measureBody`) and the committed classing, which take the
   hook's `kind`, together with their README passages and tests. Remove the untracked `test/parity.test.ts` and `test/fixtures/token-parity.json`, and restore `test/index.test.ts` to its committed content — reverting every working-tree rewrite of the committed `measureBody` tests as well as the `measureRequest` import and its `describe` block — together with the gateway copies they test.
2. Raise the version suffix of `STORE_KEY` in `src/store.ts` by one from the
   value it carries at implementation time, because the change alters the slot
   interface the store's schedulers hand out.
3. Restructure `finish` and `finishAux` in `src/index.ts` so the reconcile and
   success bookkeeping run inside a `try` whose `finally` calls `releaseEntry`.
   That keeps the standing repo rule that every acquired slot is released
   exactly once, even when `tap.finish()` or `slot.reconcile` throws. Guard the
   `reconcile` and `refund` calls with a `typeof ... === "function"` check, the
   way `src/store.ts` already guards older-build scheduler methods.
4. Ship order: this change goes live only after the relay serves a session it
   has no record of, so the first request of a large session is not refused.

**Out of scope:**

- Aligning the relay with the plugin's admission model and config, including its handling of a session it has no record of. That work belongs to the llm-gateway repository.

## Acceptance

- A plugin test sends a primary request and an auxiliary request through the hook and asserts that `x-relay-session`, `x-relay-kind` and `x-relay-agent` equal the hook's `sessionID`, `kind` and `agent`. The test includes a request with no budget and zero context capacity and asserts the same three headers.
- `rg 'measureRequest|tokenCosts|tokens::facts' src test README.md` in the package finds nothing, the committed measurement tests for `measureBody` pass unchanged, and `test/parity.test.ts` and `test/fixtures/token-parity.json` are absent.
- A plugin test completes a response whose usage reports `prompt_tokens` and `cached_tokens`, and asserts the bucket ends at the value the reconcile of the difference yields. A second test answers 429 and asserts the charge is returned.
- `git diff -- src/store.ts` shows the `STORE_KEY` version suffix raised by exactly one.
- A store test registers a store under the key one version below the new `STORE_KEY` and asserts that a fresh instance creates and registers a new store under `STORE_KEY`, leaving the older store untouched in its own slot.
- A plugin test drives a primary response to completion with a slot whose `reconcile` throws, and asserts the scheduler's active count returns to its value before admission.
- A plugin test drives a primary response and an auxiliary response with a slot that has only `release` (the older-build slot shape), and asserts both slots release.
