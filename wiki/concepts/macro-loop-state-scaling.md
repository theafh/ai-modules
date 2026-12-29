---
title: Macro-loop state scaling
created: 2026-12-29
updated: 2026-12-29
type: concept
tags: [opencode, plugin]
confidence: high
---

# Macro-loop state scaling

Macro-loop state and session lookups scale with executed rather than planned work. A run with thousands of planned instances still writes one `state.json` per run, but an unexecuted instance contributes only a compact entry, repeated prompt arguments and long return text live in immutable side files referenced by hash or path, and session-to-run lookups read a small per-run index instead of scanning every run's whole state. The in-memory `RunState` shape is unchanged: defaults are omitted only in the written document and restored on read, so every positional reader of `state.instances` and `state.steps` keeps working and existing state files still load and resume.

## Compact persisted state

`compactState` in [`state.ts`](../../harness-plugins/opencode_v2/macro-loop/src/state.ts) writes each pending instance's empty `StepRecord` as absent and omits each `StepInstance`'s default-valued fields — empty arrays such as `blocks`, `foreachs`, `enclosing`, `frames`, and `args`, null optional fields such as `workItem`, `foreachVar`, `repeat`, and `skill`, the `-1` round indices `roundStartIndex`, `roundEndIndex`, and `repeatEndIndex`, and absent optional fields such as `foreachNodeId`. `migrateState` materializes those defaults on read. Work items in `run.workSet`, `run.workSets`, and worktree frames are compacted the same way, so an added planned instance costs a compact entry rather than a full expanded record.

## Spec snapshot pinning

Prompt args are no longer copied per instance. `hotSwap` and `startRun` write each expanded spec to an immutable hash-keyed snapshot under `<runDir>/specs/<key>.json` (`writeSpecSnapshot`, with the key a 64-bit prefix of the spec source hash), and each instance pins the snapshot it was expanded against in `argsSpecHash`. The serialized state omits the pinned node's `verb`, `skill`, `args`, and `onError`, and `migrateState` resolves them from the pinned snapshot by node id. `boundMs` stays explicit rather than resolving from the snapshot, so a bounds-only hot swap reaches a carried iteration whose pin still names the older snapshot. A later spec edit leaves the snapshot untouched, so an instance carried from an older expansion keeps its old arguments.

`structuralKey` in [`hot-swap.ts`](../../harness-plugins/opencode_v2/macro-loop/src/hot-swap.ts) compares arguments by resolving each instance's pinned snapshot, so an args edit still refuses a frozen step and resets a changed pending record instead of resolving new args against a carried iteration. The `validate` preflight shares that comparison and stays pinned-snapshot-aware, as [macro-loop hot swap](macro-loop-hot-swap.md) records.

## Return payload files

`summary` and `findings` text of at most 1024 characters stays inline in full, and runtime-generated text with no payload file (command outcomes, timeouts, dispatch errors) stays inline regardless of length. Longer returned text is copied at acceptance into an immutable per-attempt file under `<runDir>/payloads/` — `payloads/<step>.attempt-<n>.json`, or `payloads/<resolverStep>.attempt-<n>.json` for a fold resolver, with a free-name collision suffix before `.json` — and the record keeps that run-relative path beside at most 256 characters of inline preview cut at a Unicode code-point boundary. The payload directory sits outside `mailbox/`, so mailbox adoption and the aside rename of [macro-loop lane isolation](macro-loop-lane-isolation.md) never touch it. On read, `migrateState` restores the full text from the payload file when the reference resolves.

## Session index and lookups

`<runDir>/sessions.json` maps each live child `sessionID` to `{runDir, step}`, written atomically by the ticking instance through `syncSessionIndex` in [`sessions.ts`](../../harness-plugins/opencode_v2/macro-loop/src/sessions.ts) whenever it dispatches a step or fold-conflict resolver and rewritten at each terminal transition so settled records drop out. A fold-resolver entry uses the synthetic `${stepId}.fold-resolver` step id; the file stays present with an empty object when a run has no live child, so an empty index proves the run owns no session.

The index lives inside the run directory, so every run root exposes self-describing runs with no cross-root index. `findRunDirForSession` and `findReturnTarget` read each run's index first and decide fallback per run: an absent index scans that run's `state.json`, a present index holding no entry for the session means the run does not own it and its `state.json` is not read, an entry that fails validation for its kind scans that run's own `state.json`, and a valid entry is used as it stands. A step entry validates when `state.steps[step]` is `dispatched` with the matching session id; a resolver entry validates when a step-borne `foldResolver` or a `laneFolds[].resolver` carries that `resolverStep`, is `pending`, and matches the session. `findReturnTarget` resolves a resolver entry to `mailboxPath(runDir, resolverStep)`. When every run has an index holding no entry for the session, both lookups return `null` without reading any `state.json`.

The prompt hook's `findAbandonedSession` in [`abandoned.ts`](../../harness-plugins/opencode_v2/macro-loop/src/abandoned.ts) scans a run's `abandonedSessions` whenever its index is absent, holds no entry for the session, or holds an invalid entry. A valid index entry proves the session is live dispatched work, so that run yields no abandoned owner and the lookup continues to the remaining runs; the entry never itself supplies an `AbandonedOwner`, whose state and membership still come from a run's `state.json`. This fallback matters because `abandonedSessions` records sessions already settled at stop or bound-overrun, whose index entries were cleared before the prompt hook runs.

## Related concepts

- [Macro-loop hot swap](macro-loop-hot-swap.md): the frozen boundary whose `structuralKey` resolves pinned spec snapshots.
- [Macro-loop lane isolation](macro-loop-lane-isolation.md): the fold resolver whose session id the index carries, and the mailbox naming contract the payload store stays outside.
- [Macro-loop step bounds and retry budget](macro-loop-bounds-and-retry-budget.md): the bound-overrun and stop paths that record abandoned sessions and clear their index entries.
- [Macro-loop run ownership and restart](macro-loop-run-ownership.md): the session lookups that read the index to find a run or a return target.

## Derived from

- `harness-plugins/opencode_v2/macro-loop/src/state.ts`: compact serialization, default materialization, spec snapshots, and payload references.
- `harness-plugins/opencode_v2/macro-loop/src/sessions.ts`: the session index read, write, sync, and entry validation.
- `harness-plugins/opencode_v2/macro-loop/src/tick.ts`: index sync on dispatch and settlement.
- `harness-plugins/opencode_v2/macro-loop/src/hot-swap.ts`: pinned-snapshot comparison in `structuralKey`.
- `harness-plugins/opencode_v2/macro-loop/src/background.ts`, `src/index.ts`, `src/abandoned.ts`: the index-first lookups with per-run scan fallback.
- `harness-plugins/opencode_v2/macro-loop/test/state-scale.test.ts`: the size, resume, payload, and lookup scenarios.
