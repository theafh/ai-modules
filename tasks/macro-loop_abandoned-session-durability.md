---
description: "Persist the abandoned-session entry at the stop's archive step, so a crash before the tick's final write cannot lose the prompt-hook guard."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-13T17:25:31Z
updated: 2026-12-13T17:25:31Z
status: open
reported-by: Andreas Hoffmann
---

# Persist the abandoned-session guard when the stop archives its child

## Goal

The `abandonedSessions` entry that the prompt hook matches is on disk as soon as the stop archives its child, so a crash between the archive and the tick's final state write cannot leave a host-resumed child unguarded.

## Context

- `abandonChild` calls `recordAbandonedSession`, which mutates `state.abandonedSessions` in memory only (`src/state.ts`, `recordAbandonedSession`).
- The stop branch archives the child with `archiveAbandonedChild` and never writes state; the next `writeState` is the tick's final one at the end of `tick()`.
- The prompt hook's guard reads `state.abandonedSessions` from the run directory (`src/abandoned.ts`, the `findAbandoned` loop) and returns nothing when no entry matches, so a crash before the final write leaves a host-resumed child with no re-interrupt.
- `archiveAbandonedChild`'s doc comment calls the abandoned record and its log line "the durable half of the guard"; the session entry the hook actually reads is not durable at that instant.

## Approach

1. Write the run state immediately after `recordAbandonedSession` in the stop branch, before or right after the archive, so the entry reaches disk with the archive.
2. Keep the tick's final `writeState` as the normal path, so the early write is an idempotent durability point rather than a second state machine.
3. Keep the existing best-effort archive behaviour: a failed archive still leaves the entry and the `abandoned` status.

## Acceptance

1. A test's fake `archiveSession` reads `state.json` from the run directory and asserts the session is already in `abandonedSessions` when the archive runs.
2. A test asserts the prompt hook's `findAbandoned` matches the session after the stop tick, without a later write.
3. The existing stop tests pass unchanged, including the failed-archive path.
