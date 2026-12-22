---
description: "Render the archived task path in post-finish step briefs instead of the frozen pre-archive work item path."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Resolve an archived task path in post-finish briefs

## Goal

A step brief dispatched after a `finish` step archived its task renders the archived path (or a clear archive hint), not a pre-archive path that no longer exists, while a live task keeps its path and a genuinely missing file still reports missing.

## Context

- `src/prompt.ts` `renderPrompt` prints the frozen `instance.workItem.path` verbatim.
- `state.run.workSet` and `workSets` are written at run start and hot-swap only, so a `finish` step that archives a task does not refresh the work item.
- In `run-20261221191210-07f697` and `run-20261221192947-8bbee9`, steps after `finish` received the pre-archive `tasks/<name>.md` path that no longer exists.
- Weekly finding 7 covers the same defect.
- Preferred direction: resolve or hint the archived path in the brief renderer when the recorded path is gone.

## Approach

1. In `renderPrompt` (or work-item rendering), when the recorded task path does not exist and a matching file exists under `tasks/archive/`, render the archived path or an archive hint.
2. Keep the live path unchanged when the file exists; report a genuinely missing file rather than masking it.
3. Update the README brief rendering note and add tests in `test/state-machine.test.ts` or `test/prompt` tests.

## Acceptance

- A test runs a `finish` step that archives a task and a later step whose prompt contains the archived path (or archive hint) and not the missing pre-archive path.
- A test for a live task keeps the live path.
- A test for a task file present in neither location still reports the missing path.
- The package tests and type check pass.
