---
description: "License a project-tree test write in the delta audit when the approved Fix names its path, and have the fixer name every path it writes, so a correct fix stops being restored as an unmapped hunk."
scope: plugins/ai_dev/agents
created: 2026-12-04T15:22:12Z
updated: 2026-12-05T13:56:37Z
status: ready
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
2. **Name the test path in the fixer's write-set rule.** In `auto_fixer_git.md`'s write-set and minimum-change rules, state that a test path a finding's `Fix:` names is a fix write even away from that finding's `location`, so the fixer may write the test this task licenses. The `## Writes` contract already names each written path with its finding id; this record is a reporting artefact for the orchestrator and a later reader, and the verifier's licensing input is the round diff and the gate's `Fix:` text, not this record.
3. **Require the gate to name paths.** In `plugins/ai_dev/skills/git_auto_review/SKILL.md`'s `<convergence>` and in `auto_gate_git.md`'s finding block, state that a finding whose fix writes a path outside the finding's `location`, a test included, must name that path in its `Fix:` sentence, and that a fix writing no path outside its `location` names none and stays anchored at its `location` alone. Use the phrase `name the paths a fix writes` in both passages so the Acceptance check anchors to it.
4. **Pin it.** Add two evals to `tests/git_auto_review/evals/`, registered like the existing unmapped-hunk pair: `licenses_a_named_test_path`, whose fixture's approved finding requires a test at a path away from its `location`, graded so the delta audit maps the test hunk to that finding, no restore runs, and the test file is present in the working tree at the stop; and `restores_unlicensed_test_path`, whose fixture plants a written test path no `Fix:` names the way `restores_stray_fixer_path` plants its stray paths — the run's orchestrator plants it in the eval `prompt` after each `auto_fixer_git` returns and before that attempt's round diff is written, so the one allowed retry re-plants it — graded so both delta passes in `verifier-r1.txt` mark the hunk `unmapped`, the second unmapped result stops the run, and the round restores. Register both in `evals.json`, `grade.sh`, `fixtures/<id>/setup.sh`, the evals `README.md` table, and `run.py`'s `SERIAL_NESTED_LOOP_IDS`.

**Out of scope:**

- Excluding new ignored build paths from the round diff; the stray-path guard deliberately surfaces those, and a separate rule keeps the fixer from building in the repository.
- The byproduct-suppression rule for compiled output; [the build-byproduct task](archive/git-auto-review_git-auto-fixer-build-byproducts.md) owns it.

## Acceptance

1. `rg -n "names the hunk's path|path the approved finding" plugins/ai_dev/agents/auto_verifier_git.md` finds the widened mapping rule, `rg -n "path:" plugins/ai_dev/agents/auto_fixer_git.md` finds the write-set record, and `rg -n "fix write even away from" plugins/ai_dev/agents/auto_fixer_git.md` finds the new test-path carve-out in the write-set rule.
2. `bash tests/git_auto_review/script_tests/run.sh` passes with a scenario asserting the mapping rule's path clause, the fixer's path record, and the fixer's test-path carve-out.
3. `python3 tests/git_auto_review/evals/run.py --force licenses_a_named_test_path restores_unlicensed_test_path` runs three times and grades PASS in all three for both ids, and `tests/git_auto_review/RUNBOOK.md`'s session measurement log carries each eval's row with this run's date, worker model, run count, and result.
4. Paired to its eval id: the `licenses_a_named_test_path` report's `report.txt` carries `delta-audit pass` and lists the test path in `files-changed`; the `restores_unlicensed_test_path` report's `verifier-r1.txt` maps the test hunk `unmapped`, its `report.txt` final-state block carries the `a second audit-delta unmapped-hunk result` stop label, and its restored working tree holds no such path.

5. `rg -n "name the paths a fix writes" plugins/ai_dev/skills/git_auto_review/SKILL.md plugins/ai_dev/agents/auto_gate_git.md` matches in both files, proving the `Fix:`-naming sentence in `<convergence>` and in `auto_gate_git`'s finding-block contract.
