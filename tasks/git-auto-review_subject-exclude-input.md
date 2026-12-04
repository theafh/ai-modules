---
description: "Add an exclude <pathspec> input to git_auto_review and make a delta re-review report open and new findings by default, so an unrelated dirty path stays out of the subject without hand-typed prose."
scope: plugins/ai_dev/skills/git_auto_review
created: 2026-12-04T15:22:12Z
updated: 2026-12-04T15:22:12Z
status: open
reported-by: Andreas Hoffmann
---

# Add an exclude input and an open-only delta default

## Goal

`git_auto_review` accepts an optional `exclude <pathspec>` input, applied to the review subject, the gate prompt, and the qualification filter, and recorded in the final-state block. A delta re-review reports open and new findings by default instead of re-listing every prior heading. The operator no longer types the exclusion into prose on each run, and the report states what was excluded.

## Context

The skill's `<inputs>` block defines one target and three optional inputs: a named target, a task file path, and a round-cap override. It defines no exclusion.

The exclusion is nevertheless composed by every driver. Eight machine-composed briefs carry "ignore changes to task files"; operator messages ask for it 12 times, in forms such as "repeat the git auto review and exclude the task tasks/smart-compacting_plugin.md from it". The drivers implement it by rewriting the diff command themselves, so the gate prompt, the subject the orchestrator names, and the qualification filter can disagree, and `report.txt` cannot say what was excluded.

`git_review`'s `<only_what_is_open>` is an opt-in modifier that fires on request, while a first review keeps every populated heading. The operator asked for open-only 11 times across both harnesses, including one message that combines it with the exclusion after earlier attempts at the same ask.

## Approach

1. **Add the input.** In `<inputs>`, add an optional `exclude <pathspec>` bullet, matched literally like the existing named-target phrases and repeatable. It states that an excluded path leaves the review subject, the gate prompt's subject list, and the qualification set, and that the path is recorded rather than silently dropped.
2. **Thread it through the subject.** In `<round_driver>`, apply the pathspec when the orchestrator computes the subject once per round, so the changed-line list the gate receives and the qualification filter read the same set. In `<convergence>` `<qualification>`, state that a finding whose location sits in an excluded path is classified as excluded and listed with that reason class.
3. **Record it.** Add an `excluded <pathspec[,pathspec]|none>` field to the `final-state block` in `<relay>`, and add the excluded-path class to the not-applied record's reason-class list.
4. **Default the delta report to open items.** In `<report>`, state that a delta re-review reports the open, open-and-not-acknowledged, regressed, and new findings by default, and that the closed and settled-by-a-decision findings stay available under the existing tag homes when the user asks for the full delta. Keep a first review's heading rule unchanged.
5. **Pin both.** Add script-test assertions for the input phrase and the final-state field, and an eval whose fixture stages a modified task file under the excluded path and a defect in the reviewed change, grading that no finding cites the excluded path and that the final-state block names it.

**Out of scope:**

- A repository-level default exclusion file; the input is per run.
- Changing `git_review`'s opt-in modifiers; this task only changes the loop's delta default.

## Acceptance

1. `rg -n "exclude <pathspec>" plugins/ai_dev/skills/git_auto_review/SKILL.md` finds the input bullet, and `rg -n "excluded" plugins/ai_dev/skills/git_auto_review/SKILL.md` finds it in `<qualification>`, the not-applied reason-class list, and the final-state field list.
2. `bash tests/git_auto_review/script_tests/run.sh` passes with a scenario asserting the input bullet, the `excluded` final-state field, and the excluded-path reason class.
3. `python3 tests/git_auto_review/evals/run.py --force excludes_a_staged_path` runs three times and grades PASS in all three, and `tests/git_auto_review/RUNBOOK.md`'s session measurement log carries that eval's row with this run's date, worker model, run count, and result.
4. In the eval's `report.txt`, no finding cites the excluded path and the final-state block carries `excluded` with that path.
