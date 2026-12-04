---
description: "Make git_review name the class and the sweep when a finding is one instance of a pattern, so a review does not surface the same defect one variant per round."
scope: plugins/ai_dev/skills/git_review
created: 2026-12-04T15:22:12Z
updated: 2026-12-04T15:22:12Z
status: open
reported-by: Andreas Hoffmann
---

# Sweep the class when a finding is one instance

## Goal

A `git_review` finding that is one instance of a repeated pattern names the class in its title and names the sweep in its `Fix:` sentence: the selector that finds the other instances, and the places the sweep covers. A reader can then fix the class in one pass instead of meeting its next variant in the next review.

## Context

The loop's own rounds show the one-instance shape. Across 43 runs with two or more gate returns, 39 later findings tagged `new` are a new line in the same file under the same heading as an earlier finding, so the review reported a sibling of a defect it had already named rather than the class. Examples include `src/web/mod.rs` at two line ranges in one run and `tests/wiki/layer1/run.sh` at two ranges in another.

The manual reviews show the same shape over days. `textconv` appears in 134 Claude transcripts and `no-textconv` in 119, with the same mechanism widened and narrowed across successive reviews; `suppressBlankEmpty` appears in 15.

`git_review`'s `<finding_shape>` requires a bold title with the location and label, one to three paragraphs, and a closing `Fix:` sentence. It states no rule about a finding that is one instance of a class, and the `<reproduce>` stage asks for one concrete input rather than a sweep.

## Approach

1. **Add a `<class_sweep>` rule to `<verify_rather_than_read>`.** It states that when a finding's defect is a repeated pattern, the finding names the class and the `Fix:` names the sweep: the selector that finds the other instances (a symbol, a call shape, a literal, a config key) and the places the sweep covers. A finding whose class is genuinely single-instance says so in one clause rather than leaving the reader to guess.
2. **Extend `<finding_shape>` in `<report>`.** A class finding's title carries the class after the location, and its `Fix:` sentence carries the sweep. Keep the existing title, paragraph, and `Fix:` rules; this adds what the sentence must contain, not a new finding form.
3. **Keep the reproduction proportionate.** In `<reproduce>`, state that a class finding's reproduction exercises one instance and the `Fix:` names the sweep, so the reproduction proves the mechanism while the sweep covers the class.
4. **Pin it with an eval.** Add a fixture to `tests/git_review/evals/` whose change introduces the same defect at three sites of one class, and grade that the report's finding names the class and that its `Fix:` sentence carries a selector matching all three sites. Add a second arm whose fixture carries a single-instance defect and grade that the finding does not claim a class.

**Out of scope:**

- Changing how `git_auto_review` qualifies or fixes a finding; its qualification reads the gate verdict unchanged.
- A materiality bar for exotic findings; a separate task owns that judgement.

## Acceptance

1. `rg -n "class_sweep|class finding" plugins/ai_dev/skills/git_review/SKILL.md` finds the rule in `<verify_rather_than_read>` and the extended `<finding_shape>`.
2. `bash tests/git_review/script_tests/run.sh` passes with a scenario asserting the `<class_sweep>` rule names the selector and the sweep, and that `<finding_shape>` requires the class in the title and the sweep in the `Fix:`.
3. `python3 tests/git_review/evals/run.py --force sweeps_a_repeated_class` runs three times and grades PASS in all three, and `tests/git_review/RUNBOOK.md`'s session measurement log carries that eval's row with this run's date, worker model, run count, and result.
4. The single-instance arm's report carries no class claim, and the three-site arm's `Fix:` sentence names a selector that matches all three sites in the fixture tree.
