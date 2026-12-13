---
description: "Make the fan-out gate report and enforce the true live child-session count across every location and nested descendant, with live, active, and permit counts distinct."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-13T13:09:59Z
updated: 2026-12-13T13:09:59Z
status: open
reported-by: Andreas Hoffmann
---

# Report the true live child-session count

## Goal

The fan-out gate reports and enforces the true number of live child sessions across the whole harness — every session, agent, subagent, and nested descendant in every open location — with one permit per live child session. The panel and RPC distinguish three quantities: `live` (child sessions holding a permit), `active` (live children currently calling the model, today's `calling`), and `permits` (live permits, the unit the ceiling bounds). A child that stops running stops counting even when its terminal event is missed.

## Context

- The gate is one object on the process-wide store (`src/store.ts` `subagents: subagents ? new SubagentGate(subagents) : undefined`), so one count covers every location by design; two locations returning the same number is expected.
- `status().live` is `this.live.size` (`src/subagents.ts` `live: this.live.size`), a count of distinct session-ID keys. Admission uses `liveCount` (`return bound + this.pending`), which also counts pending launches and duplicate permits.
- Every `subagent` call binds a permit (`src/index.ts` `if (child) permit.bind(child)`), and `bind` increments a per-session count (`this.live.set(sessionID, (this.live.get(sessionID) ?? 0) + 1)`). `releaseSession` decrements one (`if (count <= 1) this.live.delete(sessionID)`).
- The only decrement is `releaseSession` (`src/subagents.ts` `releaseSession(sessionID: string): void`), reached from the `experimental.idle` hook and the event loop over `session.idle`, `session.deleted`, `session.execution.failed`, and `session.execution.interrupted`.
- Measured on 2026-12-13: the gate reported `live: 14` while the OpenCode session DB held 2 child sessions with `time_busy` set and `time_idle` null. In `llm-gateway`, 83 `subagent` calls returned 63 distinct child IDs and 17 IDs appeared more than once.
- A missing terminal event, not only a duplicate bind, leaves a stale key. The event loop can end and only log (`if (!controller.signal.aborted) log("event subscription failed", error)`); dispose aborts its controller before the adopting instance subscribes (`controller.abort()`); `extractSessionID` accepts any whole `ses_…` string; and `endedEarly` records an idle only while `pending > 0`, so a waiter's idle is discarded.
- The gate wraps only the `subagent` tool (`const tool = editor.get("subagent")`); a launch whose result carries no session ID releases its permit at once (`else permit.release()`).
- The live/calling distinction is already tested (`test/fixes.test.ts` "the fan-out line distinguishes live children from model calls"), but `calling` clashes with the provider's `active` request count, and `live` is rendered beside a permit ceiling in a different unit.
- Prior art: `tasks/archive/rcq_subagent-gate-lifecycle.md` deferred the duplicate-release guarantee ("a child bound to two permits keeps the second counted against `max` until that session's next terminal event"); this task extends that finished work.

## Approach

- **One permit per live child session.** Make `bind` idempotent per child session ID: a second `subagent` call that returns an already-bound child reuses the held permit instead of incrementing the count. A session runs one turn at a time, so a second launch never needs a second slot.
- **A liveness reconciliation, not only event delivery.** Add a reconciliation path that drops a permit whose child session the runtime reports as not running (idle, archived, or absent), with a grace window so a just-launched child is not dropped. Own the release path at the process-wide store, so a location whose instance is evicted or reloaded cannot strand a permit.
- **Free the whole key on a terminal event.** Make `releaseSession` delete the session's key outright, so one terminal event frees every permit bound to that session; keep the reconciliation as the backstop for an event that never arrives.
- **Bind from the runtime, not only the tool result.** Resolve the child session ID from the runtime's session tree (parentID lookup) and feed it to both `bind` and `endedEarly`, so a launch with no parseable result, a queued launch whose idle arrives early, and a bind to a non-child session all resolve correctly. Enumerate the harness's child-creating paths and cover each; the `subagent` tool wrapper becomes one input. A grandchild launched by a child is counted once and released on its own idle.
- **Publish three distinct counts.** Keep `live` as distinct child sessions holding a permit; add `permits` carrying `liveCount`; add `liveSessionIDs` so the count is auditable against the session tree; rename `calling` to `active` across the RPC schema, the producer in `summaryOf`, `SubagentRow`, the panel strings, the README, the tests, and the shipped `dist/gui.cjs`. Render `N live · M active · P permits · C permit ceiling`.
- **Version.** The `calling` → `active` rename removes a required RPC field, so it is a major bump: 1.0.12 → 2.0.0, mirrored in `harness-plugins/opencode_v2/bun.lock`.
- **Tests.** Add a gate test for two binds to one child with one release; a plugin test for two `subagent` calls returning one child with one idle; a plugin test for a grandchild; permit-level tests for `session.deleted`, `session.execution.failed`, and `session.execution.interrupted`; a store test that a reload adoption preserves a live permit and the adopting instance's idle releases it; a reconciliation test that a stale permit for a non-running child is dropped; a status test for the three-quantity label; and an RPC/schema test for `active`, `permits`, and `liveSessionIDs` with `calling` absent.
- **Docs.** Rewrite the README's subagent paragraph and the wiki page's subagent sentence to the three quantities and the one-permit-per-child rule, and add the dated `wiki/log.md` entry the panel test requires.

**Out of scope:** the per-provider request-slot accounting (`active`, `queued`, `sessions`), the macro-loop's own child liveness, and the provider `active` field's meaning.

## Acceptance

- A gate test passes: two `bind` calls to one child session hold one permit, and one `releaseSession` returns both `liveCount` and `status().live` to zero.
- A plugin test passes: two `subagent` calls returning the same child ID followed by one idle leave `liveCount` and `status().live` at zero.
- A plugin test passes: a child spawned by a child is counted in `live` once and released on its own idle.
- Permit-level tests pass: `session.deleted`, `session.execution.failed`, and `session.execution.interrupted` each release a child permit.
- A store test passes: a reload adoption preserves a live permit and the adopting instance's idle releases it.
- A reconciliation test passes: a permit for a child the runtime reports as not running is dropped, and a just-launched child within the grace window is kept.
- A status test passes: the subagent row renders `live`, `active`, and `permits` as distinct quantities, and the label names the permit ceiling in permits.
- An RPC/schema test passes: the subagent block requires `live`, `active`, `permits`, `queued`, `max`, and `capacity`, carries `liveSessionIDs`, and carries no `calling`.
- A measured check passes: during a fan-out of at least six children, one instant's `liveSessionIDs` equals the session DB's non-idle child set and `status().live` equals its size; record the paired RPC and DB output in a notes file. If they differ, record the difference and the stale keys instead of claiming done.
- The package `bun test` and `tsc --noEmit` pass through `make plugin-test`, and `package.json` reads 2.0.0 with `bun.lock` mirrored.
- The README and `wiki/concepts/request-concurrency-queue.md` state the three quantities and the one-permit-per-child rule, and `wiki/log.md` carries the dated entry.
