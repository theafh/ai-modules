---
description: "Persist a compact child activity summary, stream running command output to a tail file, and add an on-demand child message/nudge verb."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-28T13:19:07Z
status: deferred
reported-by: "Andreas Hoffmann"
---

# Expose child-session activity and on-demand steering

## Goal

A macro operator can see what a dispatched child is doing and can steer it on demand: the runtime persists a compact capped activity summary (last activity, last tool, message excerpt) from the history it already fetches, running command output is written incrementally to a tail file so a restart does not lose it, and an on-demand message/nudge verb can reach a named child.

## Context

- The runtime fetches the child's full session history (`ctx.session.context` in `src/index.ts`, behind the spawner `state` seam) but keeps only the latest idle error and a running-shell flag (`childStateFrom` in `src/child-state.ts`). `childStateOf` in `src/tick.ts` calls that read in two places: `reconcile` reads it for a dispatched child only once the pause-excluded bound clock has consumed `RETURN_GRACE_MS` (60 s), to decide lost-return liveness, nudge, and background flags; `sweepCountedSessions` reads it once per tick for each counted session, for liveness and usage counting. No history read runs for a dispatched child during its first 60 s.
- Reconcile's liveness read starts at 60 s; busy/idle instants are not persisted. Steering is one-shot tick-owned: one nudge and one bound warning per dispatch (`nudgeText`/`boundWarningText` in `src/tick.ts`); no on-demand message path appears.
- Running `command` output lives in memory (`TailBuffer` in `src/command-capture.ts`) until exit; `writeCommandOutput` in `src/tick.ts` writes it at exit/interruption, and a restart's `interruptedCommandResult` overwrites the output paths with empty buffers, so a restart loses output. A running command's own marker is `CommandMarker`, written via `commandMarkerPath` (`src/state.ts`) in `runCommand` (`src/tick.ts`) with the runtime and child pid/start time plus shell, cwd, and attempt; `killStrandedCommandGroup` reads it after a restart. The separate background marker in `src/background.ts` belongs to the idle-hook background decision, not to command capture.
- Archived `macro-loop_child-liveness.md`, `macro-loop_nudge-idle-child-before-lost-return.md`, and `macro-loop_command-step.md` established liveness, nudging, and command capture; none covers activity persistence, live output, or on-demand messaging.

## Approach

1. Persist a compact, capped activity summary per dispatched child from the history already fetched — last activity time, last tool name, and a bounded message excerpt — as an `activity` field with three parts: `at` (the latest finite `time.created` across the history entries, including `type: "tool"` parts; `null` when none is readable), `tool` (the `name` of the last `type: "tool"` part, `"shell"` for a `type: "shell"` message, or `null` when none is present), and `excerpt` (the latest user/assistant message text with whitespace collapsed and truncated to 200 characters, `""` when no text is present). Serialize the summary under an `ACTIVITY_SUMMARY_LIMIT_BYTES = 1024` cap so its stored size stays bounded regardless of history length, and expose it as an `activity` field on `RunSnapshot.currentStep` (`src/snapshot.ts`) rendered by one line in `formatSnapshot`.
2. Stream a running command's stdout/stderr tail to its output file incrementally, keeping each file at or below `COMMAND_OUTPUT_LIMIT_BYTES` by retaining the newest tail, and keep the existing result paths/bytes reporting. On the restart/interruption path with no live handle (`interruptedCommandResult` in `src/tick.ts`), preserve the existing output file instead of overwriting it with fresh empty `TailBuffer`s, and report the retained bytes read back from that file as `stdoutBytes`/`stderrBytes`.
3. Add an on-demand child message/nudge as a control-file verb applied by the ticking instance: extend `ControlVerb` in `src/control.ts` with `"message"` carrying a target child session id and the message text; `applyControl` in `src/tick.ts` resolves the named child session to the run directory and step record that owns it — refusing when no run/step records that session and refusing when the session belongs to another run or step — and sends one prompt through the instance's spawner. Expose the verb through the CLI subcommand list, the service/RPC layer, and a `macro_message` agent tool (README: a verb with no tool of its own and no carrying tool is a gap, not a design choice). Record a `child_message` log event for it.
4. Add tests for persisted activity, incremental command output across a simulated restart, and the on-demand message resolving a child and refusing an unknown/foreign session.

## Acceptance

- A dispatched child's compact activity summary (last activity as `at`, last tool as `tool`, and a bounded `excerpt` of at most 200 characters) is persisted and surfaced as an `activity` field on `RunSnapshot.currentStep` rendered by `formatSnapshot`; its serialized size stays within the 1 KiB cap.
- A running command's output file contains output before the process exits and survives a simulated restart with non-empty content; exit/interruption result metadata still matches.
- A `message` control verb, reachable as the `macro_message` tool and the `macro message` CLI subcommand, reaches a named child session and records a `child_message` log event; an unknown or foreign session is refused.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
