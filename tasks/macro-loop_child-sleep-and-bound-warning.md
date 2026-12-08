---
description: "Forbid sleeping or polling in a macro child's brief and warn the operator when a dispatched child has consumed most of its bound, so a sleep that burns the bound is visible first."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-08T23:17:24Z
updated: 2026-12-08T23:17:24Z
status: open
reported-by: Andreas Hoffmann
---

# Forbid child sleep and warn before a bound overrun

## Goal

A macro child never sleeps, polls, or waits for a clock time inside its step, and a dispatched child that has consumed most of its bound without a return raises one `bound_warning` log line and one nudge asking it to checkpoint and return. The observable outcome: the operator sees a step burning its bound on a sleep or a stalled wait before the bound kills it, instead of discovering the loss after a three-hour attempt.

## Context

- `src/prompt.ts` `renderPrompt` renders the per-step brief and already carries rule lines such as the commit rule, the push rule, and the summary-token rule. A brief rule is the reachable fix because the spawner's `state()` exposes only `outcome`, `idleAt`, `busyAt`, and `background`; it exposes no tool calls, so a direct sleep detector is not available through the current seam.
- Incident: run `run-20261207144653-ace7d2`, step `s8@t1.w1.r1`, attempt 2 session `ses_dae25b451ffeVCvdKXyx5TDQ5i`. One shell call ran `python3` with `time.sleep` until `2026-12-07T20:52:00Z` and lasted `3,633 s` (60.5 minutes) inside a three-hour bound. Attempt 1 spent `30` to `42` minutes per serial `--vendor claude` eval run (`tests/git_auto_review/evals/run.py`), and both attempts were killed at the three-hour bound as lost children.
- The bound overrun itself is owned by the [bounds-only hot swap task](macro-loop_bounds-only-hot-swap.md), which shipped the ability to extend a bound mid-run. This task covers the child behaviour and the warning, not the bound value.
- `StepRecord` already carries per-attempt flags such as `background` and `recoverFresh`; a one-shot `boundWarned` flag fits the same shape and resets on dispatch.

## Approach

1. **Add the brief rule.** In `renderPrompt`, add a rule line to the non-compacted brief: "Never sleep, poll, or wait for a clock time inside a step. If a command or condition is blocked, write the return with `status: \"failed\"` and a question naming the blocker, or return `status: \"ok\"` with the partial result and what remains." Keep the line beside the existing rule lines so a compacted brief keeps its current shape.
2. **Warn at a bound fraction.** In `reconcile`, when a dispatched record has no return and has consumed a configurable fraction (default 75%) of `instance.boundMs`, append one `bound_warning` line carrying the step, verb, attempt, consumed and bound milliseconds, and send one nudge through the existing nudge path asking the child to checkpoint and return. Set `record.boundWarned` so the warning fires once per dispatch, and clear it in `dispatch` with the other per-attempt fields.
3. **Keep the bound as the kill.** The warning never fails, interrupts, or re-dispatches the child; the existing bound branch remains the only kill, so a child that is legitimately long-running is warned and then handled exactly as today.
4. **Test the seam.** Drive a fake clock past the fraction with a dispatched child, assert one `bound_warning` and one nudge, tick again and assert no second line, and assert a completed child writes none.

**Out of scope:** per-tool-call timeouts and host-side shell limits, which the plugin does not control; and the bound values in `.opencode/macros/*.macro`, which the operator already raised from three hours to five.

## Acceptance

1. A test advances the fake clock to 75% of a dispatched step's bound and asserts exactly one `bound_warning` log line naming the step and the consumed and bound milliseconds, plus one nudge prompt.
2. A second tick past the fraction asserts no second `bound_warning` line, and a child that returns before the fraction asserts none.
3. A test asserts the non-compacted brief carries the no-sleep rule and a compacted brief does not grow a new rule line.
4. The README's step and brief passage states the no-sleep rule and the `bound_warning` event, and `wiki/concepts/macro-loop-bounds-and-retry-budget.md` records the warning, with its `updated:` bumped and one `wiki/log.md` entry.
