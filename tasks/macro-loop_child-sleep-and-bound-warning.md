---
description: "Forbid sleeping or polling in a macro child's brief and warn the operator when a dispatched child has consumed most of its bound, so a sleep that burns the bound is visible first."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-08T23:17:24Z
updated: 2026-12-09T14:29:23Z
status: implemented
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Forbid child sleep and warn before a bound overrun

## Goal

A macro child never sleeps, polls, or waits for a clock time inside its step, and a dispatched child that has consumed most of its bound without a return raises one `bound_warning` log line and one nudge asking it to checkpoint and return. The observable outcome: the operator sees a step burning its bound on a sleep or a stalled wait before the bound kills it, instead of discovering the loss after a three-hour attempt.

## Context

- `src/prompt.ts` `renderPrompt` renders the per-step brief and already carries rule lines such as the commit rule, the push rule, and the summary-token rule. A brief rule is the reachable fix because the spawner's `state()` exposes only `outcome`, `idleAt`, `busyAt`, `background`, `backgroundObserved`, and `liveDescendant`; it exposes no tool calls, so a direct sleep detector is not available through the current seam.
- Incident: run `run-20261207144653-ace7d2`, step `s8@t1.w1.r1`, attempt 2 session `ses_dae25b451ffeVCvdKXyx5TDQ5i`. One shell call ran `python3` with `time.sleep` until `2026-12-07T20:52:00Z` and lasted `3,633 s` (60.5 minutes) inside a three-hour bound. Attempt 1 spent `30` to `42` minutes per serial `--vendor claude` eval run (`tests/git_auto_review/evals/run.py`), and both attempts were killed at the three-hour bound as lost children.
- The bound overrun itself is owned by the [bounds-only hot swap task](archive/macro-loop_bounds-only-hot-swap.md), which shipped the ability to extend a bound mid-run. This task covers the child behaviour and the warning, not the bound value.
- `StepRecord` already carries per-attempt flags such as `background` and `recoverFresh`; a one-shot `boundWarned` flag fits the same shape and resets on dispatch.

## Approach

1. **Add the brief rule.** In `renderPrompt`, add a rule line to the non-compacted brief: "Never sleep, poll, or wait for a clock time inside a step. If a command or condition is blocked, write the return with `status: \"failed\"` and a question naming the blocker, or return `status: \"ok\"` with the partial result and what remains." Keep the line beside the existing rule lines so a compacted brief keeps its current shape.
2. **Warn at a bound fraction.** In `reconcile`, place the branch immediately after the returned-mailbox check and the bound-pause bookkeeping and before the lost-return block and the kill guard `if (boundElapsedMs(record, now) <= instance.boundMs) continue`, so it is reached while the step is still under its bound; then read the consumed time from `boundElapsedMs(record, now)`, the same pause-excluded bound clock the kill branch reads, so time spent paused or awaiting an operator answer never counts toward the fraction. When a dispatched record has no return and that consumed value reaches the 75% fraction, held as the module constant `BOUND_WARN_FRACTION = 0.75` beside `RETURN_GRACE_MS` in `tick.ts` and configurable by editing that constant, append one `bound_warning` line carrying the step, verb, attempt, the consumed milliseconds and the bound milliseconds, and send one nudge as its own `deps.spawner.prompt` call with its own text asking the child to checkpoint and return. The warning prompt is independent of the idle-gated lost-return nudge: that nudge fires only for an idle child after `RETURN_GRACE_MS`, while this prompt fires at the bound fraction regardless of the liveness read. That call is not the idle-gated lost-return nudge: it fires regardless of the liveness read, never sets `record.nudgedAt`, never calls `failMissingReturn`, and swallows a throw without failing the step, so the record stays `dispatched`. Set `record.boundWarned` whether the prompt resolves or throws, so the warning fires once per dispatch, and clear it in `dispatch` with the other per-attempt fields.
3. **Keep the bound as the kill.** The warning never fails, interrupts, or re-dispatches the child; the existing bound branch remains the only kill, so a child that is legitimately long-running is warned and then handled exactly as today.
4. **Test the seam.** Drive a fake clock past the fraction with a dispatched child, assert one `bound_warning` and one nudge, tick again and assert no second line, and assert a completed child writes none.

**Out of scope:** per-tool-call timeouts and host-side shell limits, which the plugin does not control; and the bound values in `.opencode/macros/*.macro`, which the operator already raised from three hours to five.

## Acceptance

1. A test advances the fake clock to 75% of a dispatched step's bound, with the fake child's liveness read reporting a busy session, and asserts exactly one `bound_warning` log line naming the step and the consumed and bound milliseconds, plus exactly one `deps.spawner.prompt` call carrying the warning text, with the record still `dispatched`: no interrupt, no failure, and no re-dispatch, and `record.nudgedAt` stays unset. A prompt call that throws still writes the one line, leaves the record `dispatched`, and applies no `on_error`.
2. A second tick past the fraction asserts no second `bound_warning` line and no second prompt while the record stays `dispatched`, and a child that returns before the fraction asserts none. A step with an open bound pause asserts no `bound_warning` after its wall age passes the fraction while its `boundElapsedMs` stays below it.
3. A test asserts the non-compacted brief carries the no-sleep rule and a compacted brief does not grow a new rule line.
4. A re-dispatched step warns again on its own attempt: after a dispatch warns at the fraction, re-dispatch that step, advance the fake clock past the fraction on the new attempt, and assert exactly one fresh `bound_warning` line and exactly one `deps.spawner.prompt` call carrying the warning text for the new attempt; tick again and assert no second line and no second prompt.
5. `harness-plugins/opencode_v2/macro-loop/README.md` states the no-sleep rule in `#### Return contract`, and in the `## Run directory` paragraph that contains "The nudge is sent only when the runtime's own" rewrites that sentence in place so the lost-return nudge stays idle-gated and the `bound_warning` is a separate, unconditional prompt that reaches a busy child. `wiki/concepts/macro-loop-bounds-and-retry-budget.md` rewrites three sentences in place: "The nudge and the failure both require the runtime's own liveness read to prove nothing is running" under `## An idle child is a lost return`, the same way as the README; "One nudge per dispatch is the contract: `StepRecord.nudgedAt` records the send, so the next tick does not re-nudge" in the same section, so it names the `nudgedAt`-tracked lost-return nudge as one of two prompts a dispatch may now carry while the `bound_warning` is a separate prompt at the bound fraction, independent of the liveness read; and "the runtime interrupts the child rather than asking it to wrap up" under `## Definition`, so the bound stays the kill while the `bound_warning` asks the child to checkpoint and return before it. The page records the `bound_warning` event, has its `updated:` bumped, and gains one `wiki/log.md` entry.
