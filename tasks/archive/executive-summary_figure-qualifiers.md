---
description: "Make executive_summary keep what qualifies a figure (a bound, an estimate, a condition, a target) by extending claim_status and checking the draft against the source."
scope: plugins/knowledge_management/skills/executive_summary
created: 2026-12-26T21:01:48Z
updated: 2026-12-29T08:52:17Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Keep the qualifiers on figures in executive_summary

## Goal

A summary written by `executive_summary` gives every figure at the strength and scope the source gives it. A reader who acts on a cost, a count, or a limit in the summary learns the same thing the source says.

## Context

- `<claim_status>` in `plugins/knowledge_management/skills/executive_summary/SKILL.md` protects hedges, attributions, limits on a *result*, and recommendations. It does not mention figures, so nothing tells the run to keep a bound, an estimate, a condition, or the role of a number.
- `<length>` asks for 10 to 15% of the source, and a short qualifier is the easiest thing to cut.
- The behavioral evals in `tests/executive_summary/evals/` failed the judge's fidelity check in 4 of 8 runs on 2026-12-26 with Claude `opus`. Each failure changed a figure:

| Source | Summary |
| --- | --- |
| The repair bill "exceeded nine million euros" | The repairs "cost €9 million" |
| The channel repair costs "an estimated" 200,000 euros | A firm €200,000 |
| The supplier quotes €18 per pack at ten thousand units | "costs €18 per pack" (in two runs) |
| 140 households applied, against a target of 400 | Uptake reached 140 of 400 households |

- The defect does not depend on the model. `tests/deepseek-validation.md` records a fidelity failure on `policy_brief` with the default DeepSeek worker, where the summary attributed the six million euros spent to three measures the source does not name.
- One failing summary's self-rating claimed that all costs and conditions were kept, so the rating step does not catch the loss today.

## Approach

- Extend `<claim_status>` with a rule for figures: keep the bound ("more than", "up to", "at least"), the word that marks an estimate or a quote, the condition the figure holds under, and what the figure counts. A target stays a target, and an amount is assigned to a purpose only where the source assigns it.
- State what to do under length pressure: drop the whole figure instead of its qualifier.
- Add a check to `<polish>`: compare each figure in the draft with its sentence in the source, restore a missing qualifier, and only then write the self-rating.
- Keep `<length>`, the prose-only rule, and the self-rating format unchanged.

## Acceptance

- `<claim_status>` names every qualifier a figure carries — the bound, the word marking an estimate or a quote, the condition the figure holds under, what the figure counts, and the target a figure is measured against — says an amount is assigned to a purpose only where the source assigns it, and says to drop a whole figure before dropping its qualifier.
- `<polish>` compares every figure in the draft with its sentence in the source, restores a missing qualifier, and only then writes the self-rating.
- `bash tests/executive_summary/run_all.sh` exits 0.
- `python3 tests/executive_summary/evals/run.py --no-cache`, run three times with the default vendor, yields six counted results and improves on the baseline recorded in `tests/deepseek-validation.md` (`### Behavior gaps handed to the user`: default-vendor `policy_brief` fidelity fail). A counted result is one whose worker completed, `grade.sh` passed, and `judge.py` reported `fidelity: pass`. An attempt whose worker completes but `grade.sh` fails, or whose `judge.py` fidelity check misses, is recorded in the measurement file as a failed attempt beside the counted results rather than as one of the six counted results: the implementer corrects the skill text so the grade and fidelity checks pass and re-runs, and that corrective attempt fills the slot, so the measurement ends with three counted runs yielding six counted results. A run that times out or returns nothing is repeated instead of counted, at most two repeats per slot. On a fidelity miss, record the failing summary and its source sentence in the measurement file and revise the skill text before the next run; a skill-text revision resets the three-run count, so all six counted results come from the final `SKILL.md` and no counted result recorded against an earlier skill text stands. Record the six counted results and every failed attempt in `tests/executive_summary/results/qualifier-fix-measurement.md`.
