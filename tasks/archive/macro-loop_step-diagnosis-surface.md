---
description: "Expose bounded per-step diagnosis in macro-loop status and tools: parked question payload, step outcome detail, filterable logs, and honest stats."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-28T23:06:58Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: Andreas Hoffmann
design-extended: true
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

1. Add a bounded step-diagnosis read as a new `macro_steps <run> [step]` tool, mirroring a `steps` command verb and CLI subcommand and delegating through `executeCommand` like every other command-mirroring tool so tool, command, and CLI return one text, carrying status, attempts/retries, summary, capped `findings` (truncated to 500 characters with a trailing `…`), child session, and question payload for failed/parked steps; keep default status compact (at most 3 recent failed steps and parked questions only). The failed-step summary and reason live on `RunSnapshot` as new fields that the step-diagnosis read and the status output render, where `summary` holds the failed `StepRecord.summary` and `reason` holds the bounded response class `classify(record.classifierInput ?? record.summary ?? "").response` (never free text).
2. Render the parked question's text, options, default, and context in `formatSnapshot`/status instead of only its id, reading it from the question record without putting prompt text in the registry.
3. Add `--step` and `--event` flags to `macro_logs`, the `logs` command verb, and the CLI `logs` subcommand that filter the raw JSONL lines by their `step` and `event` fields, keeping the raw JSONL tail as the default output when neither flag is given; when a filter is given, filtering runs over the whole log file and `--tail` (default 50) then limits the filtered matches to the last 50 matching lines, so a match older than the last 50 raw lines is still returned; and fix `aggregateStats` so failed returns are not counted as completed and failures beyond `command_failed` are surfaced by counting one `VerbStats.failed` each for `return` with `status: "failed"`, `return_missing`, `command_failed`, and `command_kill_failed`; keeping `VerbStats.reason` the latest `command_failed` reason string (a failed `return` log entry carries no `reason` field, so it adds no reason); and leaving the verb-less step- and lane-scoped failure events (`dispatch_failed`, `lane_failed`, `fold_failed`, `lane_fold_failed`, `fold_resolver_failed`, `fail_fast`) out of the per-verb stats rows because their log entries carry no `verb` field; keep the existing stats report fields and summary line stable. Shared-surface ownership and landing order with the live siblings, so each edit site has one owner:
   - [the stats active-vs-wait task](../macro-loop_stats-active-vs-wait.md) owns the active-work/tick-wait duration split in `aggregateStats`; this task's failure-count edit to the same function lands after it and keeps its duration and count changes.
   - [the registry/snapshot field-parity task](../macro-loop_registry-snapshot-field-parity.md) owns the resolver `sessionID`/`summary` lines in `formatSnapshot` and the `json` input on `macro_status`/`macro_registry`; this task adds no `json` input and leaves those resolver lines untouched.
   - [the progress-semantics task](../macro-loop_progress-semantics.md) owns the progress block, the loop-aware position label, `RunSnapshot.currentWorkItem` and its status and registry display, the README `macro_status` row, and the `test/docs.test.ts` position assertions, and consumes the failed-step `summary` and `reason` fields this task adds to `RunSnapshot` as its Context states; it defines the highest-instance-index selection for `progress.lastFailure`, which this task's recent-failed-steps list follows so both surfaces name the same failed record; this task edits `formatSnapshot` only for the parked-question and step-diagnosis lines and leaves those to that task.
   - [the flyout progress-and-controls task](../macro-loop_flyout-progress-and-controls.md) owns `src/summary.ts`, `gui/init.js`, and `test/status-position.test.ts`; this task does not edit those files.
4. Add tests over a parked question fixture, a failed step fixture, a filtered logs call, and stats rows with failed returns and non-command failures.
5. Update the pinned surfaces a new tool surface or `macro_logs` flag breaks: the `macro_logs` row and the `/macro logs`/`macro logs` usage lines in `README.md`, the usage strings in `src/command.ts` and `src/cli.ts`, `test/ticker.test.ts` `expectedTools`, `test/tool.test.ts` `RUN_BY_ID_TOOLS`/`REPO_SCOPED_RUN_TOOLS` and the tool/README parity lists, the README/wiki assertions in `test/docs.test.ts`, and `wiki/concepts/macro-loop-run-registry.md`. Extend each list for the surface settled in step 1 and the flags settled in step 3. When `macro_help`'s CLI-verb and tool catalogue exists, add `macro_steps` and `steps` there and raise `HELP_LINE_BUDGET` with `test/help-reference.test.ts` in the same change.

**Out of scope:** adding `RunSnapshot.currentWorkItem` and its status and registry display; the progress-semantics task owns that field and its display.

## Acceptance

- `macro_status` renders a parked step's question text, options, default, and context, `RunSnapshot` carries a failed step's `summary` (its `StepRecord.summary`) and `reason` (the `classify(record.classifierInput ?? record.summary ?? "").response` class, never free text), and `macro_steps <run> [step]` reports a failed or parked step's status, attempts/retries, summary, capped findings (at most 500 characters, ending with `…` when truncated), child session, and question payload, without adding prompt text to registry entries.
- `macro_logs` accepts `--step` and `--event` flags that filter the raw JSONL log lines while returning the raw JSONL tail when neither flag is given, a filtered call over a log longer than 50 lines returns matching lines older than the last 50 raw lines (filtering runs before the tail and `--tail` limits the filtered matches), and `macro_stats` does not count a failed return as a completed step and surfaces non-`command_failed` failures.
- `macro_stats` counts one `failed` each per verb for `return` with `status: "failed"`, `return_missing`, `command_failed`, and `command_kill_failed`, keeps `reason` as the latest `command_failed` reason string with no reason added by a failed `return`, and adds no per-verb row for the verb-less failure events (`dispatch_failed`, `lane_failed`, `fold_failed`, `lane_fold_failed`, `fold_resolver_failed`, `fail_fast`).
- The default status output stays compact (at most 3 recent failed steps and parked questions), and the pinned tool lists and docs named in Approach step 5 are updated for the new surface and flags so the status/registry tool tests pass.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
