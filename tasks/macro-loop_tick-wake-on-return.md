---
description: "Wake a macro-loop run as soon as a return, answer, or idle event arrives instead of waiting for the 30-second interval tick."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T22:03:33Z
status: open
reported-by: "Andreas Hoffmann"
---

# Wake a macro run when a return or answer is written

## Goal

A macro run advances as soon as a child return, operator answer, or idle observation reaches the plugin: the return/mailbox write path and idle hook request a debounced per-run `tickOne(runDir)`, while the 30-second interval ticker remains as a safety net and the existing in-flight gate and lease still prevent overlapping ticks.

## Context

- `TICK_INTERVAL_MS = 30_000` in `src/index.ts` drives the only ticker: `setInterval` calls `adoptStrandedRuns` and `gated.tick()`. No hook or `macro_return` write calls `tickOne`; `macro_return` in `src/tool.ts` writes the mailbox and appends `return_recorded` without ticking.
- Across six real logs, `return_recorded` to `return` was n=1457, median 16.2 s, p90 25.4 s, max 42.4 s (about 6.45 h of tick wait); `return` to next `dispatch` median 0.0 s. A real human answer was on disk 2.84 s after the question, but the run reacted 27.2 s later.
- `createTicker` in `src/ticker.ts` already exposes `tickOne(runDir)` with a per-run in-flight set shared with `tick`; the service passes it as `gated.tickOne`. `service.answer` records the answer but deliberately does not tick; `resume` adopts it.
- Shortening `TICK_INTERVAL_MS` is the wrong fix: it still adds half an interval per step and multiplies whole-state reads.

## Approach

1. Add a debounced per-run wake around `gated.tickOne(runDir)` and call it from the return write path (`macro_return` and mailbox-file observation where the plugin can see it), the idle hook, and the answer write path, keeping the existing 30-second `setInterval` as the safety net.
2. Preserve the in-flight gate and per-run lease: a wake for a run already being ticked is coalesced or skipped, and a wake never bypasses supervision/lease ownership.
3. Add tests in `test/ticker.test.ts`, `test/tool.test.ts`, and/or `test/state-machine.test.ts` proving a return write wakes only its run, a second wake during an in-flight tick does not overlap, an idle observation wakes its run, and the 30-second interval still runs.

**Out of scope:**

- Shortening the interval or replacing the tick loop with a push-only design.
- Changing the deliberate record-only `service.answer` ownership rule; make the wake fast instead.

## Acceptance

- Writing a child return or an operator answer causes the owning run to be ticked without waiting for the 30-second interval, while the interval timer remains registered.
- A wake for a run whose tick is already in flight does not run a second overlapping tick, and a run owned by another lease holder is not ticked by a foreign wake.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
