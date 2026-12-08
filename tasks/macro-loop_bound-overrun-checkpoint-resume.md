---
description: "Log a bound overrun as its own event, checkpoint the child's work, and hand the checkpoint to the retry so a bound-killed step continues instead of re-spending its whole attempt from scratch."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-08T23:17:24Z
updated: 2026-12-08T23:17:24Z
status: open
reported-by: Andreas Hoffmann
---

# Checkpoint a bound overrun and resume it on the retry

## Goal

A child killed by its step bound is recorded as a `bound_overrun`, its work is checkpointed under the run directory, and the retry receives that checkpoint and a one-line prior-attempt summary so it continues the work instead of re-deriving it. The observable outcome: a retried bound-killed step starts from the files and the checkpoint the previous attempt left, instead of re-spending a full multi-million-token attempt.

## Context

- `src/tick.ts` `reconcile`'s bound branch interrupts the session and logs `lost_child` with the measured tokens and `durationMs`, then either retries once (`record.retries < 1`, sets the record `pending`) or fails the record. The same event name and shape cover both a vanished child and a bound kill, so the operator cannot tell them apart in `log.jsonl`.
- `writeCheckpoint` runs on the `stop` control path and records the step's repo path under `<runDir>/checkpoint/<step>.json`; it does not run on the bound branch. In run `run-20261207144653-ace7d2`, the checkpoint directory holds only `s27@t1.w4.r1.json`, `s28@t1.w4.json`, and `s9@t1.w1.r1.json`, and no file for `s8@t1.w1.r1`.
- The retry is a fresh `dispatch` with a fresh session and the same brief. `src/prompt.ts` `renderPrompt` carries no checkpoint reference, so the new child sees only the lane worktree's files, not what the previous attempt had established.
- Incident: run `run-20261207144653-ace7d2`, step `s8@t1.w1.r1`, attempts 1 and 2 both ended as `lost_child` at the three-hour bound, with `tokens 2,934,781` and `tokens 2,841,978`. The lane worktree `lanes/s1-t1-s2-w1` still exists, so the files survived while the attempt context did not.
- The [bounds-only hot swap task](macro-loop_bounds-only-hot-swap.md) shipped the ability to extend the bound before it kills the child. This task covers the case where the bound still kills it.

## Approach

1. **Name the overrun.** In `reconcile`'s bound branch, append `bound_overrun` instead of `lost_child` for a child the bound killed, carrying the step, verb, attempt, retries, tokens, `durationMs`, and the checkpoint path. Keep `lost_child` for a child that vanished without the bound firing.
2. **Checkpoint before the retry.** Call `writeCheckpoint` with the instance's repo before the record is set `pending` or `failed`, and store the path on the record (`record.checkpointPath`). A failed write is logged and does not block the retry.
3. **Hand it to the retry.** Extend `renderPrompt` with a prior-attempt block that names the checkpoint path, the attempt's verb and duration, and the measured tokens, and instructs the child to read the checkpoint and the worktree first and not repeat completed work. Pass the block only when `record.checkpointPath` is set.
4. **Test the seam.** Dispatch a step with a short bound, advance the clock past it, and assert the `bound_overrun` line, the checkpoint file, and the retry prompt's prior-attempt block; assert a vanished child still logs `lost_child`.

**Out of scope:** resuming the same host session, which the abandoned-child guard task owns; and the bound values, which the operator already raised.

## Acceptance

1. A test dispatches a step with a short bound, advances the fake clock past it, and asserts one `bound_overrun` line naming the step, the attempt, and the checkpoint path, plus a checkpoint file under `<runDir>/checkpoint/`.
2. A test asserts the retry's prompt carries the prior-attempt block with the checkpoint path and the measured tokens, and that the retry record keeps `checkpointPath`.
3. A test asserts a child that vanishes without the bound firing still logs `lost_child` and writes no checkpoint.
4. The README's bounds and retry passage states the `bound_overrun` event and the checkpoint hand-off, and `wiki/concepts/macro-loop-bounds-and-retry-budget.md` records both, with its `updated:` bumped and one `wiki/log.md` entry.
