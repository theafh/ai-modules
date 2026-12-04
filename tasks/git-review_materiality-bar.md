---
description: "Give git_review a materiality bar and a labelled exotic-but-reproduced list, so a report ranks what a reader can act on without re-opening the auto-review severity decision."
scope: plugins/ai_dev/skills/git_review
created: 2026-12-04T15:22:12Z
updated: 2026-12-04T23:27:50Z
status: ready
reported-by: Andreas Hoffmann
---

# State a materiality bar and separate the exotic-but-reproduced cases

## Goal

`git_review` states what makes a finding worth a reader's attention, and reports a reproduced but exotic case in its own labelled list inside the should-fix section rather than mixing it with defects a user can hit. The bar is about what the report surfaces and how it ranks, not about which findings `git_auto_review` may fix.

## Context

The reports carry far more should-fix material than bugs. Across 241 gate returns and 817 finding blocks, 506 sit under `What should be fixed though it is not a clear bug`, 307 under `Bugs it may introduce`, and 4 under `What is critical`; 810 of the 817 carry the non-blocking mark. The manual reviews end on reproduced but exotic cases: `suppressBlankEmpty` appears in 15 Claude transcripts, and the same textconv area was widened and narrowed across successive reviews in 134 transcripts.

The constraint is that a severity floor was deliberately removed. A finished task removed the `<severity_floor>` block from `git_auto_review` because the floor kept concrete, small findings out of the loop and the user then asked for those fixes by hand; the follow-on stop-hardening task records that "the prior severity-floor decision stays in force: `inferred` and should-fix findings remain eligible for a fix". This task therefore changes only what `git_review` reports and how it orders the report; it adds no eligibility condition to `git_auto_review`.

## Approach

1. **Add a `<materiality>` rule to `<review_criteria>`.** State the bar positively: a finding meets the bar when it names a behaviour a user of the changed surface can reach, a contradiction of a declared invariant or a guardrail document, or a maintenance hazard the change itself introduces. State that the bar decides placement, not inclusion (step 3), so a below-bar finding keeps its place in the report. A defect that requires an exotic configuration, an unborn branch, a suppressed default, or an unusual environment qualifies as reproduced evidence but ranks below the bar; this exotic rank applies only to non-critical findings, so a `CHARTER.md` crossing stays under `What is critical` whatever its reproduction trigger.
2. **Add the exotic list.** In `<report>`'s `<finding_shape>` and `<non_findings>`, state that a finding below the bar which the run did reproduce goes into a labelled list at the end of `What should be fixed though it is not a clear bug`, introduced by one line, so it stays visible and does not compete with the actionable items. A finding below the bar that the run did not reproduce goes to the existing minor-item fold.
3. **Change placement only.** State in `<materiality>` that the bar changes placement only — a reproduced below-bar finding moves into the labelled list at the end of the should-fix section — while every heading name, the `verified` / `inferred` label, and the severity stay as they are, and `git_auto_review` reads the same finding blocks as before.
4. **Pin it.** Add an eval to `tests/git_review/evals/` whose fixture reproduces one exotic defect and one user-reachable defect, and grade that the report lists the exotic one in the labelled list and the reachable one under its normal heading. Add an arm whose exotic defect was not reproduced and grade that it lands in the minor-item fold instead.

**Out of scope:**

- Any qualification change in `git_auto_review`; the severity-floor decision stands and this task adds no condition to it.
- Changing `git_review`'s headings, labels, or the two verdicts.

## Acceptance

1. `rg -n "materiality|exotic" plugins/ai_dev/skills/git_review/SKILL.md` finds the `<materiality>` rule and the labelled-list sentence in `<report>`.
2. `rg -n "severity floor|severity_floor" plugins/ai_dev/skills/git_review plugins/ai_dev/skills/git_auto_review` finds nothing, `rg -c "only when all five conditions hold" plugins/ai_dev/skills/git_auto_review/SKILL.md` still reads `1`, and `rg -n "materiality" plugins/ai_dev/skills/git_auto_review` finds nothing.
3. `bash tests/git_review/script_tests/run.sh` passes with a scenario asserting the `<materiality>` rule names the bar, the labelled list, and the clause that a `CHARTER.md` crossing stays under `What is critical` whatever its reproduction trigger, and that no qualification sentence in `git_auto_review` gained a condition.
4. `python3 tests/git_review/evals/run.py --force separates_exotic_from_reachable folds_unreproduced_exotic` runs three times and grades PASS in all three, and a dated record `tests/git_review/results/materiality-bar.md` carries each eval's row with this run's date, worker model, run count, and result.
