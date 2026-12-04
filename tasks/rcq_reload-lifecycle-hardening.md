---
description: "Fix the request-concurrency-queue reload/dispose lifecycle: release a post-reload waiter's slot, keep one limiter set after a failed adoption, and apply the file's budgets on reload."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-04T16:08:41Z
updated: 2026-12-04T16:08:41Z
status: open
reported-by: Andreas Hoffmann
---

# Harden the store reload and dispose lifecycle

## Goal

Three defects in the process-wide store's reload and dispose path are fixed:

1. A request queued when a plugin instance disposes can be admitted after the reload into the unloaded instance's hook frame, where no later instance can reach the entry it creates; the fix makes that entry releasable by the adopting instance, so the slot is not held when the disposing instance's response hook no longer fires.
2. A failed store adoption deletes the shared registry slot and returns the same incompatible store unregistered, so the next instance creates a second store and the process runs two independent limiter sets.
3. A genuine plugin reload ignores the config file's token budgets and scheduler settings; the next save then overwrites the file with the store's stale values.

After the fix, a reload preserves queued work without leaking a slot, a failed adoption leaves exactly one limiter set, and a genuine reload applies the settings the file holds.

## Context

- `src/index.ts`, the dispose closure returned from `setup`: it sets `beginDrain` only when `store.refcount <= 1`, then releases sessions by iterating `bySession.keys()`. `bySession` is populated only by `addEntry`, which runs after `await limit.scheduler.acquire(...)` resolves, so a waiter whose session holds no entry is not released. `releaseSession` itself notes that "A waiting request is not in `bySession` until it holds a slot". The dispose path releases every entry it can see manually, which implies the disposing instance's response hook no longer releases entries; that implication is what makes the entry the resumed waiter creates unreachable.
- `src/store.ts`, `adoptStore`: the existing-store branch calls `endDrain` on every provider whenever an existing store is adopted, with no check on which instance owns the surviving waiters. Its `catch` does `delete registry()[STORE_KEY]` and then falls through to `existing.refcount += 1; return existing`.
- `src/store.ts`, `releaseStore`: the grace path keeps the store registered for `reloadGraceMs` so a reload can adopt it; teardown cancels queued waiters with `cancelAll` but cannot release an active slot.
- `src/store.ts`, `adoptStore` genuine-reload branch: only `subagents`/`hostAware` and `adaptive` follow the new configuration; `budgets` and `schedulerConfig` are used only in the `createStore` call.
- `src/index.ts`, `configSnapshot`: reports token budgets from `limit.scheduler.budgetConfig` and scheduler settings from the first provider's live scheduler, so the dialog and the next save read the store, not the file.
- Prior art: [admission defects and panel truth](archive/rcq_admission-defects-and-panel-truth.md) and [config validation and save](archive/rcq_config-validation-and-save.md) fixed adjacent save and reload behaviour; neither covers a waiter admitted into a disposing frame. [Live config reporting](archive/rcq_live-config-reporting.md) established the genuine-reload rule this task extends: a genuine reload adopts a changed `adaptive` flag and a removed `subagents` section, while a second live location keeps the first instance's values.

The README's reload bullet and `test/store.test.ts`'s reload-grace test both promise that a waiter of a session holding no entry survives the grace and is served on adoption. That promise is the constraint the first fix must keep.

## Approach

**Keep the survivor promise and make the entry releasable.** Move the per-session entry bookkeeping (`bySession`, `attempts`, `bodyMeasure`, `resetGeneration`) from the instance closure into the process-wide store, or hand it to the adopting instance when `adoptStore` returns. The adopting instance's `releaseSession`, retry path, and teardown then reach the entry the resumed waiter creates. Do not simply cancel every survivor at the last release: the README and `test/store.test.ts` promise those waiters are served, so cancellation would break a shipped guarantee. Add a test that a reload adopts a queued waiter and the admitted entry is released by the adopting instance's idle/delete/retry path.

**Replace the incompatible store in the catch.** In `adoptStore`'s `catch`, build and register a fresh store through the same `createStore` path and return it, or re-register the existing store after clearing the drain flags. Keep the genuine-reload bookkeeping (dispose-timer clear, mismatch report, subagent ceiling) that runs before the `try`. Add a test that a throwing `endDrain` leaves exactly one registered store and that a later `adoptStore` reuses it.

**Apply the file's budgets and scheduler settings on a genuine reload.** In the genuine-reload branch, reconfigure each provider's budget through the fill-preserving `reconfigureBudget` and apply `schedulerConfig` through the same in-place path `applyConfig` uses, before returning the store. Keep a live second location's first-instance-wins behaviour unchanged. Add a test that a genuine reload with a changed budget and scheduler setting applies both and a subsequent `configSnapshot` reports them.

**Out of scope:** Cross-process coordination; the store remains one per server process. Changing the provider-set restart rule, which `applyConfig` already reports through `restartRequired`.

## Acceptance

- A plugin test passes: with `reloadGraceMs` above zero, a request queues behind a held slot, the holding instance disposes, a new instance adopts the store, the queued request is admitted, and its slot is released by the new instance's idle or retry path.
- A store test passes: an incompatible store whose `endDrain` throws leaves exactly one store registered, and a second `adoptStore` returns that same store rather than creating a new one.
- A store test passes: a genuine reload with a changed token budget and a changed scheduler setting applies both, and `configSnapshot` reports the new values; a second live location still keeps the first instance's values.
- The existing reload-grace test still passes unchanged, proving the survivor promise is preserved.
- The package `bun test` and `tsc --noEmit` pass.
