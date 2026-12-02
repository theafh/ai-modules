---
description: "Rename the status snapshot's `cursor` to `stepIndex` and render the position one-based as `step N/M`, so the label stops colliding with the Cursor agent and stops reading as a progress count."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T09:34:00Z
updated: 2026-12-02T09:34:00Z
status: open
reported-by: Andreas Hoffmann
---

# Rename the status position to stepIndex and render it one-based

## Goal

`macro status` and `macro runs` name the run's position `stepIndex` and render it one-based as `step 2/5`. The word `cursor` stops appearing in output, where it collides with the Cursor agent, and the number stops reading as a completed count.

## Context

`RunSnapshot.cursor` copies `state.cursor`, and `formatSnapshot` renders it as `cursor ${snapshot.cursor}/${snapshot.totalSteps}`. Both are zero-based indices into the expanded instance list, so a fresh two-instance run prints `cursor 0/2`, which reads as "nothing of two done" when it means "about to run the first of two". `test/cli.test.ts` pins that exact string.

The word also collides inside this repository: the standing repo rules name Cursor as the default behavioral-eval vendor, so an agent reading `cursor` in output has an unrelated meaning already loaded. A database cursor is a read position and a terminal cursor is a display position; neither is a program counter over an expanded instruction list.

`RunSnapshot` is a view type built per call by `snapshotOf` and is not persisted, so renaming the field needs no state migration and no `STATE_VERSION` change. The RPC `status` output is an open object schema, so the rename is a JSON key change for a client that reads it rather than a schema rejection; no in-repo consumer reads the field except the two formatters.

This is separate from `RunState.cursor`, which [the concurrency task](macro-loop_concurrent-session-pool.md) deletes rather than renames. The snapshot field survives that change and is then computed from the records instead of copied from a counter, so this task's field name is permanent.

## Approach

1. **Rename the view field.** Change `RunSnapshot.cursor` to `stepIndex` in `src/snapshot.ts`, and its assignment in `snapshotOf`.
2. **Render one-based.** In `formatSnapshot`, print `step <position>/<total>`, where position is `stepIndex + 1` clamped to the total. Give `formatRunList` the same position so a one-line list answers it.
3. **Pin the boundary cases.** A run on its last instance renders `step <total>/<total>`; a run whose position is at or past the end clamps to the same; a run with no instances renders `step 0/0`, which the `done` fixture exercises today.
4. **Update the pinned tests.** The `cursor 0/2` assertion in `test/cli.test.ts` becomes the one-based text, and the test's own name stops saying cursor.
5. **Document.** The README passage that describes the status output names `step`, and no README line names `cursor`.

**Out of scope:** `RunState.cursor` and every other persisted position, which the concurrency task removes. This task touches the view and its render only.

## Acceptance

1. `macro status` prints `step 1/2` for a fresh two-instance run, and no rendered line of `status` or `runs` contains the word `cursor`.
2. A run on its last instance prints `step <total>/<total>`, a run positioned past the end prints the same, and a run with no instances prints `step 0/0`.
3. `status --json` and the RPC `status` output carry a `stepIndex` key and no `cursor` key.
4. `macro runs` prints the same position on each run's line.
5. The README passage describing the status output names `step`.
