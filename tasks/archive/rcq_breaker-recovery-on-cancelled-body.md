---
description: "Close the request-concurrency-queue breaker on a 2xx body cancelled after data, and prune an auxiliary attempt record on either completion, so a half-open circuit recovers and retries stay correct."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-04T09:22:20Z
updated: 2026-12-06T14:54:46Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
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

The archived [half-open probe fix](rcq_breaker-probe-and-recovery.md) made the probe slot-holding and the cooldown authoritative; it did not change what counts as recovery evidence, so it does not cover this defect.

## Approach

In `src/index.ts`, make a 2xx response count as recovery evidence when its body is cancelled after the runtime consumed output:

- Track whether the wrapped primary stream delivered at least one body chunk in its `pull` reader: set a `delivered` flag only when `reader.read()` resolves with `done: false` and a non-empty chunk. A `done: true` read on an empty body must not set it, so a body cancelled before any chunk stays out of the recovery path.
- In `finish`, call the existing `recordSuccess(limit)` and `limit?.scheduler.recordSuccess()` for a 2xx status when `reason === "response-end"`, or when `reason === "response-cancel"` and `delivered` is true. Leave the 5xx and transport-stall paths unchanged.
- Keep a 2xx response cancelled before any chunk out of the recovery path, so an aborted request that produced no output does not close the circuit.

In the same `http.response` hook, make the auxiliary wrapper's `finishAux` treat a cancelled 2xx body that delivered a chunk as a completed attempt and as recovery evidence, because the auxiliary lane can hold the probe:

- Track `delivered` in the auxiliary wrapper's `pull` reader with the same `done: false` rule.
- In `finishAux`, for a 2xx status, call `recordSuccess(limit)`, `limit?.scheduler.recordSuccess()`, and `dropAttempt(event.sessionID, event.model.providerID, recorded)` when `reason === "response-end"` or when `reason === "response-cancel"` and `delivered` is true, so an auxiliary probe that completes on the cancel path closes the circuit instead of leaving it half-open. Keep the record for `response-error` and for a cancel before any chunk, so the retry that follows a failed auxiliary request still consumes its own record.
- Rewrite the `http.response` auxiliary branch's comment block in `src/index.ts` in place so it describes the new guard, replacing the sentence "A 2xx completion is recovery evidence and spends the auxiliary's own record, because a retry follows a 2xx whose body fails mid-stream. An error status, a failed body, or a cancelled body keeps the record: the retry that follows the failed auxiliary request must consume its own record, not the primary's." with "A 2xx body that ends, or that is cancelled after delivering a chunk, is recovery evidence and spends the auxiliary's own record. An error status, a failed body, and a cancel before any chunk keep the record: the retry that follows the failed auxiliary request must consume its own record, not the primary's." Keep the block as one account of the guard rather than a second appended sentence.
- Leave a 2xx response that arrives with no body out of the recovery path in both lanes: it delivered no chunk, the same condition that keeps a cancel-before-chunk out of recovery, so it releases its slot and, in the auxiliary lane, drops its recorded attempt without recording success. The existing `an auxiliary response that arrives with no body releases its slot through http.response` test keeps proving that release.
- This prune is safe whether the runtime cancels or reads an auxiliary body to `done`; the runtime's auxiliary-body completion was not separately measured, so the test drives the cancel path directly rather than asserting the runtime emits it.

Extend the package `README.md` breaker bullet to state that a 2xx body the client cancels after data is recovery evidence, rewriting the existing statement in place rather than appending a second one. Rewrite the retry bullet — the one beginning "A retry releases the newest attempt recorded for that session and provider." — in place so it states that a completed 2xx auxiliary body prunes its own record and the following retry therefore releases the primary record, and that the shadowing case it describes now applies only to an auxiliary request that keeps its record: while it is in flight, on `response-error`, on a cancel before any chunk, and on a non-2xx body completion.

**Out of scope:** Changing the Effect/OpenCode stream finalization itself; the plugin must recover under the runtime as it ships.

## Acceptance

- A plugin test passes: with the breaker open and the cooldown elapsed, a primary request returns status 200, one body chunk is read, and the body is then cancelled; the circuit reports `closed`, `stalls` resets to 0, and a request queued behind the probe is admitted.
- A plugin test passes: a 200 response whose body is cancelled before any chunk leaves the circuit `half-open` with `stalls` unreset, and a request queued behind that probe is admitted as the new half-open probe while the circuit stays `half-open`.
- A plugin test passes: a primary request, then an auxiliary 2xx request whose body is read for one chunk and then cancelled, then a retry in the same session; the retry consumes the primary record and releases its slot, proving the auxiliary record was pruned on the cancel path. The test drives the cancel path directly; it does not assert the runtime emits an auxiliary cancel.
- A plugin test passes: a 2xx auxiliary body cancelled before any chunk keeps its attempt record, so a later auxiliary retry consumes its own record and leaves a streaming primary held.
- A plugin test passes: with the breaker open and the cooldown elapsed, an auxiliary 2xx request takes the probe, one body chunk is read, and the body is then cancelled; the circuit reports `closed`, `stalls` resets to 0, and a queued primary request is admitted as an ordinary request rather than as another probe.
- The existing test that cancels a 2xx body is upgraded so it can observe the recovery defect: it opens the breaker with a stalled retry under `breaker: { threshold: 1, cooldownMs: 50, mode: "wait" }`, lets the cooldown elapse so the circuit reads `half-open`, issues the request whose body will be cancelled, reads one body chunk, cancels the body, and then asserts the circuit reports `closed` with `stalls` 0 while the request queued behind that probe is admitted.
- The existing `response-end` success path still closes the circuit, and the 5xx/transport paths still open it.
- The package `README.md` breaker bullet states that a 2xx body cancelled after data counts as recovery, and no duplicate success statement remains.
- The package `README.md` retry bullet states that a completed 2xx auxiliary body prunes its own record so a later retry releases the primary record, and names every shadowing case the Approach enumerates for an auxiliary request which keeps its record.
- The package test suite and `tsc --noEmit` pass.
