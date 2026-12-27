---
description: "Stop macro-loop state and session lookups from scaling with planned work: lazy instance/step records, spec-hash references, and a sessionID-to-step index."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T22:03:33Z
status: open
reported-by: "Andreas Hoffmann"
---

# Scale macro-loop state with executed work

## Goal

Macro-loop state and session lookups scale with executed rather than planned work: instance and step records are materialized lazily, prompt args are referenced by spec hash instead of copied per instance, long summary/findings text points at its mailbox file, and a small sessionID to {runDir, step} index is written on dispatch and cleared on settlement.

## Context

- The largest real `state.json` was 11,475,124 bytes with 3888 instances and 3888 steps for 1356 mailbox files and 1360 dispatches; `countedSessions`/`settledCountedSessions`/`countedTokens` each held 1360 entries.
- Every tick reads and writes the whole state document (`readState`/`writeState` in `src/tick.ts`); ticks run serially and skip while the previous one is in flight (`createTicker` in `src/ticker.ts`).
- Session-to-run lookup on idle/prompt/return scans every run's whole `state.json`: `findRunDirForSession` in `src/background.ts` and `findReturnTarget` in `src/index.ts`.
- Archived `macro-loop_core-runtime.md` established the durable whole-state checkpoint; no task covers state growth or the lookup scan.

## Approach

1. Materialize `instances`/`steps` records lazily (or in a compact sidecar) so a run with 3888 planned instances does not serialize an empty record per step; preserve resume compatibility with existing state files.
2. Reference prompt args by spec hash (store the spec once and resolve args at dispatch) instead of copying the same argument text per instance; store long `summary`/`findings` text by mailbox-file reference with a bounded inline copy.
3. Write a small `sessionID` to `{runDir, step}` index on dispatch and clear it on settlement, and use it for `findRunDirForSession`/`findReturnTarget` instead of scanning every run state.
4. Add tests for a large planned run's state size/serialization behavior, resume from an existing state file, and session lookup through the index with a fallback to the scan when the index is absent.

## Acceptance

- A run with thousands of planned instances no longer serializes an empty record per planned instance, and existing state files still load and resume.
- Prompt args are not duplicated per instance; long summary/findings text resolves through the mailbox reference.
- Idle/prompt/return session lookup uses the sessionID index and falls back to scanning when the index is missing; dispatch writes and settlement clears the index entry.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
