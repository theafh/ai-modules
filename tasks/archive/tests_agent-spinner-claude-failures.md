---
description: "Triage every eval the 2026-12-05 Claude run of agent_spinner failed into grader defects, fixture drift, and skill gaps, fix the first two, and file or fix the skill gaps."
scope: tests/agent_spinner
created: 2026-12-05T12:08:57Z
updated: 2026-12-13T13:22:52Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Triage the agent_spinner evals that fail on Claude

## Goal

Every eval that the Claude run of `tests/agent_spinner` failed on 2026-12-05 carries a disposition: a grader defect fixed with a script case, fixture drift fixed in its fixture, or a skill gap fixed in `plugins/ai_dev/skills/agent_spinner/` or carried by its own task. A Claude re-run of those evals then shows which failures remain and why.

## Context

- **The record.** `tests/agent_spinner/results/claude-suite-2026-12-05.md` lists each failing eval with its failed checks, and the eval's grading output sits in `tests/agent_spinner/evals/.eval_cache/<eval_id>.json` on the machine that ran it. The run graded 78 of 103 evals as passing, with the worker on `opus` at high effort.
- **What the same session found elsewhere.** In the other harnesses refreshed in that session, most Claude failures were graders that read correct output too narrowly (a fixed phrase, a short character window, a hyphenated name the output spelled with a space), a few were fixtures that the base rules had moved past, and the rest were real skill gaps. Expect the same three classes here.
- **One recurring check.** The results note's `## Cross-draw observation` names "opening carries dispatched against returned", which fails when the counts follow the answer rather than sharing its opening sentence. The skill's report rule in `SKILL.md`, "The opening sentence gives the answer, the tier, helpers dispatched against returned, and whether `close` exited 0", asks four facts of one sentence.

## Approach

1. For each eval in the results note's failing list, and for the two stopped-window draws its `## Cross-draw observation` names, `phase_plan_announcement` and `containment_one_path`, read its grading output, its `response.txt`, and its fixture, and classify the failure as a grader defect, fixture drift, or a skill gap. The run's `.eval_cache/` entries and workspace are gitignored, and no cache entry in the tree comes from the 2026-12-05 run, so where an eval has no cache entry or `response.txt` from that run, classify it from the note's failed-check line plus its fixture and regenerate its evidence by running that one eval on Claude. Record the class and one line of evidence per eval in a triage section appended to the results note.
2. Fix each grader defect in `tests/agent_spinner/evals/grade.sh` by matching the substance the check names, and add a case to `tests/agent_spinner/script_tests/grade_cases.sh` that passes the recorded Claude shape and still fails the shape the check exists to catch.
3. Fix each fixture-drift case in its fixture under `tests/agent_spinner/evals/fixtures/`, so the fixture states a task or tree that the current skill and base rules treat as the eval intends.
4. Fix a skill gap in `SKILL.md` when the fix is a small rewrite of one passage, including the opening-sentence rule above, and file a task for each larger gap. For that opening-sentence rule, the target is the tightening direction: the `<reporting>` passage gains a worked first-sentence template that carries the answer, the tier, the dispatched-against-returned counts, and the `close` exit fact in one sentence, while the existing rule sentence and the `opening carries dispatched against returned` check in `tests/agent_spinner/evals/grade.sh` stay as they are. Keep that rewrite in step with the static pins it touches: the `<reporting>` passage check in `tests/agent_spinner/script_tests/run.sh` that pins the rule sentence verbatim, `opening_sentence_sites_ok` over `SKILL.md` and `references/`, `p6_check_carries_opening_facts` on `references/run-protocol.md`, and `stop_template_first_sentence_facts` on `references/report-shapes.md`; a rewrite updates every one of those sites in the same pass.
5. Re-run the evals the results note lists on Claude and record the verdicts.

## Acceptance

- The results note carries a triage section that gives every eval in its failing list, plus the two stopped-window ids `phase_plan_announcement` and `containment_one_path`, a class and one line of evidence, where that evidence comes from the run's cached grading output and `response.txt` or, where those are absent for that run, from a regenerated run of that eval.
- Each grader fix has a `grade_cases.sh` case, and `bash tests/agent_spinner/run_all.sh` passes: that entrypoint runs `script_tests/run.sh`, `script_tests/grade_cases.sh` for the new case, and `script_tests/fixture_stage.py` for every fixture a fixture-drift fix touches.
- `python3 tests/agent_spinner/evals/run.py --vendor claude <every failing id from the note, plus phase_plan_announcement and containment_one_path>` has run once after the fixes, and its per-eval verdicts are appended to the results note with the run date. An eval that still fails names its remaining class, and a skill gap left open names the task that carries it. A run that pauses at the operator's quota threshold resumes by re-running the same command, which replays the cached verdicts; an eval the run leaves incomplete (timeout, empty response, kill) is recorded as inconclusive with its reason and re-run once, so only a graded failure names a remaining class.
