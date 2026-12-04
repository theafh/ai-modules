---
description: "Fix request-concurrency-queue runtime edges: scheduler wait-mode arming and aging, context-ceiling validation, the stall counter, config-load guards, and budget/status integer edges."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-04T16:08:41Z
updated: 2026-12-04T16:08:41Z
status: open
reported-by: Andreas Hoffmann
---

# Harden the runtime and configuration edges

## Goal

A set of small but real edge defects across the scheduler, config loading, token budget, and status producer are fixed, each with a test. None is a design change; each closes a case where the code contradicts its own comment, its documented contract, or a sibling path.

## Context

- `src/scheduler.ts`, `open`: returns before its own `this.schedule()` when the mode is `wait`, so the comment that says schedule arms the cooldown timer describes a call that does not happen in that mode; the wait-mode wake-up falls back to the 2 s recheck.
- `src/scheduler.ts`, `fitsContext` and `reserveDelay`: `agingMs: 0` means "aging disabled" in `fitsContext` (it requires `this.aging > 0`) but "every waiter is already aged" in `reserveDelay` (it returns 0 when `aging <= 0`).
- `src/scheduler.ts`, the constructor and `reconfigure`: the constructor accepts `contextCeiling < contextCapacity` and keeps the larger capacity; `reconfigure` clamps the capacity down to the ceiling. `resolveScheduler` never compares the two, and only `saveConfig` rejects that pair.
- `src/scheduler.ts`, `recordStall`: increments `stalls` before the cooldown early-return, so a straggler stall the method's own doc says is suppressed still raises the counter `SchedulerStatus.stalls` documents as consecutive stalls toward the threshold.
- `src/index.ts`, `resolveSubagents`: rejects `max: 0`, while `src/rpc.ts` documents "`max: 0` means fan-out gating is off", `configSnapshot` emits 0 for a store with no gate, and `saveConfig` deletes the section on 0. The rejection is reached unguarded at setup.
- `src/index.ts`, the `setup` call to `loadConfigFile`: unguarded, so a malformed or half-written config file rejects setup; the re-read path guards the same call.
- `src/index.ts`, `resolveProviderLimits`: a `providers` value that is neither an array nor an object matches neither branch, so the map stays empty and the plugin loads gating nothing.
- `src/index.ts`, `isCapacityPressure`: reads the 429 body with no timeout or cancellation, so a stalled 429 body leaves the `http.response` hook pending and the slot held.
- `src/store.ts`, `releaseStore`: the doc says a `true` return means the registry was cleared, but the grace path returns `true` with the store still registered.
- `src/budget.ts`, `reconfigure`: rewrites `refillPerMs` without first calling `refill`, so the interval since `lastRefill` is credited at the new rate.
- `src/budget.ts`, `spend`: accepts a negative `tokens` and adds them, with no upper clamp to `capacity`.
- `src/rpc.ts`, `providerStatusSchema`: declares `tokensCapacity` and `tokensPausedUntil` as integers, but `summaryOf` reports them unfloored.

## Approach

- **Scheduler:** call `this.schedule()` on every `open` path, including `wait` mode, so the cooldown remainder arms the timer. Make `agingMs: 0` mean "aging disabled" in both gates: keep `fitsContext` strict and change `reserveDelay` so a zero setting returns the refill wait rather than 0. Reject `contextCeiling < contextCapacity` in `resolveScheduler` and clamp in the constructor the same way `reconfigure` does. Move `this.stalls += 1` after the cooldown early-return so a straggler stall does not raise the reported counter.
- **Config:** in `resolveSubagents`, treat `max: 0` as "off" and return `undefined`. Wrap `setup`'s `loadConfigFile` call in a `try`/`catch` that logs and continues with no file config, matching the re-read path. In `resolveProviderLimits`, throw a clear error when `providers` is neither an array nor an object.
- **429 body read:** bound `isCapacityPressure` with a timeout that cancels the clone reader and treats the response as capacity pressure on expiry, so a stalled 429 body cannot hold the hook.
- **Store and budget:** correct the `releaseStore` doc to say the grace path keeps the store adoptable. Call `refill(now)` before rewriting `refillPerMs` in `reconfigure`. Clamp `spend` to `[0, capacity]` and ignore a negative argument.
- **Status producer:** floor `tokensCapacity` and round `tokensPausedUntil` where `summaryOf` builds the provider record, so the published integers match the schema.

**Out of scope:** Changing the `parseRetryAfter` overload that treats an absent header and `Retry-After: 0` both as 0; the review accepted that as a one-second tradeoff.

## Acceptance

- A scheduler test passes: a `wait`-mode request is admitted at the cooldown remainder rather than on the 2 s recheck; `agingMs: 0` leaves the context cap strict and the reserve unheld; a `contextCeiling < contextCapacity` pair is rejected by `resolveScheduler`; a straggler stall during the cooldown leaves `stalls` unchanged.
- A config test passes: `subagents.max: 0` resolves to no gate instead of throwing; a malformed config file leaves the plugin loaded with defaults; a non-array, non-object `providers` value raises a clear error.
- A plugin test passes: a 429 whose body stalls does not leave the response hook pending past the timeout, and the request's slot is released.
- A store test passes: `releaseStore`'s doc and return match the grace path. A budget test passes: `reconfigure` does not invent tokens across the pre-change interval, and `spend(-1)` and `spend` above capacity keep `available` within `[0, capacity]`.
- A status test passes: `tokensCapacity` and `tokensPausedUntil` are integers for a fractional capacity and a fractional `Retry-After`.
- The package `bun test` and `tsc --noEmit` pass.
