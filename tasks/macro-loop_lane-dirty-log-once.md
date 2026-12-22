---
description: "Log lane_dirty once per dirty episode for ordinary lanes and once per tick, not twice through duplicate settleAll calls."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Log lane_dirty once per dirty episode

## Goal

A dirty ordinary lane logs `lane_dirty` once when it enters the dirty state and not again every tick or twice per running tick; the flag resets when the lane becomes clean or is removed.

## Context

- `src/tick.ts` `finalizeLanes` logs `lane_dirty` unconditionally for a dirty lane key with no once-per-lane guard.
- The tick calls `settleAll` before and after `schedule`, so a running tick can log the same lane twice.
- In `run-20261220152555-824f0d`, ordinary lane `s191/t1/s203/w1` logged paired identical-timestamp `lane_dirty` lines every 30 seconds from 20:06:23Z to the stop (485 of the run's 492 `lane_dirty` events), and `s191/t1/s214/w1` logged 7 more.
- Worktree blocks already retain once through `retainWorktree`; the per-tick noise persists for ordinary `foreach` lanes.

## Approach

1. Record a per-lane dirty-logged state in the run state and log `lane_dirty` only on the transition into the dirty state, clearing it when the lane becomes clean or is removed.
2. Ensure one tick does not log the same transition twice through the two `settleAll` calls.
3. Add tests in `test/lane.test.ts` for two consecutive ticks and for a clean-then-dirty transition.

## Acceptance

- A test ticks a dirty ordinary lane twice and asserts one `lane_dirty` line for the episode; a second tick adds none.
- A test cleans the lane and dirties it again and asserts a new `lane_dirty` line appears.
- The existing worktree-retention test still passes.
- The package tests and type check pass.
