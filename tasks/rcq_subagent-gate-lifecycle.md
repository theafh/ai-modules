---
description: "Fix the request-concurrency-queue subagent gate: cancel queued launches when it is turned off, count duplicate permits, and bound its bookkeeping."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-04T16:08:41Z
updated: 2026-12-05T21:50:15Z
status: ready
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
- **Count duplicate permits.** Change `live` from `Set<string>` to `Map<string, number>` and increment on `bind`, decrement in every place a bound permit is freed: `releaseSession` and `createPermit`'s `release()`, which today runs `else if (child) this.live.delete(child)` (`src/subagents.ts`). Each decrement removes the key at zero, so two permits bound to one ID count twice and one release frees one. Update `liveCount`, `liveSessionIDs`, and the `calling` computation in `src/store.ts`. Add a test that two permits bound to one ID admit and release independently, and a test that releasing one of two bound permits frees exactly one.
- **Bound `endedEarly`.** Record an ended session only while a launch is pending, and clear `endedEarly` when `pending` reaches 0. Keep the 256-entry cap with oldest-first eviction: an eviction may drop an entry whose bind is still outstanding, and a session whose entry was evicted holds its permit until its next idle event. Add a test that a long run of unrelated idle events does not grow the set without bound, and a test that a session whose `endedEarly` entry was evicted still holds its permit until its next idle event.
- **Prefer an explicit id key.** In `findSessionID`, at each object level try a key named `id` or `sessionID` before walking insertion order. Add a test whose fixture is one object that carries a parent session ID under an earlier-valued key beside its own `id` key, so insertion order would reach the parent ID first and the per-level preference is what returns the child.
- **Align the `live` field.** Make `status().live` report `this.live.size` (bound children) and keep `liveCount` for admission, so the panel and the doc agree. Add a test that an unbound launch does not raise the reported `live`.

**Out of scope:** Changing the subagent tool's return shape or the runtime's session-ID format; guaranteeing that an eviction never drops an `endedEarly` entry whose bind is still outstanding, because `acquire` holds the parent's session ID while the child's ID is known only at `bind`, so the gate cannot tell which entry an outstanding bind needs and a session whose entry was evicted holds its permit until its next idle event.

## Acceptance

- A store test passes: an `applyConfig` save that clears the `subagents` section while a launch waits rejects that launch instead of leaving it pending.
- A store test passes: a genuine reload through `adoptStore` whose configuration drops the `subagents` section, with a launch already waiting, rejects that launch instead of leaving it pending.
- A gate test passes: two permits bound to one session ID raise the gate's `liveCount` to 2 while `status().live` reports 1 bound child, and one `releaseSession` frees one permit, leaving `liveCount` at 1 with that child still holding the other.
- A gate test passes: an idle event recorded for a session while a launch is pending, followed by that permit's release so `pending` reaches 0, clears `endedEarly`, so a later acquire that binds that same session ID keeps its permit live (`liveCount` 1).
- A gate test passes: with one launch pending throughout, more than 256 recorded idle events for sessions that never bind leave `endedEarly` holding 256 entries, the oldest evicted first.
- A gate test passes: a session whose `endedEarly` entry was evicted by the cap still holds its permit until its next idle event.
- A test passes: `findSessionID` prefers an `id`/`sessionID` key over an earlier nested parent ID.
- A test passes: an unbound launch does not raise `status().live`.
- A gate test passes: with two permits bound to one session ID, one `permit.release()` frees exactly one, leaving `liveCount` at 1 and the other permit still held.
- The package `bun test` and `tsc --noEmit` pass.
