---
description: "Persist a compact capped child activity summary (last activity, last tool, message excerpt) from the fetched history and surface it on RunSnapshot.currentStep and formatSnapshot."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-28T13:19:07Z
updated: 2026-12-29T15:19:19Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: Andreas Hoffmann
design-extended: false
---

# Persist a compact child activity summary

## Goal

A macro operator can see what a dispatched child is doing: the runtime persists a compact capped activity summary (last activity, last tool, message excerpt) from the history it already fetches, so the activity is available on `RunSnapshot.currentStep` and rendered by `formatSnapshot`.

## Context

- The runtime fetches the child's full session history (`ctx.session.context` in `src/index.ts`, behind the spawner `state` seam) but keeps only the latest idle error and a running-shell flag (`childStateFrom` in `src/child-state.ts`). `childStateOf` in `src/tick.ts` calls that read in two places: `reconcile` reads it for a dispatched child only once the pause-excluded bound clock has consumed `RETURN_GRACE_MS` (60 s), to decide lost-return liveness, nudge, and background flags; `sweepCountedSessions` reads it once per tick for each counted session, for liveness and usage counting. No liveness read runs for a dispatched child during its first 60 s: the only other state-seam history reads are `interruptChild` and `guardResumedSession` in `src/abandoned.ts`, reached on stop, overrun, and abandon paths.
- Reconcile's liveness read starts at 60 s; busy/idle instants are not persisted.
- This task was split from [the child introspection task](macro-loop_child-introspection-steering.md). Live sibling tasks [the command output tail task](macro-loop_command-output-tail-file.md) and [the child message verb task](macro-loop_child-message-verb.md) edit the same runtime surfaces (`src/tick.ts`, `src/snapshot.ts`, README, and tests); keep each other's edits when landing.
- Archived `macro-loop_child-liveness.md` established liveness; none covers activity persistence.

## Approach

1. Persist a compact, capped activity summary per dispatched child from the history already fetched — last activity time, last tool name, and a bounded message excerpt — as a `StepRecord.activity` field in `src/state.ts`, stored as the `{ at, tool, excerpt }` object, written in `src/tick.ts` at the reconcile `childStateOf` read that already runs once the pause-excluded bound clock has consumed `RETURN_GRACE_MS` (60 s) — the only write point, so a child that returns before 60 s has no stored activity — with three parts: `at` (the latest finite `time.created` across the history array's top-level entries and across every content part of every entry that carries one — a part's own `time.created` when finite, else its parent message's — `null` when none is readable), `tool` (the last match in history order, where a top-level `type: "shell"` message yields `"shell"` and a `type: "tool"` content part yields its string `name`; a `type: "tool"` part inside an entry is ordered at that entry's position, and a part whose `name` is not a string is skipped; `null` when none is present), and `excerpt` (the text of the latest `type: "user"` or `type: "assistant"` entry that yields non-empty text, where a `type: "user"` entry yields its top-level `text` string and a `type: "assistant"` entry yields its `type: "text"` content parts joined in array order with a single space — never from tool output, tool arguments, shell commands, or reasoning — whitespace collapsed and trimmed at both ends before truncating to 200 characters; a later textless entry does not clear an earlier excerpt, and `""` when no entry yields text). A non-array or unreadable history yields `at: null`, `tool: null`, and `excerpt: ""`. Serialize the summary under an `ACTIVITY_SUMMARY_LIMIT_BYTES = 1024` cap on its JSON-serialized UTF-8 byte length so its stored size stays bounded regardless of history length — apply the 200-character `excerpt` cap first, then, when the serialized summary still exceeds 1024 bytes, drop characters from the end of `excerpt` and, if `excerpt` is already empty, from the end of `tool` until the serialized form fits, keeping `at` and the object keys intact, so the result always serializes to ≤ 1024 bytes with `excerpt` ≤ 200 characters, and expose it as an `activity` field on `RunSnapshot.currentStep` (`src/snapshot.ts`) rendered by one line in `formatSnapshot`. Clear `activity` wherever an attempt starts — the fresh-dispatch reset block in `src/tick.ts` (command dispatch at the `delete record.background` / `delete record.lostReturn` / `delete record.nudgedAt` / `delete record.boundWarned` block, and child dispatch at its matching block) and `resetStoppedRecord` in `src/state.ts` — so a retried step never shows the previous attempt's activity. Keep `activity` out of `RegistryStep` in `src/registry.ts`: the registry mirrors `currentStep` fields by hand (`entryOf` and `overlaySnapshot`, with `dispatchedStepsOf` building the dispatched-step records) and stores identifiers, paths, statuses, counts, and timings only, never prompts, message text, question text, task descriptions, or tool arguments (README `## Run registry`; the same invariant heads `src/registry.ts`).
2. Add a test for persisted activity and its rendering.

## Acceptance

- A dispatched child's compact activity summary (last activity as `at`, last tool as `tool`, and a bounded `excerpt` of at most 200 characters) is persisted and surfaced as an `activity` field on `RunSnapshot.currentStep` rendered by `formatSnapshot`; its serialized size stays within the 1 KiB cap.
- A published registry entry's `currentStep` carries no `activity` field and no message excerpt, so the `## Run registry` invariant that the registry never stores prompts or message text holds.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
- A test dispatches a step, records activity for its child, retries the step, and asserts the retried step surfaces no activity from the prior child until the new child's first read; the test fails on a tree that leaves `activity` uncleared at fresh dispatch or `resetStoppedRecord`.
- A test asserts the persisted activity summary and its `formatSnapshot` rendering, covering: an over-cap history carrying a long `excerpt`, a long `tool` name, and control characters, where the serialized summary is at most 1024 bytes and `excerpt` at most 200 characters; a history with no readable timestamp, no tool or shell part, and no message text, which persists `at: null`, `tool: null`, and `excerpt: ""`; a history where a `type: "tool"` part and a `type: "shell"` message both appear and a later textless message follows the latest text-carrying message, proving the history-order tie-break and that the excerpt comes from the latest text-carrying message; a history whose latest text-carrying entry is a `type: "user"` message carrying a top-level `text` string and no `content` array, which yields that `text` as the `excerpt`; each case fails on the pre-change tree.
