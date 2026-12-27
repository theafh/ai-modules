---
description: "Expose bounded per-step diagnosis in macro-loop status and tools: parked question payload, step outcome detail, filterable logs, and honest stats."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T23:14:17Z
status: open
reported-by: "Andreas Hoffmann"
---

# Expose per-step diagnosis in macro-loop status and tools

## Goal

An operator can see why a macro step is parked or failed without opening raw run files: `macro_status` renders the parked question text, options, default, and context, and a bounded step-diagnosis surface reports per-step status, attempts/retries, summary, capped findings, child session, and question payload; `macro_logs` can filter by step/event or render a readable summary; `macro_stats` stops treating every return as completed and counts failures beyond `command_failed`.

## Context

- `snapshotOf` in `src/snapshot.ts` keeps only `question.id` in `openQuestions`, and `formatSnapshot` prints `question <id>`. The question payload (text, context, options, default) lives in `inbox/<step>.question.json` and `StepRecord.question`; `routeText` in `src/inbox.ts` formats it, but no status verb or tool returns it. A real parked question had two options and a default, and the recorded answer retyped one option verbatim.
- `RunSnapshot` has no per-step outcome history, failing-step summary/reason, `findings`, `retries`, child session id, or `currentWorkItem`; on paused/stopped runs `currentStep` is suppressed. A real failure (`s5@w129.r2`: `return_missing` twice then `skip`) left its failure text only in `mailbox/s5@w129.r2.2.json`; the registry has no error field.
- `macro_logs` returns raw JSONL lines with a default tail of 50 and no filter. `aggregateStats` in `src/stats.ts` counts only `command_failed` failures, treats every `return` as completed, ignores `return_recorded`, and reports per-verb only.
- The registry forbids prompt/question text (`src/registry.ts` header), so expose question payload through status/tools, not the registry.

## Approach

1. Add a bounded step-diagnosis read (for example `macro_steps <run> [step]` or a compact failed/parked block in `macro_status`) carrying status, attempts/retries, summary, capped `findings`, child session, and question payload for failed/parked steps; keep default status compact (recent failures and parked questions only).
2. Render the parked question's text, options, default, and context in `formatSnapshot`/status instead of only its id, reading it from the question record without putting prompt text in the registry.
3. Add `macro_logs` filtering by step or event (or a readable summary mode) and fix `aggregateStats` so failed returns are not counted as completed and failures beyond `command_failed` are surfaced; keep the existing stats report fields and summary line stable. Coordinate with [the stats active-vs-wait task](macro-loop_stats-active-vs-wait.md), which also edits `aggregateStats` in `src/stats.ts` to separate active work from tick wait; keep each other's duration and count changes.
4. Add tests over a parked question fixture, a failed step fixture, a filtered logs call, and stats rows with failed returns and non-command failures.

## Acceptance

- `macro_status` (or the new step-diagnosis surface) renders a parked step's question text, options, default, and context, and a failed step's status, attempts/retries, summary, capped findings, and child session, without adding prompt text to registry entries.
- `macro_logs` supports filtering by step or event (or a readable summary), and `macro_stats` does not count a failed return as a completed step and surfaces non-`command_failed` failures.
- The default status output stays compact and existing status/registry tool tests pass.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
