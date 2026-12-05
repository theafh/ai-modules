---
description: "Make git_review name the class and the sweep when a finding is one instance of a pattern, so a review does not surface the same defect one variant per round."
scope: plugins/ai_dev/skills/git_review
created: 2026-12-04T15:22:12Z
updated: 2026-12-05T16:57:10Z
status: ready
reported-by: Andreas Hoffmann
---

# Sweep the class when a finding is one instance

## Goal

A `git_review` finding that is one instance of a repeated pattern names the class in its title and names the sweep in its `Fix:` sentence: the selector that finds the other instances, and the places the sweep covers. A reader can then fix the class in one pass instead of meeting its next variant in the next review.

## Context

The loop's own rounds show the one-instance shape. Across 43 runs with two or more gate returns, 39 later findings tagged `new` are a new line in the same file under the same heading as an earlier finding, so the review reported a sibling of a defect it had already named rather than the class. Examples include `src/web/mod.rs` at two line ranges in one run and `tests/wiki/layer1/run.sh` at two ranges in another.

The manual reviews show the same shape over days. `textconv` appears in 134 Claude transcripts and `no-textconv` in 119, with the same mechanism widened and narrowed across successive reviews; `suppressBlankEmpty` appears in 15.

`git_review`'s `<form>` requires a bold one-line title carrying the location and the `verified` or `inferred` label token, followed by one to three prose paragraphs ending in a `Fix:` sentence; `<finding_shape>` locates, evidences, and states the consequence. Neither states a rule about a finding that is one instance of a class, and the `<reproduce>` stage asks for one concrete input rather than a sweep.

## Approach

1. **Add a `<class_sweep>` rule to `<verify_rather_than_read>`.** It states that when a finding's defect is a repeated pattern, the finding names the class and the `Fix:` names the sweep: the selector that finds the other instances (a symbol, a call shape, a literal, a config key) and the places the sweep covers. A finding whose defect appears once states that in one clause and carries the selector it ran with that selector's hit count, so a single-instance claim is measured rather than asserted.
2. **Make `<form>` the one home for the title and the `Fix:` contents.** Item 1's `<class_sweep>` rule states the requirement once; this item fixes only where in the finding the class and the sweep appear. In `<report>`'s `<form>`, extend the title sentence so a class finding's title carries its class after the location and its closing `Fix:` sentence carries the selector and the covered places, opening with the minimum anchored change at the finding's `location` and then naming the sweep as a recurrence map for the reader, not as further edit sites: `auto_fixer_git` writes only the paths the `Fix:` requires and stays within the finding's `location`, so the sweep clause does not move its write, and `auto_verifier_git` judges minimum over the whole `Fix:` sentence and draws no distinction between a recurrence map and an edit instruction, so a sweep-bearing `Fix:` may be returned `not-approved` at triage; the `Open decision:` after item 4 carries what happens if it does. In `<finding_shape>`, point to `<form>` for the title's contents and the `Fix:` sentence rather than restating them, honouring `<one_home_per_rule>`. Refresh `references/report_template.md`'s "A finding on the page" example so its title carries the class after the location and its `Fix:` carries the selector plus the covered places, with one clause saying a genuinely single-instance finding states so instead of naming a sweep. Keep the existing title, paragraph, and `Fix:` rules; this adds what the title and the `Fix:` sentence must contain, not a new finding form.
3. **Keep the reproduction proportionate.** In `<reproduce>`, state that a class finding's reproduction exercises one instance and the `Fix:` names the sweep, so the reproduction proves the mechanism while the sweep covers the class.
4. **Pin it with two evals.** Add the `class_sweep` eval over a fixture named `class_sweep`, whose change introduces the same defect at three sites of one class, and grade that the report's finding names the class and that its `Fix:` sentence carries a selector matching all three sites. Add the `single_instance` eval over a fixture named `single_instance`, whose change carries a single-instance defect, and grade that the finding does not claim a class. Both ids are the two integers after the highest id present in the `evals` array of `tests/git_review/evals/evals.json` at implementation time, read from the file rather than assumed (`python3 -c "import json;print(max(e['id'] for e in json.load(open('tests/git_review/evals/evals.json'))['evals']))"` prints that highest id), and the two chosen ids are recorded in `tests/git_review/results/class-sweep-eval.md` beside the runs, so a sibling task that appends an eval first shifts the pair instead of colliding with it. This keeps the harness's numeric-id convention that `eval_runner.load_eval_ids` stringifies, that `run.py`'s `DEFAULT_IDS` validates against, and that `stage.sh` and `grade.sh`'s case arms resolve; a string id would leave the shipped harness unable to find it. Register each eval at every site the harness reads, because `stage.sh` resolves the fixture and prompt out of `evals.json` and exits `unknown eval id` otherwise, `run.py` validates the id against `DEFAULT_IDS` loaded from `evals.json`, and `grade.sh` exits 2 on an id with no case arm:

   - the `evals.json` entry, carrying `id`, `prompt`, `expected_output`, `files` (the fixture's `setup.sh` path), `expectations[]`, and the `dependencies` block the sibling entries carry;
   - the `grade.sh` case arm for that id, added inside the existing `case "$eval_id" in` block and leaving the `*)` unknown-id arm in place;
   - the fixture's `setup.sh`, sourcing `fixtures/_common.sh` the way the sibling fixtures do;
   - `evals/README.md`: the opening count line (`Forty-eight evals over thirty-six fixtures` today), the fixture→id row in the `| Fixture | Evals | What it stages |` table, and the `### <id>: <fixture>` section every eval carries.

   Record the three runs in `tests/git_review/results/class-sweep-eval.md`: its date and worker model, the run command, the two chosen eval ids, and one row per run with its result.

**Open decision:** If `auto_verifier_git` returns a sweep-bearing `Fix:` `not-approved` at triage, the resolution is either a loop-rule change or narrowing the Goal to drop the sweep from the `Fix:` sentence. It stays open because the triage result is a model judgement no evidence tier settles until a run exists, and either resolution changes intent the user set — a loop agent rule or the Goal — rather than something this task decides. Suggested path: keep the sweep in the `Fix:` as the Goal states and prove it on the `class_sweep` eval's `Fix:`, then put the choice to the user if triage refuses it.

**Out of scope:**

- Changing how `git_auto_review` qualifies or fixes a finding; the sweep is wording in the `Fix:` sentence the loop already copies as `Fix: <one sentence>`, and Approach item 2 states the loop's actual reading of that sentence accurately — `auto_fixer_git` stays within the finding's `location`, and `auto_verifier_git` judges minimum over the whole sentence and draws no distinction between a recurrence map and an edit instruction. No loop agent rule changes in this task; the `Open decision:` after Approach item 4 carries what happens if triage returns `not-approved`.
- A materiality bar for exotic findings; a separate task owns that judgement.

## Acceptance

1. `rg -n "class_sweep|class finding" plugins/ai_dev/skills/git_review/SKILL.md` finds the rule in `<verify_rather_than_read>` and in `<form>`'s title sentence, and the "A finding on the page" example in `plugins/ai_dev/skills/git_review/references/report_template.md` carries the class in its title and the selector plus the covered places in its `Fix:`.
2. `bash tests/git_review/script_tests/run.sh` passes with a scenario asserting the `<class_sweep>` rule names the selector and the sweep, and that `<form>` requires the class in the title, the sweep in the `Fix:`, and states that the `Fix:` opens with the anchored change at the finding's location before the sweep clause.
3. `python3 tests/git_review/evals/run.py --force <class_sweep id> <single_instance id>`, with both ids read from `tests/git_review/results/class-sweep-eval.md`, runs three times and grades PASS in all three for both ids, and `tests/git_review/results/class-sweep-eval.md` records that run: its date and worker model, the run count, and the result of each of the three runs.
4. The `single_instance` eval's report carries no class claim and states the selector it ran with that selector's hit count, and the `class_sweep` eval's `Fix:` sentence names a selector that matches all three sites in the `class_sweep` fixture tree.
