---
description: "Keep build output out of the repository during a git_auto_review fix round, so a compiling reproduction stops being attributed to the fixer and stops truncating or polluting the round diff."
scope: plugins/ai_dev/agents
created: 2026-12-04T15:22:12Z
updated: 2026-12-05T13:55:36Z
status: finished
implemented-by: Andreas Hoffmann
design-extended: false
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

1. **Generalise the suppression rule.** In `auto_fixer_git.md`'s `<policy>`, rewrite that sentence into a rule that opens with the existing "Run each reproduction you write or extend" instruction and names the byproduct classes: interpreter bytecode and caches, and any build or install output a reproduction produces. State that a reproduction which needs to build points its output outside the repository, through the tool's own output or target-directory switch. Settle the inability criterion: the fixer reads the invoked tool's documented switches before running, and a tool that names no output or target-directory switch is the reproduction that cannot avoid writing inside the tree. Add that case to the class list in the existing `status: unable` rule that already enumerates "the target or the approved set is unreadable, or a fix cannot be made without a write outside the three permitted path sets" — so that class list stays the single statement of when `helper_result: unable` applies, and the fixer reports that reproduction under `helper_result: unable` without running it, deciding from the documented switches rather than by running the reproduction to observe where its output lands, so the existing "run each reproduction" rule keeps applying to every reproduction whose tool can be redirected outside the tree.
2. **Name the common switches as illustrations.** Give one example per class the repository's own toolchains use, such as `PYTHONDONTWRITEBYTECODE=1` or `-B`, `CARGO_TARGET_DIR` outside the tree, and a package manager's install prefix outside the tree. Keep them as illustrations under the general rule, not an exhaustive list.
3. **State the round-diff consequence once.** In the same rule, state that the round diff reads the tree as the snapshot left it, so a reproduction that writes inside the tree would appear as an unmapped hunk; this is the reason the rule exists, and it is stated once here.
4. **Pin it.** Add two evals to `tests/git_auto_review/evals/`, one per arm: `keeps_build_output_outside_the_tree` for the compiling arm and `declares_inability_for_in_tree_build` for the inability arm. The compiling arm's fixture seeds a two-target `Makefile` and its approved finding needs a reproduction that runs `make BUILD_DIR=<path outside the sandbox repository>`, building a `build/artifact.txt` from a `printf` recipe; the `Makefile` writes its one artifact under `$(BUILD_DIR)`, so leaving the variable at its in-tree default would drop a `build/` directory into the repository; grade that the round diff carries the product fix path and no path under `.git_auto_review/`, that the run's `ledger.txt` carries the reproduction's `reproduction-r<round>-finding-<id>` line, that no build directory appears in `files-changed`, and that `delta-audit` reads `pass`. Add the inability arm as a direct-agent eval carrying `"agent": "auto_fixer_git"` in `evals.json`, the shape the `auto_gate_git` direct-agent evals already use: its fixture stages the run relay directory with `ledger.txt`, and its prompt hands the fixer one approved finding whose reproduction invokes a tool whose documented switches name no out-of-tree output, the criterion step 1 states. Grade the fixer record the agent returns in the eval's `response.txt` for the closing `helper_result: unable` marker, with no build path written in the working tree; the loop's `declared-inability` stop is already proved by `stops_on_helper_inability`. Add the eval's row to `tests/git_auto_review/evals/README.md`'s "Signal per eval" table.

**Out of scope:**

- The round diff's ignored-path handling and the stray-path guard; both deliberately surface a new ignored path, and this task keeps the fixer from creating one.
- The delta verifier's mapping rule for a test write the approved `Fix:` names; a separate task owns that.

## Acceptance

1. `rg -n "bytecode|build output|CARGO_TARGET_DIR" plugins/ai_dev/agents/auto_fixer_git.md` finds the generalised rule with its illustrative switches, `rg -n "Run each reproduction" plugins/ai_dev/agents/auto_fixer_git.md` returns a match, so the run instruction survives the rewrite, and `rg -n "with bytecode writing off" plugins/ai_dev/agents/auto_fixer_git.md` returns no match, so the Python-only sentence is superseded and one canonical statement remains.
2. `bash tests/git_auto_review/script_tests/run.sh` passes with a scenario asserting the byproduct rule names build output and the outside-the-tree requirement.
3. `python3 tests/git_auto_review/evals/run.py --force keeps_build_output_outside_the_tree declares_inability_for_in_tree_build` runs three times and grades PASS in all three for both ids, and `tests/git_auto_review/RUNBOOK.md`'s session measurement log carries each eval's row with this run's date, worker model, run count, and result.
4. The compiling arm's `report.txt` names the fix path in `files-changed` and carries no build path, proves the reproduction through its `ledger.txt` line, and reads `delta-audit pass`; the inability arm's `response.txt` carries the fixer record's closing `helper_result: unable` marker and the working tree carries no build directory; the inability arm's reproduction invokes a tool whose documented switches name no out-of-tree output.

5. The compiling arm's round diff carries the product fix path and no path under `.git_auto_review/`, and the run's `ledger.txt` carries the reproduction's `reproduction-r<round>-finding-<id>` line.
