---
description: "Add a tie-breaker to auto_drift_task: an added named test or target inside an existing category is broadening unless the committed Goal already covered it."
scope: plugins/ai_dev/agents
created: 2026-12-27T10:34:14Z
updated: 2026-12-29T05:25:06Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Settle the auto_drift_task broadening boundary for added tests

## Goal

`auto_drift_task` classifies an added named test or target inside an existing enumerated category as `drift` unless the committed `## Goal` or body already covered that item, and quotes the committed passage either way. Two runs over the same baseline therefore return the same classification instead of one `clean` and one `drift`.

## Context

- `plugins/ai_dev/agents/auto_drift_task.md` `<policy>` says `drift` is returned when the working-tree title or Goal "promises a deliverable, a goal, an edit surface, or a user-visible outcome that the committed version does not", and `clean` covers "refinement (clarification, precision, rewording, restructuring, added cross-references, a title widened to name deliverables the body already carries)". It gives no tie-breaker for an added named test inside an existing category.
- In session `ses_d698efebfffeK0eO123pkBhfEi` (2026-12-22, aurora), `auto_drift_task` returned `clean` at 07:31 and `drift` at 09:05 against the same baseline commit `f875713`; the Goal text was edited at 07:55 between the calls, and the 09:05 drift halted the loop. The residual issue is the rule-clarity gap: the tie-breaker is absent.
- Archive [the drift-gate broadening-only task](task-family_drift-gate-broadening-only.md) established the broadening-only rule and last-commit baseline; this task sharpens one boundary it left open.

## Approach

- In `plugins/ai_dev/agents/auto_drift_task.md` `<policy>`, add the added-test tie-breaker to the broadening definition: an added named test or target inside an existing enumerated category is broadening unless the committed `## Goal` or body already covered that item. Ground its selectors and field scope in that sentence: the added item is read from the working-tree `# Title` and `## Goal`; an **existing enumerated category** is a category the committed `## Goal` or body already lists; and a **named test or target** is a concrete test or target identifier named in the working-tree `# Title` or `## Goal`.
- Put the either-way quote requirement in the existing `<policy>` Evidence bar rule by rewriting it in place so that, in the added-item scenario, every verdict, `drift` or `clean`, quotes the committed passage that does or does not cover the added item, and the `drift` branch keeps its current-passage quote beside that committed passage; clean verdicts with no added item (the byte-identical shortcut and `low_confidence_clean` when no committed version exists) keep the existing clean evidence rule, and rewrite the `<output_contract>` `## Classification evidence` clean branch in place so it requires that committed-passage quote for a clean verdict that resolves an added item instead of "say why no added promise exists"; do not duplicate the quoting clause beside the broadening definition.
- Rewrite the clean refinement clause in place so its "a title widened to name deliverables the body already carries" reads "a title widened to name deliverables the committed body already carries", so the committed-coverage test governs and no case gets both a refinement `clean` and a tie-breaker `drift`.
- Pin the rule in `tests/task_auto_check/script_tests/run.sh` with assertions on the tie-breaker phrase and on the `## Classification evidence` `clean` branch's committed-passage quote; removing either clause fails its assertion.
- Add the matching drift-gate fixture under `tests/task_auto_check/evals/fixtures/` with its `evals.json` entry and expectations (added named test in an enumerated category → `drift` with the committed passage quoted); leave the existing `drift_gate_refinement_clean` eval as a clean-verdict regression whose working-tree edit names no concrete identifier and so keeps the existing clean evidence rule with no committed-passage quote required. Register the new eval id in `tests/task_auto_check/evals/stage.sh` (its Valid eval ids comment and a `case` arm that runs the fixture's `setup.sh`) and in `tests/task_auto_check/evals/grade.sh` (a `case` arm with a check asserting the `## Classification evidence` committed-passage quote): both scripts dispatch eval ids through a closed `case` whose default arm exits 2, `grade.sh` reads no `evals.json` expectations, and `s16` stages and grades every `evals.json` id. If the new `evals.json` entry declares a `timeout`, add its matching `RUNBOOK.md` per-eval timeout row, since `s18` pins that table to `evals.json`.
- Coordinate with [the dryrun secret handling task](task-family_dryrun-secret-handling.md), which adds a secret-handling rule to every read-side agent's `<policy>` including `auto_drift_task.md`, and [the verifier combined-set task](../task-family_verifier-combined-set-check.md), which edits `auto_verifier_task.md`'s `<policy>`; keep each other's policy clauses. Coordinate also with [the grader substance task](../task-family_grader-substance-not-wording.md), which edits `tests/task_auto_check/evals/grade.sh`; keep each other's grader arms and script-test cases.
- **Out of scope:** changing the last-commit baseline, the four classifications, or the `attested_intent` override.

## Acceptance

- `plugins/ai_dev/agents/auto_drift_task.md` `<policy>` states the added-test tie-breaker and requires quoting the committed passage that does or does not cover it.
- `bash tests/task_auto_check/script_tests/run.sh` passes and asserts the tie-breaker; removing the sentence fails the assertion.
- `plugins/ai_dev/agents/auto_drift_task.md` `<output_contract>` `## Classification evidence` requires the committed-passage quote for a clean verdict that resolves an added item as well as for `drift`, while clean verdicts with no added item keep the existing clean evidence rule; `bash tests/task_auto_check/script_tests/run.sh` asserts that clean-branch requirement; removing it fails the assertion.
- `tests/task_auto_check/evals/evals.json`, `tests/task_auto_check/evals/stage.sh`, and `tests/task_auto_check/evals/grade.sh` carry a drift-gate fixture whose working-tree edit adds a named test inside a category the committed task already enumerates: the new id stages and grades through `stage.sh`/`grade.sh`, `auto_drift_task` reports `drift` and its `## Classification evidence` quotes the committed passage that lacks the item, with a `grade.sh` check asserting that committed-passage quote; `drift_gate_refinement_clean` stays a clean-verdict regression whose working-tree edit names no concrete identifier and so keeps the existing clean evidence rule.
- The broadening-only rule and last-commit baseline remain intact.
