---
description: "Permit __pycache__/.pyc and .macro-loop paths in the git_auto_review gate guard and document the exclusions."
scope: plugins/ai_dev/skills/git_auto_review
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Stop ignored bytecode and macro markers aborting the gate window

## Goal

A new ignored `__pycache__` or `.pyc` path and the macro-loop background marker under `.macro-loop/` no longer produce a net tree change that stops a `git_auto_review` run under `a tree change during the gate`; the guard and its documentation state the allowed ignored paths.

## Context

- `plugins/ai_dev/skills/git_auto_review/scripts/run_gate_guard.sh` `is_gate_allowed_path` permits only `.git_auto_review/`, `.git_review/`, and the tests run-output trees.
- A new ignored `__pycache__`/`.pyc` path or the macro-loop background marker written under `.macro-loop/<run>/background/` still counts as a net tree change and stops the run.
- `auto_gate_git.md` names no bytecode suppression, and the marker path in `src/background.ts` still resolves inside the repository's `.macro-loop` root.
- Weekly finding 3 covers this defect.
- Preferred direction: permit `.macro-loop/` and `__pycache__`/`.pyc` in the guard's allowed path set in both the bash and Python checks and document the same exclusions in `auto_gate_git.md` and the git_auto_review skill.

## Approach

1. Add `.macro-loop/` and `__pycache__`/`.pyc` paths to the gate guard's allowed set in `run_gate_guard.sh` and its Python `allowed` counterpart, keeping the guard narrow for real source changes.
2. Update `auto_gate_git.md` and `plugins/ai_dev/skills/git_auto_review/SKILL.md` to state the exclusions.
3. Update the script tests under `tests/git_auto_review/script_tests/` to stage ignored bytecode and a `.macro-loop` marker during the gate window.

## Acceptance

- A script test stages a new ignored `__pycache__/x.pyc` path and a `.macro-loop/.../background/...` marker while the gate runs and asserts the guard does not abort.
- A script test stages a real source change during the gate and asserts the guard still aborts.
- The bash and Python guard allowed-path lists agree, and the tests pin both.
- `auto_gate_git.md` and the git_auto_review `SKILL.md` state the same exclusions.
- `bash tests/git_auto_review/run_all.sh` and `bash tests/git_auto_review/script_tests/run.sh` pass.
