---
description: "Gate title/compaction/generate on the provider slots and admit them ahead of queued primaries, capping total concurrency without a permanent reserved lane."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-04T14:10:19Z
updated: 2026-12-04T14:10:19Z
status: open
reported-by: Andreas Hoffmann
---

# Two-tier priority admission for auxiliary model requests

## Goal

Gate the auxiliary model request kinds — `title`, `compaction`, and `generate` — on the same per-provider concurrency slots the plugin already uses for `primary` requests, and admit a waiting auxiliary request ahead of any waiting primary request when a slot frees. The provider then never sees more concurrent requests than the configured maximum, so it stops answering with its "Too many concurrent requests" rejection, while the primary concurrency ceiling stays at the configured maximum with no permanently reserved lane.

## Context

The plugin is `harness-plugins/opencode_v2/request-concurrency-queue/`. Its `http.request` hook branches on `event.kind !== "primary"` in `src/index.ts`: the auxiliary branch calls `limit.scheduler.acquireBudget(...)` and returns, and only the primary branch calls `limit.scheduler.acquire(...)`. The scheduler's `Waiter` interface and its `gateFor` / `canAdmit` methods in `src/scheduler.ts` let a `budgetOnly` waiter skip the slot and context gates, so auxiliary requests wait only on the token budget.

The runtime classifies every session model request as one of exactly four kinds, declared as `SessionRequestKind` in `@opencode/plugin` `dist/promise/session.d.ts`: `primary`, `compaction`, `title`, `generate`. Tool calls ride the `primary` request, so they are already gated; the three auxiliary kinds are the ones that bypass the slot cap today.

The bypass was a deliberate safety decision, not an oversight. [The release-gap probe](archive/plugin_retry-slot-release.md) established on 2026-11-05 that a connection reset before response headers on a `title` request fired neither `http.response` nor `retry`, so a held slot had no release path and stalled the primary behind it at `maxConcurrency: 1`; gating only `primary` removed the stall. [The retry-attempt-identity work](archive/plugin_rcq-retry-attempt-identity.md) then established that the `retry` event carries no request kind, so a release must be attributed through the recorded attempt rather than the event.

The live symptom this task fixes: with the provider plan at four concurrent requests and the plugin's provider maximum set to four, auxiliary requests that fire while four primaries are in flight put five or more requests on the wire, and the provider rejects the extras. The deployed provider maximum is configured in `~/.config/opencode/request-concurrency-queue.json`, not in this repository.

## Approach

Add a lane field to the scheduler's `Waiter` (for example `lane: "auxiliary" | "primary"`) and change `schedule()` in `src/scheduler.ts` so it admits waiters in two tiers: auxiliary waiters are scanned before primary waiters, and each tier keeps its existing FIFO/fit order and every existing gate (`slots`, `context`, `budget`, `breaker`, `draining`). No cap changes: the shared `maxSlots` remains the total, so total in-flight never exceeds the configured maximum and the primary ceiling stays at that maximum.

In `src/index.ts`, change the `event.kind !== "primary"` branch to call `limit.scheduler.acquire(...)` with the auxiliary lane instead of `acquireBudget(...)`, store the returned slot in an `Entry` the same way the primary branch does, and keep the existing token-budget charge. Keep auxiliary requests exempt from the context-in-flight cap: they take a slot but not context room, because a `compaction` resends the whole transcript as one large burst.

Add the release paths the auxiliary kind lacked: release the auxiliary entry in the `http.response` hook when its response arrives, release it in the `retry` hook through the recorded attempt, and rely on the existing `releaseSession` path for `experimental.idle`, `session.deleted`, and `session.execution.interrupted`. Add an admission lease armed when an auxiliary slot is acquired (a bounded timeout, for example 30 seconds) and cleared on any release, so a pre-header transport failure that produces neither `http.response` nor `retry` still frees its slot within the lease instead of stalling the queue. Keep the `queueDeadlineMs` waiter deadline as it is.

**Out of scope:** A permanent reserved lane for auxiliary requests, which this task replaces with admission-order priority. Preempting a primary request that is already in flight, which the hook surface cannot suspend or resume. Coordinating separate server processes or `--standalone` runs, which keep independent queues outside this plugin.

## Acceptance

- A scheduler test proves priority admission: with the provider maximum at 2, two primary requests hold the slots, one more primary and one auxiliary wait, and releasing one primary admits the auxiliary before the waiting primary.
- A scheduler test proves the total never exceeds the maximum while auxiliary and primary requests interleave, including a burst where auxiliary requests arrive while every slot is held.
- A scheduler test proves no permanent reservation: after an auxiliary request completes, primary admissions again reach the configured maximum.
- A plugin test proves an auxiliary request that receives a 500 releases its slot through `http.response`, and an auxiliary request that receives no response and no `retry` releases its slot when the admission lease expires, admitting a waiting primary.
- A plugin test proves `experimental.idle` and `session.deleted` release an auxiliary slot through `releaseSession`.
- The plugin's `README.md` Behavior section states that auxiliary requests acquire a slot and are admitted ahead of queued primary requests, and the prior "acquire no slot" statement is superseded so one canonical statement remains.
- The plugin package's own `bun test` and `bun run typecheck` pass, since this task changes the code those gates cover.
