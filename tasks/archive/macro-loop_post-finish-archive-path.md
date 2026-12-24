---
description: "Render the archived task path in post-finish step briefs instead of the frozen pre-archive work item path."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T06:32:47Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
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

1. In `renderPrompt` (or work-item rendering), when the recorded task path does not exist and a matching file exists under `tasks/archive/`, render the resolved archived path `tasks/archive/<name>.md` for every rendered occurrence of the moved task path in the brief — the work-item id, the work-item path, and any argument resolved from a path-valued work-item id (such as `$task` from a `files()` item) — with no archive hint appended to the missing pre-archive path.
2. Keep the live path unchanged when the file exists; when the file exists in neither location, render the recorded path unchanged with no archive path or archive hint.
3. Add the README note under `## Selectors` (the README has no brief work-item rendering note yet) and add tests in `test/params.test.ts` for `renderPrompt` output and in `test/state-machine.test.ts` for the dispatch path.

## Acceptance

- A test on a path-valued fixture — a `files(...)` item whose id and path are both the task path, or a `foreach` binding a path-valued `$task` argument — runs a `finish` step that archives a task and a later step whose prompt contains the archived path and not the missing pre-archive path in the work-item id, the work-item path, and the resolved argument.
- A test for a live task keeps the live path.
- A test for a task file present in neither location asserts the recorded path appears and no archive path or archive hint appears.
- The macro-loop README (`harness-plugins/opencode_v2/macro-loop/README.md`) carries a brief-rendering passage under `## Selectors` stating that a post-`finish` step brief renders a moved task's archived path under `tasks/archive/` rather than the missing pre-archive path.
- The package tests and type check pass.
