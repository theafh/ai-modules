---
description: "Exclude a stall gap from the step bound clock so a ticker outage neither kills a live step nor inflates its consumed time, and document the run wallclock as a calendar deadline."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-12T09:56:45Z
updated: 2026-12-12T10:24:36Z
status: ready
reported-by: Andreas Hoffmann
---

# Exclude a stall gap from the step bound clock

## Goal

A stretch in which the runtime itself did not tick — the host slept or suspended the app, the server was down, or the ticker was wedged — stops the step bound clock, so it neither kills a live step at its `bound=` nor shows up as consumed time in `macro status`. The runtime already measures the gap: `run.lastTickAt` records the last observed tick, and a gap longer than the registry's two-minute stale window is treated exactly like an operator pause that began at that last tick. The run-level `budget wallclock` keeps its current meaning as calendar time from run start, and the package README and the bounds wiki page state that contrast so the next reader does not have to derive it from the code.

## Context

- The exclusion mechanism is one interval per dispatch: `StepRecord.boundPausedAt` (the open interval) and `boundPausedMs` (the banked total) in `src/state.ts`, subtracted by `boundElapsedMs`. `openDispatchedWaits` in `src/tick.ts` opens the interval on every dispatched record at a given instant, and reconcile closes it on the first tick that observes no wait. The finished task [macro-loop_step-bound-pause](archive/macro-loop_step-bound-pause.md) shipped that mechanism, and its `**Out of scope:**` block left "the run's `budget wallclock` window" untouched.
- A stall opens nothing today: the interval opens only at transitions the runtime performs (a `pause` control in `applyControl`, a `park`, a child's pending question), and a stall is the absence of ticks, so no code runs to open it. `state.run.lastTickAt` is already written at the end of every tick, and reconcile's question branch already opens a first-observed wait at that instant.
- `STALE_MS` in `src/registry.ts` is two minutes, four missed 30-second ticks, and it is the threshold that labels a run `stalled` for `macro status`, `macro registry`, and the desktop bar. Reusing it makes the excluded stretch begin exactly where the operator's own stalled label begins.
- The measured case: run `run-20261211225824-60859c`, step `s11@w1.r1` (review). The child returned at `02:25:22Z` and the tick that processed it ran at `07:43:42Z`, so the ticker was silent for 5h18m. The record carries `boundPausedMs: 0` and logs 7h42m50s against 2h24m of child work, and `macro stats` therefore reports `review p50 462.8` minutes against the 360-minute bound the spec sets.
- The documented rule this task makes true: the README passage beginning "The bound measures active work only" and the `## Definition` paragraph of [the bounds page](wiki/concepts/macro-loop-bounds-and-retry-budget.md) both say the bound measures active work rather than wall-clock time from dispatch.
- The run budget is the other clock: `src/snapshot.ts` renders `wallclock` as `now - budgetOrigin`, `exceedsBudget` in `src/budget.ts` compares the same subtraction, and `budgetOrigin` moves only when a resume re-arms a budget stop in `src/tick.ts`. Nothing documents that a stall counts against it.

## Approach

1. **Open the interval on a stall gap.** At the top of `tick` in `src/tick.ts`, after `readState` and before `applyControl`, compute the gap as `now - (state.run.lastTickAt ?? now)`. When it exceeds `STALE_MS`, call `openDispatchedWaits(state, state.run.lastTickAt)` — the last instant the run was observed running — and append one `stall_gap` log line carrying the gap in milliseconds and the id of each dispatched record it opened. Passing `lastTickAt` rather than `now` keeps the bank exact: reconcile's existing waiting-false branch closes the interval at this tick's `now`, so `boundPausedMs` grows by exactly the gap. A record with an interval already open (a paused run, a parked step, a child question) is left alone by `openDispatchedWaits`, so one operator wait that spans the gap counts once.
2. **Keep the question branch single-counted.** Reconcile's question branch opens only when `boundPausedAt` is unset, so the interval step 1 opened at `lastTickAt` stays open and the question's stretch is excluded from that instant rather than charged a second time.
3. **Accept the one undercount.** A tick that itself runs longer than `STALE_MS` reads as a gap on the next tick and is excluded. The runtime cannot observe child work during a gap, and a ticker that slow is supervising nothing, so the bound treats the stretch as inactive.
4. **Leave the statistics raw.** The `return` and `lost_child` `durationMs` values and `macro stats` keep measuring dispatch-to-return including every wait, as the README already states; the bound clock is the only consumer of the new exclusion.
5. **Document both clocks.** Rewrite the README passage that begins "The bound measures active work only" so the excluded set also names a stretch where the runtime did not tick and the two-minute window, and add one sentence that `budget wallclock` is calendar time from run start and so includes such a stretch. Rewrite the `## Definition` paragraph of `wiki/concepts/macro-loop-bounds-and-retry-budget.md` to the same effect, extend its "The excluded time is one interval per dispatch" paragraph with the gap rule, bump the page's `updated:` frontmatter, and append one entry to `wiki/log.md` naming the page and what changed.
6. **Raise the package version.** Advance the patch component of `harness-plugins/opencode_v2/macro-loop/package.json` and mirror the same number in the `macro-loop` entry of the workspace `harness-plugins/opencode_v2/bun.lock`, per the standing repo rules.

**Out of scope:** pausing the run-level `budget wallclock` across a stall — it stays a calendar deadline from run start, and this task documents that instead of changing it; changing `macro stats` or the `durationMs` values to exclude waits; the snapshot's run-level `elapsedMs` lifetime display; the registry's heartbeat, its `STALE_MS` label, and the desktop surfaces that show it.

## Acceptance

1. A test in `test/state-machine.test.ts` dispatches a step with a short `bound=` while the fake child stays busy, advances the fake clock past `STALE_MS` without ticking, then ticks, and asserts the record is still `dispatched` with no `bound_overrun` line and that `boundPausedMs` grew by the advanced gap.
2. A test advances the fake clock past the remaining bound after that first tick and asserts the next tick applies the bound, so the exclusion shortens the kill by the gap rather than disabling it.
3. A test pauses a run with a step in flight, advances the clock past `STALE_MS` without ticking, resumes and ticks, and asserts `boundPausedMs` equals the union of the pause and the gap once, not their sum.
4. A test advances the fake clock by less than `STALE_MS` without ticking and asserts `boundPausedMs` stays unchanged, so an ordinary 30-second tick interval never freezes the bound.
5. A test asserts the `stall_gap` log line carries the gap in milliseconds and the id of each dispatched record it opened.
6. A test dispatches a step with a pending child question, advances past `STALE_MS` without ticking, ticks, and asserts the interval is counted once from `lastTickAt`, with no double count when the question later closes.
7. The README passage that begins "The bound measures active work only" carries the stall exclusion and the `budget wallclock` deadline sentence, and no older copy of that passage remains.
8. The `## Definition` paragraph of `wiki/concepts/macro-loop-bounds-and-retry-budget.md` states the same rule, the paragraph there beginning "The excluded time is one interval per dispatch" names the stall gap and the two-minute window instead of enumerating only pause, budget, park, and the question check, the page's `updated:` frontmatter is bumped, and `wiki/log.md` carries the entry naming the page.
9. `bun test test/state-machine.test.ts` and `bun run typecheck` pass from `harness-plugins/opencode_v2/macro-loop`.
10. `package.json` and the `macro-loop` entry in `bun.lock` carry the same new version number, one patch component above the version the task found.
11. A test in `test/snapshot.test.ts` dispatches a step, advances the fake clock past `STALE_MS` without ticking, ticks, and asserts `snapshotOf(state, runDir, clock.now()).currentStep.elapsedMs` equals the step's pre-gap active time rather than the gap-inflated value, so `macro status` does not show the gap as consumed time; the assertion fails before the change and passes after it.
