---
description: "Fix the smart-compacting request-state lost-update race: the context hook writes a pre-read spread back after awaits, overwriting concurrent response-hook writes."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2027-01-01T16:12:49Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Merge-write the request state

## Goal

Stop the `context` hook from overwriting concurrent request-state writes. It reads `readRequestState(sessionID)` and later writes the whole spread back, while the `http.response` hook updates the same record (`force`, `lastRejectionAt`) and preparation records `failedSummaryKey`; a write that lands between the read and the write is lost.

## Context

- In `src/index.ts` the `context` hook does `const requestState = (await readRequestState(sessionID)) ?? {}` and ends with `await writeRequestState(sessionID, { ...requestState, lastRequestAt: now, model: ..., instructionsHash: ..., firstMessageKey: ..., force: false })`.
- The `http.response` hook uses `updateRequestState(sessionID, (state) => ({ ...state, force: true, lastRejectionAt: clock() }))`; preparation records a failed fingerprint under `failedSummaryKey`.
- The request-state fields are described in [smart-compacting_plugin.md](smart-compacting_plugin.md); the preparation lifecycle is in [smart-compacting_warm-summary-request.md](smart-compacting_warm-summary-request.md).

## Approach

1. Write the context hook's fields through the same `updateRequestState` merge helper the response hook uses, so the merge happens inside the update rather than on a stale read.
2. Keep the `force` clear conditional on the substitution: [smart-compacting_force-flag-clear.md](smart-compacting_force-flag-clear.md) ships first and writes `force: false` only when `substitute` was true; the merge write carries that conditional clear rather than re-introducing today's unconditional `force: false`.
3. Add a test that interleaves a response-hook write between the context hook's read and write and asserts both `force`/`lastRejectionAt` and `lastRequestAt` survive.

**Out of scope:** changing the request-state key layout or its GC.

## Acceptance

- A test that interleaves `updateRequestState` between the context hook's read and write keeps both writes: the interleaved `context` call is a non-substituting one, so `force: true` and `lastRejectionAt` survive and `lastRequestAt` is updated.
- The context hook no longer writes a pre-read spread; `rg` shows the `writeRequestState` call replaced by the merge helper.
- `bun test` and `bun run typecheck` pass.
