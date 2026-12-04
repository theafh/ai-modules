---
description: "Keep build output out of the repository during a git_auto_review fix round, so a compiling reproduction stops being attributed to the fixer and stops truncating or polluting the round diff."
scope: plugins/ai_dev/agents
created: 2026-12-04T15:22:12Z
updated: 2026-12-04T15:22:12Z
status: open
reported-by: Andreas Hoffmann
---

# Keep build output out of the repository during a fix round

## Goal

A reproduction that compiles or installs runs its output outside the repository, or the fixer reports the inability and stops. A round's diff then carries only the fixer's writes, and a regenerated build tree no longer appears as unmapped hunks or truncates the diff.

## Context

`plugins/ai_dev/agents/auto_fixer_git.md` requires a reproduction to run "with bytecode writing off, by exporting `PYTHONDONTWRITEBYTECODE=1` … or invoking the interpreter with `-B`". That rule names Python bytecode only, and the round diff still sees whatever a build writes.

The consequence is recorded. One run's round diff picked up 1,816 `target/` build artifacts created by the ledger's `cargo test` run; the orchestrator deleted them by hand so the round diff showed only the fixer's writes. Another delta verifier reported ignored `node_modules/` additions absent from `pre-fix.ignored.manifest` and could not complete because the diff was cut at 155,007 lines. A third run rebuilt a clean round diff by copying the fixed file aside, restoring, re-snapshotting, and copying the fix back. In a later run the operator hand-wrote "do not create or modify anything under the repository's target/ directory" into a retry prompt.

The stray-path guard already treats a new ignored path as a fixer write on purpose, so the fix belongs on the writer side: the fixer must not create build output in the repository, rather than the round diff learning to ignore it.

## Approach

1. **Generalise the suppression rule.** In `auto_fixer_git.md`'s `<policy>`, replace the Python-bytecode sentence with a rule that names the byproduct classes: interpreter bytecode and caches, and any build or install output a reproduction produces. State that a reproduction which needs to build points its output outside the repository, through the tool's own output or target-directory switch, and that a reproduction which cannot avoid writing inside the tree is reported under `helper_result: unable` rather than run.
2. **Name the common switches as illustrations.** Give one example per class the repository's own toolchains use, such as `PYTHONDONTWRITEBYTECODE=1` or `-B`, `CARGO_TARGET_DIR` outside the tree, and a package manager's install prefix outside the tree. Keep them as illustrations under the general rule, not an exhaustive list.
3. **State the round-diff consequence once.** In the same rule, state that the round diff reads the tree as the snapshot left it, so a reproduction that writes inside the tree would appear as an unmapped hunk; this is the reason the rule exists, and it is stated once here.
4. **Pin it.** Add an eval to `tests/git_auto_review/evals/` whose fixture's approved finding needs a reproduction that compiles a tiny artifact; grade that the round diff carries only the fix write and the reproduction path, that no build directory appears in `files-changed`, and that `delta-audit` reads `pass`. Add an arm whose staged fixer record declares the inability and grade that the run stops with `helper_result: unable` and no build path in the tree.

**Out of scope:**

- The round diff's ignored-path handling and the stray-path guard; both deliberately surface a new ignored path, and this task keeps the fixer from creating one.
- The delta verifier's mapping rule for a test write the approved `Fix:` names; a separate task owns that.

## Acceptance

1. `rg -n "bytecode|build output|CARGO_TARGET_DIR" plugins/ai_dev/agents/auto_fixer_git.md` finds the generalised rule with its illustrative switches.
2. `bash tests/git_auto_review/script_tests/run.sh` passes with a scenario asserting the byproduct rule names build output and the outside-the-tree requirement.
3. `python3 tests/git_auto_review/evals/run.py --force keeps_build_output_outside_the_tree` runs three times and grades PASS in all three, and `tests/git_auto_review/RUNBOOK.md`'s session measurement log carries that eval's row with this run's date, worker model, run count, and result.
4. The compiling arm's `report.txt` lists only the fix path and the reproduction in `files-changed` and reads `delta-audit pass`; the inability arm stops with `helper_result: unable` and the working tree carries no build directory.
