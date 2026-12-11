---
description: "Fix request-concurrency-queue runtime edges: scheduler wait-mode arming and aging, context-ceiling validation, the stall counter, config-load guards, and budget/status integer edges."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-04T16:08:41Z
updated: 2026-12-07T20:11:13Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Harden the runtime and configuration edges

## Goal

A set of small but real edge defects across the scheduler, config loading, token budget, and status producer are fixed, each with a test. None is a design change; each closes a case where the code contradicts its own comment, its documented contract, or a sibling path.

## Context

- `src/scheduler.ts`, `open`: returns before its own `this.schedule()` when the mode is `wait`, so the comment that says schedule arms the cooldown timer describes a call that does not happen in that mode; the wait-mode wake-up falls back to the 2 s recheck.
- `src/scheduler.ts`, `fitsContext` and `reserveDelay`: `agingMs: 0` means "aging disabled" in `fitsContext` (it requires `this.aging > 0`) but "every waiter is already aged" in `reserveDelay` (it returns 0 when `aging <= 0`).
- `src/scheduler.ts`, the constructor and `reconfigure`: the constructor accepts `contextCeiling < contextCapacity` and keeps the larger capacity; `reconfigure` clamps the capacity down to the ceiling. `resolveScheduler` never compares the two, and only `saveConfig` rejects that pair.
- `src/scheduler.ts`, `recordStall`: increments `stalls` before the cooldown early-return, so a straggler stall the method's own doc says is suppressed still raises the counter `SchedulerStatus.stalls` documents as consecutive stalls toward the threshold.
- `src/index.ts`, `resolveSubagents`: rejects `max: 0`, while `src/rpc.ts` documents "`max: 0` means fan-out gating is off", `configSnapshot` emits 0 for a store with no gate, and `saveConfig` deletes the section on 0. The rejection is reached unguarded at setup. Removing it lets a `max: 0` file load as no gate, and a genuine reload then reaches `src/store.ts` `adoptStore`'s genuine-reload branch, which sets `existing.subagents = undefined` without calling `cancelAll`, so a launch already queued on `gate.acquire` hangs; `tasks/archive/rcq_subagent-gate-lifecycle.md` owns that cancellation.
- `src/index.ts`, the `setup` call to `loadConfigFile`: unguarded, so a malformed or half-written config file rejects setup; the re-read path guards the same call.
- `src/index.ts`, `resolveProviderLimits`: a `providers` value that is neither an array nor an object matches neither branch, so the map stays empty and the plugin loads gating nothing.
- `src/index.ts`, `isCapacityPressure`: reads the 429 body with no timeout or cancellation, so a stalled 429 body leaves the `http.response` hook pending and the slot held.
- `src/store.ts`, `releaseStore`: the doc says a `true` return means the registry was cleared, but the grace path returns `true` with the store still registered.
- `src/budget.ts`, `reconfigure`: rewrites `refillPerMs` without first calling `refill`, so the interval since `lastRefill` is credited at the new rate.
- `src/budget.ts`, `spend`: accepts a negative `tokens` and adds them, with no upper clamp to `capacity`.
- `src/rpc.ts`, `providerStatusSchema`: declares `tokensCapacity` and `tokensPausedUntil` as integers, but `summaryOf` reports them unfloored.

## Approach

- **Scheduler:** call `this.schedule()` on every `open` path, including `wait` mode, so the cooldown remainder arms the timer. `agingMs: 0` means aging is disabled in both gates: `fitsContext` keeps the context cap strict (it already requires `this.aging > 0`), and `reserveDelay` returns the refill wait rather than 0, so a disabled aging window lifts the reserve on refill alone. Reject `contextCeiling < contextCapacity` in `resolveScheduler` only when both values are above zero, matching `saveConfig`'s guard and the `contextCeiling: 0` fixed-cap sentinel `shrinkContext` reads, and clamp in the constructor the same way `reconfigure` does. Move `this.stalls += 1` after the cooldown early-return so a straggler stall does not raise the reported counter.
- **Config:** in `resolveSubagents`, treat `max: 0` as "off" and return `undefined`, relying on `tasks/archive/rcq_subagent-gate-lifecycle.md` landing first: its `cancelAll` in `applyConfig` and in `adoptStore`'s genuine-reload branch is what rejects a launch already queued on the dropped gate, so a `max: 0` reload strands nothing. This task does not repeat that `cancelAll`, which would edit the same `src/store.ts` lines the sibling owns. In `setup`, initialise the logger from `options.log ?? envLog()` before the guarded load, wrap `loadConfigFile` in a `try`/`catch` that logs the failure and continues with no file config (matching the re-read path), and once the load returns a file, refine the logger to `options.log ?? fileConfig.log ?? envLog()` so a file's `log` still takes effect. In `resolveProviderLimits`, throw a clear error when `providers` is neither an array nor an object.
- **429 body read:** bound `isCapacityPressure` with a fixed `CAPACITY_BODY_TIMEOUT_MS = 250` module constant in `src/index.ts`, racing the clone-body read against that timer; on expiry cancel the clone reader, catch the abandoned read's rejection, and treat the response as capacity pressure, so a stalled 429 body cannot hold the hook past a quarter second.
- **Store and budget:** correct the `releaseStore` doc to say the grace path keeps the store adoptable. Call `refill(now)` before rewriting `refillPerMs` in `reconfigure`. Clamp `spend` to `[0, capacity]` and ignore a negative argument.
- **Status producer:** floor `tokensCapacity` and round `tokensPausedUntil` where `summaryOf` builds the provider record, so the published integers match the schema.

**Out of scope:** Changing the `parseRetryAfter` overload that treats an absent header and `Retry-After: 0` both as 0; the review accepted that as a one-second tradeoff.

## Acceptance

- A scheduler test passes: a `wait`-mode waiter on a two-slot scheduler queued behind a half-open probe whose stall re-opens the circuit while the probe keeps its slot past the cooldown end, with the waiter held by the breaker gate alone and a cooldown below the 2 s recheck, is admitted at the cooldown remainder rather than on the stale 2 s recheck; `agingMs: 0` leaves the context cap strict and holds a small request behind a waiting large one until the bucket refills (the test flips: today's zero setting admits it at once); a `contextCeiling < contextCapacity` pair with both values above zero is rejected by `resolveScheduler`, while `contextCeiling: 0` with a nonzero `contextCapacity` still resolves and keeps the cap fixed; a scheduler constructed directly with `{ contextCapacity: 500_000, contextCeiling: 400_000 }` reports `status().contextCapacity` of `400_000`; a straggler stall during the cooldown leaves `stalls` unchanged.
- A config test passes: `subagents.max: 0` resolves to no gate instead of throwing; a malformed config file leaves the plugin loaded with defaults and logs the load failure; a file with `log: true` still enables the plugin log; a non-array, non-object `providers` value raises a clear error.
- The reload half of the `max: 0` path is a dependency, not this task's deliverable. This task proves the config half with the config test above (`subagents.max: 0` resolves to no gate instead of throwing). A genuine reload through `adoptStore` that drops the `subagents` section, with a launch already waiting, is delivered and proven by `tasks/archive/rcq_subagent-gate-lifecycle.md` when that sibling task lands; its `cancelAll` and its store test stay there and are not repeated here, because `adoptStore` receives already-resolved `SubagentGateOptions` and cannot tell `max: 0` from a dropped section.
- A plugin test passes: a 429 whose body never emits a chunk settles the `http.response` hook within 500 ms of the hook call — a test tolerance around the `CAPACITY_BODY_TIMEOUT_MS` cut-off — and releases the request's slot, while a 429 body that arrives inside the `CAPACITY_BODY_TIMEOUT_MS` bound is still classified by its `error.code` (a delayed `burst_protection` body pauses the bucket rather than counting as capacity pressure).
- A store test passes: `src/store.ts` carries one JSDoc block above `releaseStore` — a source-scan assertion in `test/store.test.ts` finds no occurrence of `the process-wide registry was cleared` — and that block describes the grace path and states that `releaseStore` returns `true` once the last holder releases, before the grace timer fires. A budget test passes: `reconfigure` does not invent tokens across the pre-change interval; a `spend(-1)` from a partially-spent bucket at a fixed `now` leaves `available` unchanged, proving the negative argument is ignored rather than added back; and a `spend` above `capacity` leaves `available` at `0`, never negative.
- A status test passes: `tokensCapacity` and `tokensPausedUntil` are integers for a fractional capacity and a fractional `Retry-After`.
- The package `bun test` and `tsc --noEmit` pass.
