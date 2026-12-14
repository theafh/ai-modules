---
description: "Persist the abandoned-session entry at the stop's archive step, so a crash before the tick's final write cannot lose the prompt-hook guard."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-13T17:25:31Z
updated: 2026-12-14T23:37:18Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Persist the abandoned-session guard when the stop archives its child

## Goal

The `abandonedSessions` entry that the prompt hook matches is on disk as soon as the stop archives its child, so a crash between the archive and the tick's final state write cannot leave a host-resumed child unguarded.

## Context

- `abandonChild` calls `recordAbandonedSession`, which mutates `state.abandonedSessions` in memory only (`src/state.ts`, `recordAbandonedSession`).
- The stop branch archives the child with `archiveAbandonedChild` and never writes state; the next `writeState` is the tick's final one at the end of `tick()`.
- The prompt hook's guard reads `state.abandonedSessions` from the run directory (`src/abandoned.ts`, `findAbandonedSession`) and returns nothing when no entry matches or when a step record still holds the session as `dispatched`, so a crash before the final write leaves a host-resumed child with no re-interrupt.
- `archiveAbandonedChild`'s doc comment calls the abandoned record and its log line "the durable half of the guard"; the session entry the hook actually reads is not durable at that instant.

## Approach

1. Write the run state inside `abandonChild` — the one helper every record-and-archive site funnels through — after `recordAbandonedSession` and before `await archiveAbandonedChild`, so the entry reaches disk with the archive at the operator stop in `applyControl` and at the policy stops reached through `abandonDispatched`. Assign `record.status = "abandoned"` before that call at both stop sites, where the assignment currently follows it, so the persisted record is one `findAbandonedSession` accepts rather than one it skips as `dispatched`; the lost-return and bound-overrun fail sites already set `failed` before the call, so their write persists a record the guard accepts too. Thread the caller's `runDir` through the helper's signature, since `writeState` needs it and every call site has it in scope. Leave the bound-overrun retry's inline record-and-clear (`recordAbandonedSession`, `archiveAbandonedChild`, `clearAbandonedSession`) as it is: it clears the entry when the archive succeeds, so it keeps no durable entry to persist.
2. Keep the tick's final `writeState` as the normal path, so the early write is an idempotent durability point rather than a second state machine.
3. Keep the existing best-effort behaviour for the archive and the early write alike: a failed archive still leaves the entry and the `abandoned` status, and a write that throws is caught, logged as one line, and passed over, so the stop still archives the child and reaches `stopped`.

## Acceptance

1. A test-local override of the fake `archiveSession` reads `state.json` from the run directory and asserts the session is already in `abandonedSessions` when the archive runs, in a case for the operator stop and in a case for a policy stop.
2. A test overrides `FakeChild.archiveSession` for that test alone, captures `state.json` from the run directory inside the archive call, and lays the captured file out as a scratch roots directory holding `<root>/<run>/state.json`; `findAbandonedSession([scratchRoot], sessionID)` run against that capture returns the owner with `step` `s1`, and once the stop tick returns, `findAbandonedSession` over the run's root returns that same owner with no state write performed between the tick and the check.
3. The existing stop tests pass unchanged, including the failed-archive path.
4. A test makes the early write throw and asserts the stop still archives the child, the session stays in `abandonedSessions`, and the run ends `stopped`, with one log line recording the failed write.
