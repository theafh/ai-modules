---
description: "Persist a compact child activity summary, stream running command output to a tail file, and add an on-demand child message/nudge verb."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T22:03:33Z
status: open
reported-by: "Andreas Hoffmann"
---

# Expose child-session activity and on-demand steering

## Goal

A macro operator can see what a dispatched child is doing and can steer it on demand: the runtime persists a compact capped activity summary (last activity, last tool, message excerpt) from the history it already fetches, running command output is written incrementally to a tail file so a restart does not lose it, and an on-demand message/nudge verb can reach a named child.

## Context

- The runtime fetches the child's full session history (`ctx.session.context` in `src/index.ts`) but keeps only the latest idle error and a running-shell flag (`childStateFrom` in `src/child-state.ts`); `childStateOf` in `src/tick.ts` reads it each tick for token accounting.
- Reconcile's liveness read starts at 60 s; busy/idle instants are not persisted. Steering is one-shot tick-owned: one nudge and one bound warning per dispatch (`nudgeText`/`boundWarningText` in `src/tick.ts`); no on-demand message path appears.
- Running `command` output lives in memory (`TailBuffer` in `src/command-capture.ts`) until exit; `writeCommandOutput` in `src/tick.ts` writes it at exit/interruption, and a restart writes empty output. The background marker records identity only (`src/background.ts`).
- Archived `macro-loop_child-liveness.md`, `macro-loop_nudge-idle-child-before-lost-return.md`, and `macro-loop_command-step.md` established liveness, nudging, and command capture; none covers activity persistence, live output, or on-demand messaging.

## Approach

1. Persist a compact, capped activity summary per dispatched child from the history already fetched (last activity time, last tool name, bounded message excerpt), expose it in step status/diagnosis, and bound its size.
2. Stream a running command's stdout/stderr tail to its output file incrementally (bounded by `COMMAND_OUTPUT_LIMIT_BYTES`) instead of only writing at exit, and keep the existing result paths/bytes reporting.
3. Add an on-demand child message/nudge verb/tool that resolves a named child session or step and sends one prompt through the spawner, with the same ownership/lease checks as dispatch; record a log event for it.
4. Add tests for persisted activity, incremental command output across a simulated restart, and the on-demand message resolving a child and refusing an unknown/foreign session.

## Acceptance

- A dispatched child's compact activity summary (last activity, last tool, bounded excerpt) is persisted and surfaced in step status; the size stays capped.
- A running command's output file contains output before the process exits and survives a simulated restart with non-empty content; exit/interruption result metadata still matches.
- An on-demand message/nudge reaches a named child session and records a log event; an unknown or foreign session is refused.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
