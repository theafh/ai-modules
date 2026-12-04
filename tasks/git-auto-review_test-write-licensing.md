---
description: "License a project-tree test write in the delta audit when the approved Fix names its path, and have the fixer name every path it writes, so a correct fix stops being restored as an unmapped hunk."
scope: plugins/ai_dev/agents
created: 2026-12-04T15:22:12Z
updated: 2026-12-04T15:22:12Z
status: open
reported-by: Andreas Hoffmann
---

# License the test write the approved fix requires

## Goal

The delta verifier maps a hunk to the approved finding whose `Fix:` names the hunk's path, even when that path sits away from the finding's `location`. The fixer names every path it writes in its record, and the gate's `Fix:` sentence may name the paths a fix writes. A fix that adds the test its own finding requires therefore lands instead of being restored as an unmapped hunk.

## Context

`plugins/ai_dev/agents/auto_fixer_git.md` permits "a test the finding's `Fix:` itself requires" as a fix write in the project's tree with `kind` `fix`. `plugins/ai_dev/agents/auto_verifier_git.md` maps a hunk only to "the approved finding `id` whose anchored fix the hunk carries" or to a ledger-named reproduction path, and marks any other changed line `unmapped`. A test file away from the finding's `location` can therefore never be mapped, and the round is restored.

The stopping case is recorded. In one run the delta audit marked `harness-plugins/opencode_v2/macro-loop/test/ticker.test.ts` unmapped, the round was restored, the retry re-applied the full approved set, the second audit returned unmapped again, and the run stopped on the second-unmapped condition. The orchestrator's own report reads "stopped on a second unmapped-hunk result, leaving finding 10 unapplied even though its fix was correct and tested."

The stop is contingent rather than mechanical: two of the four delta-unmapped retries in the corpus recovered, because the retry was told which hunks failed and avoided the unlicensable write. The structural half holds in every case: a test written for a finding whose `location` is a source line cannot be mapped under the current rule.

## Approach

1. **Widen the mapping rule.** In `auto_verifier_git.md`'s delta-mode rule, add that a hunk maps to the approved finding whose `Fix:` names the hunk's path, whether or not the path sits at the finding's `location`. Keep the existing anchored-fix and reproduction mappings ahead of it, and keep `unmapped` for a hunk whose path no approved `Fix:` names and no reproduction covers.
2. **Require the fixer to name its paths.** In `auto_fixer_git.md`'s write-set rule and its report contract, require one `path` line per written path with the finding id, so the orchestrator and a later reader can see which paths the fix claimed. This is the record the verifier's path rule reads in practice.
3. **Let the gate name paths.** In `plugins/ai_dev/skills/git_auto_review/SKILL.md`'s `<convergence>` and in `auto_gate_git.md`'s finding block, state that a finding's `Fix:` may name the paths the fix writes, tests included, and that a fix naming none is anchored at its `location` alone.
4. **Pin it.** Add an eval to `tests/git_auto_review/evals/` whose fixture's approved finding requires a test at a path away from its `location`; grade that the delta audit maps the test hunk to that finding, no restore runs, and the test file is present in the working tree at the stop. Add an arm whose fixture's fixer writes a path no `Fix:` names; grade that the hunk stays `unmapped` and the round restores.

**Out of scope:**

- Excluding new ignored build paths from the round diff; the stray-path guard deliberately surfaces those, and a separate rule keeps the fixer from building in the repository.
- The byproduct-suppression rule for compiled output; [the build-byproduct task](git-auto-review_git-auto-fixer-build-byproducts.md) owns it.

## Acceptance

1. `rg -n "names the hunk's path|path the approved finding" plugins/ai_dev/agents/auto_verifier_git.md` finds the widened mapping rule, and `rg -n "path:" plugins/ai_dev/agents/auto_fixer_git.md` finds the required write-set record.
2. `bash tests/git_auto_review/script_tests/run.sh` passes with a scenario asserting the mapping rule's path clause and the fixer's path record.
3. `python3 tests/git_auto_review/evals/run.py --force licenses_a_named_test_path` runs three times and grades PASS in all three, and `tests/git_auto_review/RUNBOOK.md`'s session measurement log carries that eval's row with this run's date, worker model, run count, and result.
4. The licensed arm's `report.txt` carries `delta-audit pass` and lists the test path in `files-changed`; the unlicensed arm's report carries `delta-audit unmapped` and no such path in `files-changed`.
