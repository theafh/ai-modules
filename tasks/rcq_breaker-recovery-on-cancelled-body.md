---
description: "Close the request-concurrency-queue breaker on a 2xx body cancelled after data, and prune an auxiliary attempt record on either completion, so a half-open circuit recovers and retries stay correct."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-04T09:22:20Z
updated: 2026-12-04T16:08:41Z
status: checked
reported-by: Andreas Hoffmann
---

# A cancelled 2xx body must close the breaker, and an auxiliary record must prune on either completion

## Goal

A provider circuit that opened after repeated stalls closes again as soon as the provider serves a 2xx response, even when the runtime cancels the response body instead of reading it to `done`. A half-open circuit therefore stops cycling single probes and stops labelling every other request `breaker open`.

The auxiliary wrapper's attempt record must prune on either completion path. If the runtime delivers an auxiliary body the same way it delivers a primary body (the same AI SDK stream path; this is not separately measured), a completed 2xx auxiliary body arrives as `response-cancel`, and the wrapper currently drops its record only on `response-end`, so every successful title, compaction, or generate request keeps a stale record and a later retry consumes that record instead of releasing the primary. The fix prunes on `response-end` or on `response-cancel` after a delivered chunk, so it is correct whether or not the runtime cancels auxiliary bodies.

## Context

The plugin's response hook records recovery only when the wrapped body ends with `reason === "response-end"` and a 2xx status:

- `src/index.ts`, the `finish` closure inside the `http.response` hook: `if (reason === "response-end" && response.status >= 200 && response.status < 300) { recordSuccess(limit); limit?.scheduler.recordSuccess() }`.
- `src/scheduler.ts`, `createSlot().release`: a probe that ends without a verdict clears `probeInFlight` but leaves `openUntil` set, so the next request becomes a new probe.
- `src/scheduler.ts`, `recordSuccess`: the only path that clears `openUntil` and closes the circuit.

OpenCode 2.4.4 consumes the provider stream through `Stream.fromReadableStream` without `releaseLockOnEnd` (`packages/core/src/aisdk.ts`, `streamLanguage`). Effect's `Channel.fromReadableStream` installs a finalizer that calls `reader.cancel()` when `releaseLockOnEnd` is unset, so a normally completed response reaches the plugin as a body cancel, never as end-of-stream. The plugin therefore records `response-cancel` for healthy 200 responses and never calls `recordSuccess`.

A live run against the deployed plugin confirmed the mechanism: the status RPC reported `breaker: half-open`, `breakerRetryAfterMs: 0`, `stalls: 8`, one active probe and one waiter labelled `breaker`; an instrumented release log recorded 65 `response-cancel` reasons and zero `response-end`, with 31 of them carrying status 200. Restarting the harness reset the in-memory breaker to `closed`, which is why the symptom disappears on restart rather than being fixed.

The archived [half-open probe fix](archive/rcq_breaker-probe-and-recovery.md) made the probe slot-holding and the cooldown authoritative; it did not change what counts as recovery evidence, so it does not cover this defect.

## Approach

In `src/index.ts`, make a 2xx response count as recovery evidence when its body is cancelled after the runtime consumed output:

- Track whether the wrapped primary stream delivered at least one body chunk in its `pull` reader: set a `delivered` flag only when `reader.read()` resolves with `done: false` and a non-empty chunk. A `done: true` read on an empty body must not set it, so a body cancelled before any chunk stays out of the recovery path.
- In `finish`, call the existing `recordSuccess(limit)` and `limit?.scheduler.recordSuccess()` for a 2xx status when `reason === "response-end"`, or when `reason === "response-cancel"` and `delivered` is true. Leave the 5xx and transport-stall paths unchanged.
- Keep a 2xx response cancelled before any chunk out of the recovery path, so an aborted request that produced no output does not close the circuit.

In the same `http.response` hook, make the auxiliary wrapper's `finishAux` prune its recorded attempt on a cancelled 2xx body that delivered a chunk:

- Track `delivered` in the auxiliary wrapper's `pull` reader with the same `done: false` rule.
- In `finishAux`, call `dropAttempt(event.sessionID, event.model.providerID, recorded)` for `reason === "response-end"`, or for `reason === "response-cancel"` when `delivered` is true. Keep the record for `response-error` and for a cancel before any chunk, so the retry that follows a failed auxiliary request still consumes its own record.
- Keep the existing 2xx-without-body prune unchanged.
- This prune is safe whether the runtime cancels or reads an auxiliary body to `done`; the runtime's auxiliary-body completion was not separately measured, so the test drives the cancel path directly rather than asserting the runtime emits it.

Extend the package `README.md` breaker bullet to state that a 2xx body the client cancels after data is recovery evidence, rewriting the existing statement in place rather than appending a second one. State in the retry or auxiliary passage that a completed 2xx auxiliary body prunes its record on the same cancel path.

**Out of scope:** Changing the Effect/OpenCode stream finalization itself; the plugin must recover under the runtime as it ships.

## Acceptance

- A plugin test passes: with the breaker open and the cooldown elapsed, a primary request returns status 200, one body chunk is read, and the body is then cancelled; the circuit reports `closed`, `stalls` resets to 0, and a request queued behind the probe is admitted.
- A plugin test passes: a 200 response whose body is cancelled before any chunk leaves the circuit `half-open` with `stalls` unreset, and a request queued behind that probe is admitted as the new half-open probe while the circuit stays `half-open`.
- A plugin test passes: a primary request, then an auxiliary 2xx request whose body is read for one chunk and then cancelled, then a retry in the same session; the retry consumes the primary record and releases its slot, proving the auxiliary record was pruned on the cancel path. The test drives the cancel path directly; it does not assert the runtime emits an auxiliary cancel.
- A plugin test passes: a 2xx auxiliary body cancelled before any chunk keeps its attempt record, so a later auxiliary retry consumes its own record and leaves a streaming primary held.
- The existing test that cancels a 2xx body asserts breaker state (`breaker` and `stalls`), not only that the freed slot admits the next request, so it can observe the recovery defect.
- The existing `response-end` success path still closes the circuit, and the 5xx/transport paths still open it.
- The package `README.md` breaker bullet states that a 2xx body cancelled after data counts as recovery, and no duplicate success statement remains.
- The package test suite and `tsc --noEmit` pass.
