---
description: "Fix the request-concurrency-queue subagent gate: cancel queued launches when it is turned off, count duplicate permits, and bound its bookkeeping."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-04T16:08:41Z
updated: 2026-12-04T16:08:41Z
status: open
reported-by: Andreas Hoffmann
---

# Harden the subagent gate lifecycle and accounting

## Goal

The live-child fan-out gate no longer strands queued launches when it is turned off, counts two permits bound to one child session separately, and keeps its `endedEarly` and eviction bookkeeping bounded and correct. The panel's `live` count matches the documented meaning (child sessions holding a permit).

## Context

- `src/store.ts`, `applyConfig` and `adoptStore`: a save that clears the `subagents` section sets `store.subagents = undefined`; a genuine reload whose file dropped the section does the same. Nothing calls `cancelAll` on the dropped gate, and the orphan is unreachable because `releaseSession` and teardown both read `store.subagents`. A launch waiting on `gate.acquire` then hangs.
- `src/subagents.ts`, `bind`: `this.live.add(sessionID)` on a `Set<string>` with no membership check. Two permits bound to one session ID (the module's own `extractSessionID` doc concedes the parent-ID route) collapse to one entry; `liveCount` is `live.size + pending`, and one `releaseSession` deletes the shared entry and serves the queue, admitting past `max`.
- `src/subagents.ts`, `releaseSession` and the 256-entry eviction: `endedEarly` records any session ID while `pending > 0` and is only cleared by a matching `bind`, `cancelAll`, or eviction; the eviction can drop an entry whose bind is still outstanding.
- `src/subagents.ts`, `findSessionID`: follows `Object.values` insertion order with no key preference below the top-level `sessionID` and `metadata.sessionID`.
- `src/subagents.ts`, `SubagentStatus.live` doc: says "Child sessions currently holding a permit", but `status().live` returns `liveCount`, which includes unbound launches.
- Prior art: [subagent gate fairness](archive/rcq_subagent-gate-fairness.md) fixed FIFO service, drain, and the recheck timer; it did not cover gate removal or duplicate binds.

## Approach

- **Cancel a dropped gate.** In `src/store.ts`, before replacing `store.subagents` with `undefined` (both in `applyConfig` and in the genuine-reload branch of `adoptStore`), call `cancelAll` on the gate with a clear reason, so every queued launch rejects instead of hanging. Add a test that a launch waiting when the section is cleared settles.
- **Count duplicate permits.** Change `live` from `Set<string>` to `Map<string, number>` and increment on `bind`, decrement on `releaseSession`, so two permits bound to one ID count twice and one idle event frees one. Update `liveCount`, `liveSessionIDs`, and the `calling` computation in `src/store.ts`. Add a test that two permits bound to one ID admit and release independently.
- **Bound `endedEarly`.** Record an ended session only while a launch is pending, and clear `endedEarly` when `pending` reaches 0; skip an eviction candidate whose bind may still be outstanding. Add a test that a long run of unrelated idle events does not grow the set without bound.
- **Prefer an explicit id key.** In `findSessionID`, at each object level try a key named `id` or `sessionID` before walking insertion order. Add a test with a nested parent object ordered before the child.
- **Align the `live` field.** Make `status().live` report `this.live.size` (bound children) and keep `liveCount` for admission, so the panel and the doc agree. Add a test that an unbound launch does not raise the reported `live`.

**Out of scope:** Changing the subagent tool's return shape or the runtime's session-ID format.

## Acceptance

- A store test passes: clearing the `subagents` section while a launch waits rejects that launch instead of leaving it pending.
- A gate test passes: two permits bound to one session ID count as two live children, and one `releaseSession` frees one, leaving the other held.
- A test passes: repeated idle events for sessions that never bind do not grow `endedEarly` without bound, and an eviction never drops a bind that is still outstanding.
- A test passes: `findSessionID` prefers an `id`/`sessionID` key over an earlier nested parent ID.
- A test passes: an unbound launch does not raise `status().live`.
- The package `bun test` and `tsc --noEmit` pass.
