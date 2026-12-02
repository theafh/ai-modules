---
description: "Rename the status snapshot's `cursor` to `stepIndex` and render the position one-based as `step N/M`, so the label stops colliding with the Cursor agent and stops reading as a progress count."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T09:34:00Z
updated: 2026-12-02T11:22:39Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Rename the status position to stepIndex and render it one-based

## Goal

`macro status`, `macro list` (CLI and `/macro list`), and the `macro_runs` tool render the run's position one-based as `step 2/5`, and the snapshot field is named `stepIndex`. The word `cursor` stops appearing in output, where it collides with the Cursor agent, and the number stops reading as a completed count.

## Context

`RunSnapshot.cursor` copies `state.cursor`, and `formatSnapshot` renders it as `cursor ${snapshot.cursor}/${snapshot.totalSteps}`. Both are zero-based indices into the expanded instance list, so a fresh two-instance run prints `cursor 0/2`, which reads as "nothing of two done" when it means "about to run the first of two". `test/cli.test.ts` pins that exact string.

The word also collides inside this repository: the standing repo rules name Cursor as the default behavioral-eval vendor, so an agent reading `cursor` in output has an unrelated meaning already loaded. A database cursor is a read position and a terminal cursor is a display position; neither is a program counter over an expanded instruction list.

`RunSnapshot` is a view type built per call by `snapshotOf` and is not persisted, so renaming the field needs no state migration and no `STATE_VERSION` change. The RPC `status` output is an open object schema, so the rename is a JSON key change for a client that reads it rather than a schema rejection. `formatSnapshot` is the only in-repo reader of the field today, `formatRunList` gains a reader under this task, and two test files construct the type: the `SNAPSHOT` literals in `test/command.test.ts` and `test/tool.test.ts` both carry `cursor: 0`, so the rename has to reach them or `bunx tsc --noEmit` fails on an excess `cursor` and a missing `stepIndex`.

This is separate from `RunState.cursor`, which [the concurrency task](macro-loop_concurrent-session-pool.md) deletes rather than renames. The snapshot field survives that change and is then computed from the records instead of copied from a counter, so this task's field name is permanent.

## Approach

1. **Rename the view field.** Change `RunSnapshot.cursor` to `stepIndex` in `src/snapshot.ts`, and its assignment in `snapshotOf`.
2. **Render one-based.** In `formatSnapshot`, print `step <position>/<total>`, where position is `stepIndex + 1` clamped to the total. Give `formatRunList` the same position so a one-line list answers it.
3. **Pin the boundary cases.** A run on its last instance renders `step <total>/<total>`; a run whose position is at or past the end clamps to the same; a run with no instances renders `step 0/0`, which the `done` fixture exercises today.
4. **Update the pinned tests.** The `cursor 0/2` assertion in `test/cli.test.ts` becomes the one-based text, and the test's own name stops saying cursor. The `SNAPSHOT` literals in `test/command.test.ts` and `test/tool.test.ts` change `cursor: 0` to `stepIndex: 0`, so the typed literals match the renamed field.
5. **Rewrite the existing README row.** The `macro_status` row of the `### Tools` table, which today reads `Report one run's snapshot, or the latest.`, is rewritten in place to name the rendered position as `step N/M`; no README section is added, and no README line names `cursor`.

**Out of scope:** `RunState.cursor` and every other persisted position, which the concurrency task removes. This task touches the view and its render only.

## Acceptance

1. `macro status` prints `step 1/2` for a fresh two-instance run, and no rendered line of `status`, `list`, or the `macro_runs` tool output contains the word `cursor`.
2. A run on its last instance prints `step <total>/<total>`, a run positioned past the end prints the same, and a run with no instances prints `step 0/0`.
3. `status --json` and the RPC `status` output carry a `stepIndex` key and no `cursor` key.
4. `macro list` (CLI and `/macro list`) and the `macro_runs` tool print the same position on each run's line.
5. The `macro_status` row of the README `### Tools` table names the rendered position as `step N/M`.
6. `bunx tsc --noEmit` and `bun test` pass in `harness-plugins/opencode_v2/macro-loop`.
