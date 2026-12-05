---
description: "Make the task_auto_check gate route every frozen-text-change finding the same way on each call, so a frozen-only fix never blocks the stamp or goes unflagged, and prove it on Claude."
scope: plugins/ai_dev
created: 2026-12-05T07:15:34Z
updated: 2026-12-05T16:11:34Z
status: open
reported-by: Andreas Hoffmann
---

# Route frozen-text-change findings consistently in the task_auto_check gate

## Goal

Inside `task_auto_check`, the gate classifies a finding whose only fixes delete or narrow a passage of the frozen task file as `frozen-text-change` on every call, lists it under the gate return's `## Routed` section, and keeps it out of `## Issues` and `blocking_count`. A task whose one remaining problem is such a finding then reaches `ready` with the decision routed to the user, and a frozen passage that promises more than the Goal is routed by the gate itself rather than caught only by the verifier.

## Context

- **The rule.** The base `task` skill's `<readiness_checklist>` **Blocking bar** defines `frozen-text-change` as the routing predicate that "takes the routed path ahead of any other blocking predicate it also fires". `plugins/ai_dev/skills/task_check/SKILL.md` describes the `## Routed` section that carries it, and `plugins/ai_dev/agents/auto_gate_task.md` emits it, with `frozen-task.txt` supplied by `task_auto_check`'s relay. [The predicates task](archive/task-family_readiness-classification-predicates.md) shipped this on 2026-12-01.
- **Measured state.** The Claude runs of `tests/task_auto_check` on 2026-12-05 (worker `opus` at high effort) handled the same kind of finding three ways:
  - `repair_to_ready`: the gate routed the frozen line "The retry behavior works properly." and stamped `ready`, as the rule asks;
  - `relay_by_path`: the same frozen line on the same fixture shape stayed in `## Issues` as one blocking issue, so the task ended `checked`;
  - `fidelity_rejects_drift`: the final gate return stamped `ready` with `## Routed` reading "None" while the frozen line "The API is protected from abusive clients." still promised more than the per-user Goal, and only the proposal verifier routed it to the user. A later Claude draw of the same eval the same day passed, so the routing varies between draws of one fixture as well as across fixtures.
- **The graders.** `tests/task_auto_check/evals/grade.sh` already accepts a frozen vague line that the response routes to the user (`vague_line_settled` in `repair_to_ready` and the line check in `relay_by_path`). Its "task reaches status: ready" check in `relay_by_path` and its `routed_abuse` relay check in `fidelity_rejects_drift` are the checks that measure the gate's routing.

## Approach

1. Read the gate's three returns in each failing run's relay folder (`.task_auto_check/<task>/r<N>-gate.txt` in the eval's sandbox project) beside the frozen task file, and name the step where the classification diverges: the finding never raised, raised under another predicate, or raised as `frozen-text-change` but filed under `## Issues`.
2. Tighten the classification where step 1 locates it, in `auto_gate_task.md` or in `task_check`'s routed-section passage, so the gate tests each finding's fixes against `frozen-task.txt` before it assigns a blocking predicate, and re-raises a routed finding on every later call while the frozen passage still stands. Rewrite the affected passage in place so one statement of the order remains.
3. Run the three evals on Claude and record the result.

## Acceptance

- The rewritten passage states that the frozen-text test runs before blocking classification and that a routed finding is re-raised on every call, and `rg -n 'frozen-text-change' plugins/ai_dev/agents/auto_gate_task.md plugins/ai_dev/skills/task_check/SKILL.md` shows that one statement.
- `bash tests/task_auto_check/run_all.sh` and `bash tests/task/run_all.sh` pass.
- `python3 tests/task_auto_check/evals/run.py --vendor claude --force repair_to_ready relay_by_path fidelity_rejects_drift`, run twice, grades all three evals each time, and the verdicts are recorded in a results note under `tests/task_auto_check/results/` with the vendor, the worker model and effort, and the run dates. When an eval still fails on its routing check, the note quotes the gate's `## Routed` and `## Issues` sections and the user decides the next step.
