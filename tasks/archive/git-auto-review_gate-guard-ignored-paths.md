---
description: "Permit __pycache__/.pyc and .macro-loop paths in the git_auto_review gate guard and document the exclusions."
scope: plugins/ai_dev/skills/git_auto_review
created: 2026-12-22T09:00:21Z
updated: 2026-12-23T16:28:03Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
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

1. Add `.macro-loop/` and the bytecode selector — any repo-relative path carrying a `__pycache__` segment at any depth and any path ending in `.pyc` — to the gate guard's allowed set in `run_gate_guard.sh` and its Python `allowed` counterpart, keeping the guard narrow for real source changes.
2. Update `auto_gate_git.md`, `plugins/ai_dev/skills/git_auto_review/SKILL.md`, and the three permitted-path enumerations in `plugins/ai_dev/skills/git_auto_review/scripts/run_gate_guard.sh` (the header comment, the `usage()` Behavior bullet, and the `is_gate_allowed_path` comment) to state the same exclusions. In `auto_gate_git.md`, add the statement inside `<tree_immutability>` as its own sentence recording that the gate guard tolerates already-ignored `__pycache__`/`.pyc` and `.macro-loop/` paths that appear during the gate window while the gate itself still writes nothing, leaving the block's write-permission list ("The gate writes only these permitted paths: …") unchanged.
3. Update the script tests under `tests/git_auto_review/script_tests/` to stage ignored bytecode and a `.macro-loop` marker during the gate window.

**Out of scope:**

- Extending the `__pycache__`/`.pyc` and `.macro-loop/` exclusions into `run_snapshot.sh`, `run_round_diff.sh`, or `run_restore.sh`, whose own `is_run_owned_path` exclusion sets stay as they are; this task changes only the gate guard's allowed set. The consequence is accepted here: a `.macro-loop` marker or bytecode file created after Snapshot is captured as a new ignored path in `round-r<round>.diff.txt`, and Restore deletes a fixer-added ignored file the manifest lacks.

## Acceptance

- A script test stages a new ignored `__pycache__/x.pyc` path and a `.macro-loop/.../background/...` marker while the gate runs and asserts the guard does not abort.
- A script test stages a nested ignored bytecode path such as `plugins/ai_dev/skills/task/scripts/__pycache__/x.pyc` during the gate window and asserts the guard does not abort.
- A script test stages a real source change during the gate and asserts the guard still aborts.
- The bash and Python guard allowed-path lists agree, and the tests pin both.
- `auto_gate_git.md` and the git_auto_review `SKILL.md` state the same exclusions.
- `auto_gate_git.md`'s `<tree_immutability>` write-permission list ("The gate writes only these permitted paths: …") is unchanged and still names only the evidence-scratch directory, the `.git_auto_review/` relay directory, and the `.git_review/` record, while the same block states the guard's tolerance for ignored `__pycache__`/`.pyc` and `.macro-loop/` paths.
- `run_gate_guard.sh --help` lists the same permitted paths the guard implements, and a script test asserts that list matches the guard's allowed set.
- `bash tests/git_auto_review/run_all.sh` and `bash tests/git_auto_review/script_tests/run.sh` pass.
