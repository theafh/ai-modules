---
description: "Remove the trailing commit and lane-branch push from the lane-fold user macro and stop it hard-coding one archived ai-modules task path."
scope: "opencode user macros"
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T17:19:59Z
status: finished
implemented-by: Andreas Hoffmann
design-extended: false
reported-by: Andreas Hoffmann
---

# Fix the lane-fold-resolver user macro

## Goal

The `macro-loop-lane-fold-resolver-and-isolation-ship` macro no longer spends a redundant commit or pushes an ephemeral lane branch, and it no longer sits in the user macro store hard-coding one ai-modules task path: it lives in the repository's `.opencode/macros/` with a parameterized selector, or it is removed as obsolete.

## Context

- The macro lives at `~/.config/opencode/macros/macro-loop-lane-fold-resolver-and-isolation-ship.macro` with a hard-coded selector `files(glob=tasks/macro-loop_lane-fold-resolver-and-isolation.md)` for an archived ai-modules task.
- The README macro-store contract says a macro belonging to one repository lives in that repository's `.opencode/macros/` and is committed with it; the shipped single-task template parameterizes the same selector.
- Its trailing `step commit` after the review repeat runs on a clean tree; in `run-20261221192947-8bbee9` it spent 135,454 tokens and 60 seconds.
- Its trailing `step push` runs inside the `foreach` lane, so the child pushes the temporary lane branch `macro-lane/<runId>/<key>` that lane removal deletes, while the lane fold already pushed `main`; the step spent 126,281 tokens and 90 seconds.
- Preferred direction: remove both trailing steps; the review repeat ends with commit and the lane fold pushes the run branch.

## Approach

1. Delete the trailing `step commit` and `step push` after the review repeat; rely on the repeat's commit and the lane fold push.
2. Move the macro into the ai-modules `.opencode/macros/` directory with a `param task_file` and a `tasks(name=$task_file)` selector and remove the user-store copy, leaving no user-store file with a hard-coded ai-modules task path. Keep the macro as this parameterized repo-local form rather than deleting it, so Approach steps 3 and 4 and the repo-local Acceptance items apply to the moved macro.
3. While editing, use contract review exclusions rather than `"ignore changes to task files"`: pass both `exclude tasks/` and `exclude .opencode/macros/` on the review step, matching the live sibling task `tasks/archive/macro-loop_seed-commit-review-scope.md`, which requires every lane macro under `.opencode/macros/` to carry both pathspecs.
4. Validate and dry-run the resulting macro.

## Acceptance

- No file in `~/.config/opencode/macros/` contains the hard-coded selector `tasks/macro-loop_lane-fold-resolver-and-isolation.md` for this macro.
- Either a repo-local macro exists under `.opencode/macros/` using `param task_file` and `tasks(name=$task_file)`, or the obsolete macro file is removed; the repo-local form passes `macro_validate` and dry-runs.
- The resulting macro has no trailing commit or push step after its review repeat.
- The review step argument uses a contract `exclude` input.
