---
description: "Log a bound overrun as its own event, checkpoint the child's work, and hand the checkpoint to the retry so a bound-killed step continues instead of re-spending its whole attempt from scratch."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-08T23:17:24Z
updated: 2026-12-09T10:42:46Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Checkpoint a bound overrun and resume it on the retry

## Goal

A child killed by its step bound is recorded as a `bound_overrun`, its work is checkpointed under the run directory, and the retry receives that checkpoint and a one-line prior-attempt summary so it continues the work instead of re-deriving it. The observable outcome: a retried bound-killed step starts from the files and the checkpoint the previous attempt left, instead of re-spending a full multi-million-token attempt.

## Context

- `src/tick.ts` `reconcile`'s bound branch interrupts the session and logs `lost_child` with the measured tokens and `durationMs`, then either retries once (`record.retries < 1`, sets the record `pending`) or fails the record. Both `lost_child` appends sit in that branch and nowhere else, so a bound kill is the only thing that emits it, but the name says nothing about the bound; a child that goes idle without writing a return logs `return_missing` from `failMissingReturn` in `src/tick.ts` instead.
- `writeCheckpoint` runs on the `stop` control path and records the step's repo path under `<runDir>/checkpoint/<step>.json`; it does not run on the bound branch. In run `run-20261207144653-ace7d2`, the checkpoint directory holds only `s27@t1.w4.r1.json`, `s28@t1.w4.json`, and `s9@t1.w1.r1.json`, and no file for `s8@t1.w1.r1`.
- The retry is a fresh `dispatch` with a fresh session and the same brief. `src/prompt.ts` `renderPrompt` carries no checkpoint reference, so the new child sees only the lane worktree's files, not what the previous attempt had established.
- Incident: run `run-20261207144653-ace7d2`, step `s8@t1.w1.r1`, attempts 1 and 2 both ended as `lost_child` at the three-hour bound, with `tokens 2,934,781` and `tokens 2,841,978`. The lane worktree `lanes/s1-t1-s2-w1` still exists, so the files survived while the attempt context did not.
- The [bounds-only hot swap task](../macro-loop_bounds-only-hot-swap.md) shipped the ability to extend the bound before it kills the child. This task covers the case where the bound still kills it.

## Approach

1. **Name the overrun.** In `reconcile`'s bound branch, append `bound_overrun` instead of `lost_child` for a child the bound killed, carrying the step, verb, attempt, retries, tokens, `durationMs`, and, when the checkpoint write succeeded, its path. Both `lost_child` appends are in that branch, so the rename leaves `lost_child` emitted nowhere; a child that goes idle without writing a return keeps logging `return_missing` through `failMissingReturn`, unchanged.

**Follow the rename through its consumers.** `src/stats.ts` `aggregateStats` builds a verb's `lost` count and `lostDurations` only from `entry.event === "lost_child"`, so it must count `bound_overrun` beside any remaining `lost_child` to keep a bound overrun in the `macro_stats` report. The `macro_stats` description in `src/tool.ts` ("each verb's lost-child count"), the README's `macro_stats` table row, its "a `lost` count and the censored `lostDurations` of every bound overrun" passage, and its "Every `return`, `lost_child`, `stop`, and `dispatch_failed` log line" passage follow the new name. The two committed fixtures (`test/fixtures/runs/failed/log.jsonl`, `test/fixtures/runs/done/log.jsonl`) are re-pointed, and every other `test/**` and `test/fixtures/**` site that `grep -rn lost_child` hits is updated to `bound_overrun`, re-found at implementation time rather than trusted from a list; the `test/hot-swap.test.ts` assertion `expect(eventNames(runDir)).not.toContain("lost_child")` in the test "an extended bound governs the next reconcile instead of killing the child" is one of them and renames to the `bound_overrun` event so it keeps proving the extended bound spared the child.
2. **Checkpoint before the retry.** Call `writeCheckpoint` with the instance's repo before the record is set `pending` or `failed`, and store that attempt's figures on the record as `record.priorAttempt` (a new `StepRecord` field), carrying the verb, `durationMs`, `tokens`, the `checkpointPath` the writer used, and `forAttempt` — the number of the retry attempt that will receive the block, `record.attempts + 1`, because `dispatch` increments `record.attempts` before it renders the retry's prompt. The verb, duration, and tokens are the same figures the `bound_overrun` log line carries. A failed write logs one `checkpoint_failed` line carrying the step and the error's reason, matching the existing `nudge_failed` and `route_failed` lines, leaves `record.priorAttempt` unset so no retry is sent to a path that does not exist, and does not block the retry; the `bound_overrun` line for that attempt then omits the checkpoint path. `dispatch` emits the prior-attempt block only when `record.priorAttempt.forAttempt` equals the attempt it is dispatching, so a stale checkpoint path is never handed to a later attempt.
3. **Hand it to the retry.** Add a `priorAttempt` field to `renderPrompt`'s input and have `dispatch` fill it from `record.priorAttempt` when `record.priorAttempt.forAttempt` equals the attempt being dispatched, then render a prior-attempt block from that value that names the checkpoint path, the attempt's verb and duration, and the measured tokens, and instructs the child to read the checkpoint and the worktree first and not repeat completed work. A dispatch that does not follow a bound overrun passes no `priorAttempt`, so a later `retry(n)` or `recover_fresh` re-dispatch carries no block.
4. **Test the seam.** Dispatch a step with a short bound, advance the clock past it, and assert the `bound_overrun` line, the checkpoint file, and the retry prompt's prior-attempt block; the idle-child case it also covers is the one Acceptance 3 states.

**Out of scope:** resuming the same host session, which the shipped abandoned-child guard records and re-interrupts rather than resuming; and the bound values, which the operator already raised.

## Acceptance

1. A test dispatches a step with a short bound, advances the fake clock past it, and asserts one `bound_overrun` line naming the step, the attempt, and the checkpoint path, plus a checkpoint file under `<runDir>/checkpoint/`.
2. A test asserts the retry's brief carries the prior-attempt block with the checkpoint path, the verb, the duration, and the measured tokens, and that the retry record keeps those figures under `priorAttempt`.
3. A test asserts a child that goes idle without writing a return still logs `return_missing` and writes no checkpoint.
4. The README's `## Run directory` passage beginning "The bound is the last resort" states the `bound_overrun` event and the checkpoint hand-off, its `macro_stats` row and its `lost`/`lostDurations` passages name `bound_overrun`, the `macro_stats` tool description in `src/tool.ts` names bound overruns, and `wiki/concepts/macro-loop-bounds-and-retry-budget.md` records both, with its `updated:` bumped and one `wiki/log.md` entry.

5. A test asserts `macro_stats` reports a bound overrun in that verb's `lost` count and `lostDurations`, so the renamed event still sizes a `bound=`.

6. A test re-dispatches the step after the bound retry without a new overrun and asserts the new brief carries no prior-attempt block.

7. A test makes the checkpoint write fail for the overrunning attempt (for example by making `<runDir>/checkpoint/` unwritable) and asserts one `checkpoint_failed` line naming the step and the reason, a `bound_overrun` line with no checkpoint path, an unset `priorAttempt`, and the retry still dispatched.
