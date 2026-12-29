---
description: "Wake a macro-loop run as soon as a return, answer, or idle event arrives instead of waiting for the 30-second interval tick."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-29T13:59:29Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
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

1. Add a debounced per-run wake around `gated.tickOne(runDir)`: give `createTicker` in `src/ticker.ts` a `wake(runDir)` method on `GatedTicker` that owns one per-run timer, debounced by an exported `WAKE_DEBOUNCE_MS = 100` constant beside `createTicker`. Call `gated.wake(runDir)` from the in-process write paths only: the `macro_return` tool write, the operator-answer callers after `service.answer` writes the answer (`macro_answer` in `src/tool.ts`, the `/macro answer` command in `src/command.ts`, and the rpc `answer` handler in `src/rpc.ts`), and the idle hook. `service.answer` itself stays record-only and never ticks; the in-process answer callers call a new service wrapper (for example `answerAndWake`) that calls `service.answer`, then applies the answered-parked-run adoption `resume` performs for a run this instance already tracks (clearing `preParkStatus` and the operator-stop reset in the `resume` adoption block of `src/service.ts`, extracted into a shared helper used by both `resume` and the wrapper), and requests the debounced wake for that run; an untracked run stays on the `macro resume` adoption recipe. A child's direct mailbox-file write, the fallback when `macro_return` is unavailable, reaches the plugin through that child's idle hook in the owning instance's location, so no file watcher is added; a lane child's `macro_return` write runs in the lane worktree's own plugin instance, which tracks no run and whose tracked-set and lease guards (step 2) refuse the wake; the write lands in the run's mailbox under the owning runDir and is consumed by the owning instance's next 30-second interval tick, not through `wake`; a lane child's idle observation likewise runs in the lane instance, whose guards refuse its wake, and writes the background marker only when `event.background` is non-empty and clears it when empty (the idle hook in `src/index.ts`), leaving the run to the owning instance's next 30-second interval tick; the `macro answer` CLI runs in a separate process with no plugin to wake and stays on the 30-second interval tick and the `macro resume` adoption recipe. Keep the existing 30-second `setInterval` as the safety net.
2. Preserve the in-flight gate and per-run lease: a wake for a run whose tick is already in flight is coalesced into one pending follow-up tick for that run, which runs as soon as the in-flight tick finishes, so no wake is dropped and no two ticks overlap; a wake never bypasses supervision/lease ownership. Because `inFlight` in `src/ticker.ts` is per plugin instance and `tickOne` reads no lease, the wake refuses a run that is not in this instance's tracked set (`tickableRuns(service)`) or whose lease `leaseHeldByOther(runDir, supervision.token, now)` reports held by a live other holder, so a foreign wake — for example a lane child's own plugin instance resolving the main checkout's `runDir` through `runRootsFor` — leaves the run untouched.
3. Add tests in `test/ticker.test.ts`, `test/tool.test.ts`, and/or `test/state-machine.test.ts` proving a return write wakes only its run, a second wake during an in-flight tick does not overlap, an idle observation wakes its run, and the 30-second interval still runs.

4. Update only the in-process `/macro answer` documentation, leaving every record-only passage step 1 keeps true unchanged. Under step 1, `service.answer` stays record-only and the CLI `macro answer` keeps its two-step `macro answer` + `macro resume` recipe, so these passages describe surfaces that still never tick and stay as written: the `resume` comment in `src/service.ts` ("`answer` records the answer but" / "never ticks"), `harness-plugins/opencode_v2/macro-loop/README.md`'s two CLI-recipe passages ("`macro answer` records the answer, and `macro resume` adopts the run and ticks it,"; "`macro answer` records the answer and never ticks"), and `wiki/concepts/macro-loop-run-ownership.md` ("`answer` writes the answer and never" / "ticks"). The one surface that gains a tick is in-process `/macro answer`: in `README.md`'s run-verb section, add a sentence stating that in-process `/macro answer` adopts a tracked answered parked run and requests the debounced wake, while the CLI `macro answer` stays record-only. Because the wiki wording does not change, the `test/docs.test.ts` pins, the wiki `updated` field, and the `log.md` entry stay untouched.

**Out of scope:**

- Shortening the interval or replacing the tick loop with a push-only design.
- Changing `service.answer` to tick: it stays record-only, and the wake is requested by its callers after the write.

## Acceptance

- Writing a child return from a child whose session lives in the owning instance's location (through `macro_return` or a mailbox-file write observed by the idle hook) or an operator answer through an in-process surface (`macro_answer`, `/macro answer`, or the rpc `answer` handler) causes the owning run to be ticked without waiting for the 30-second interval, while the interval timer remains registered; a lane child's `macro_return` write lands in the run's mailbox under the owning runDir and advances on the owning instance's next 30-second interval tick, not through `wake`.
- An idle observation on a dispatched child's session in the owning instance's location wakes that run's tick without waiting for the 30-second interval, proven by a test asserting the idle hook triggers the run's wake; an idle observation from a lane worktree's plugin instance is refused as a wake, writes the background marker only when `event.background` is non-empty and clears it when empty, and leaves the run to the owning instance's next 30-second interval tick.
- A lane child's return write or idle observation executed in the lane worktree's own plugin instance is refused as a wake and leaves the run to the owning instance's next 30-second interval tick, proven by a test asserting the lane instance's `wake` is refused and that the lane child's return write is consumed on the owning instance's next interval tick (the existing marker test "a lane idle hook writes the marker and a later empty idle removes it" already pins the background-bearing write and empty clear).
- A wake for a run whose tick is already in flight does not run a second overlapping tick, and a run owned by another lease holder is not ticked by a foreign wake.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
