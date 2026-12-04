---
description: "Close the request-concurrency-queue breaker when a 2xx response body is cancelled after the runtime consumed it, so a half-open circuit stops cycling probes forever."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-04T09:22:20Z
updated: 2026-12-04T10:05:04Z
status: ready
reported-by: Andreas Hoffmann
---

# Breaker never closes because successful bodies end as `response-cancel`

## Goal

A provider circuit that opened after repeated stalls closes again as soon as the provider serves a 2xx response, even when the runtime cancels the response body instead of reading it to `done`. A half-open circuit therefore stops cycling single probes and stops labelling every other request `breaker open`.

## Context

The plugin's response hook records recovery only when the wrapped body ends with `reason === "response-end"` and a 2xx status:

- `src/index.ts`, the `finish` closure inside the `http.response` hook: `if (reason === "response-end" && response.status >= 200 && response.status < 300) { recordSuccess(limit); limit?.scheduler.recordSuccess() }`.
- `src/scheduler.ts`, `createSlot().release`: a probe that ends without a verdict clears `probeInFlight` but leaves `openUntil` set, so the next request becomes a new probe.
- `src/scheduler.ts`, `recordSuccess`: the only path that clears `openUntil` and closes the circuit.

OpenCode 2.4.4 consumes the provider stream through `Stream.fromReadableStream` without `releaseLockOnEnd` (`packages/core/src/aisdk.ts`, `streamLanguage`). Effect's `Channel.fromReadableStream` installs a finalizer that calls `reader.cancel()` when `releaseLockOnEnd` is unset, so a normally completed response reaches the plugin as a body cancel, never as end-of-stream. The plugin therefore records `response-cancel` for healthy 200 responses and never calls `recordSuccess`.

A live run against the deployed plugin confirmed the mechanism: the status RPC reported `breaker: half-open`, `breakerRetryAfterMs: 0`, `stalls: 8`, one active probe and one waiter labelled `breaker`; an instrumented release log recorded 65 `response-cancel` reasons and zero `response-end`, with 31 of them carrying status 200. Restarting the harness reset the in-memory breaker to `closed`, which is why the symptom disappears on restart rather than being fixed.

The archived [half-open probe fix](archive/plugin_rcq-breaker-probe-and-recovery.md) made the probe slot-holding and the cooldown authoritative; it did not change what counts as recovery evidence, so it does not cover this defect.

## Approach

In `src/index.ts`, make a 2xx response count as recovery evidence when its body is cancelled after the runtime consumed output:

- Track whether the wrapped stream delivered at least one body chunk in its `pull` reader (a `delivered` flag set after a successful `reader.read()`).
- In `finish`, call the existing `recordSuccess(limit)` and `limit?.scheduler.recordSuccess()` for a 2xx status when `reason === "response-end"`, or when `reason === "response-cancel"` and `delivered` is true. Leave the 5xx and transport-stall paths unchanged.
- Keep a 2xx response cancelled before any chunk out of the recovery path, so an aborted request that produced no output does not close the circuit.

Extend the package `README.md` breaker bullet to state that a 2xx body the client cancels after data is recovery evidence, rewriting the existing statement in place rather than appending a second one.

**Out of scope:** Changing the Effect/OpenCode stream finalization itself; the plugin must recover under the runtime as it ships.

## Acceptance

- A plugin test passes: with the breaker open and the cooldown elapsed, a primary request returns status 200, one body chunk is read, and the body is then cancelled; the circuit reports `closed`, `stalls` resets to 0, and a request queued behind the probe is admitted.
- A plugin test passes: a 200 response whose body is cancelled before any chunk leaves the circuit `half-open` with `stalls` unreset, and a request queued behind that probe is admitted as the new half-open probe while the circuit stays `half-open`.
- The existing `response-end` success path still closes the circuit, and the 5xx/transport paths still open it.
- The package `README.md` breaker bullet states that a 2xx body cancelled after data counts as recovery, and no duplicate success statement remains.
- The package test suite and `tsc --noEmit` pass.
