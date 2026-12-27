---
description: "Add a tie-breaker to auto_drift_task: an added named test or target inside an existing category is broadening unless the committed Goal already covered it."
scope: plugins/ai_dev/agents
created: 2026-12-27T10:34:14Z
updated: 2026-12-27T10:34:14Z
status: open
reported-by: "Andreas Hoffmann"
---

# Settle the auto_drift_task broadening boundary for added tests

## Goal

`auto_drift_task` classifies an added named test or target inside an existing enumerated category as `drift` unless the committed `## Goal` or body already covered that item, and quotes the committed passage either way. Two runs over the same baseline therefore return the same classification instead of one `clean` and one `drift`.

## Context

- `plugins/ai_dev/agents/auto_drift_task.md` `<policy>` says `drift` is returned when the working-tree title or Goal "promises a deliverable, a goal, an edit surface, or a user-visible outcome that the committed version does not", and `clean` covers "refinement (clarification, precision, rewording, restructuring, added cross-references, a title widened to name deliverables the body already carries)". It gives no tie-breaker for an added named test inside an existing category.
- In session `ses_d698efebfffeK0eO123pkBhfEi` (2026-12-22, aurora), `auto_drift_task` returned `clean` at 07:31 and `drift` at 09:05 against the same baseline commit `f875713`; the Goal text was edited at 07:55 between the calls, and the 09:05 drift halted the loop. The residual issue is the rule-clarity gap: the tie-breaker is absent.
- Archive [the drift-gate broadening-only task](archive/task-family_drift-gate-broadening-only.md) established the broadening-only rule and last-commit baseline; this task sharpens one boundary it left open.

## Approach

- Add one sentence to `plugins/ai_dev/agents/auto_drift_task.md` `<policy>` (beside the broadening definition): an added named test or target inside an existing enumerated category is broadening unless the committed `## Goal` or body already covered that item, and the report quotes the committed passage either way.
- Pin the rule in `tests/task_auto_check/script_tests/run.sh` with an assertion on the tie-breaker sentence.
- **Out of scope:** changing the last-commit baseline, the four classifications, or the `attested_intent` override.

## Acceptance

- `plugins/ai_dev/agents/auto_drift_task.md` `<policy>` states the added-test tie-breaker and requires quoting the committed passage that does or does not cover it.
- `bash tests/task_auto_check/script_tests/run.sh` passes and asserts the tie-breaker; removing the sentence fails the assertion.
- The broadening-only rule and last-commit baseline remain intact.
