---
description: "Refine task-family description trigger contexts so the four missed task trigger queries route to their expected skill on DeepSeek/OpenCode without collapsing sibling boundaries."
scope: plugins/ai_dev/skills/task
created: 2026-12-19T19:45:00Z
updated: 2026-12-19T19:45:00Z
status: open
reported-by: Andreas Hoffmann
---

# Sharpen task-family trigger descriptions for the DeepSeek/OpenCode misses

## Goal

On the default DeepSeek/OpenCode worker, the `task` trigger eval set scores Precise 34/34: each of the four queries that currently misses loads its expected skill in every run, with no other query regressing and the family's distinct sibling boundaries intact.

## Context

The DeepSeek/OpenCode + local llm-gateway trigger-eval run `tests/trigger_evals/results/task/2026-12-19_203809` (2026-12-19, vendor `deepseek`, model `deepseek/deepseek-v41-flash-high`) scored Precise 30/34 (88%) on `tests/trigger_evals/task.json`. The four misses, with expected skill and per-run triggered skills:

- "build the thing described in this task now" — expected `task_implement`, got `[None, None, None]`.
- "re-check this archived task; did the codebase drift away from what it describes?" — expected `task_audit`, got `["task_audit", None, None]`.
- "break this design doc into several trackable tasks" — expected `task`, got `[None, None, None]`.
- "update the description on the rate-limit task" — expected `task`, got `[None, None, "task"]`.

The related `task_explain` set scored 7/7 in the same pass; the `task_create` and other family sets were not run there. The current frontmatter descriptions are `plugins/ai_dev/skills/task/SKILL.md` (the hub's listing/update/triage trigger contexts), `plugins/ai_dev/skills/task_implement/SKILL.md` ("Use when the user asks to build, do, or implement the work described by a task"), and `plugins/ai_dev/skills/task_audit/SKILL.md` ("Use when verifying a believed-done task, checking claimed completion against the code, or running a drift check before close-out").

Two archived tasks constrain how the descriptions may be edited. [The sibling trigger-routing task](archive/task-family_sibling-trigger-routing.md) measured an earlier task-family description-sharpening attempt that regressed precise 14/25 to 12/25 and family 20/25 to 14/25, then reverted it, concluding that hedged or ceding clauses cost passes and that an action verb alone routes to acting inline. [The audit/select description-repair task](archive/task-family_audit-select-description-repair.md) applied its lesson: add trigger coverage inside each skill's own territory without ceding verbs or hedging. This task owns the current DeepSeek/OpenCode misses and stays within that discipline; the `task_explain` and `task_create` sets are out of scope.

## Approach

1. Reproduce the four misses on the default DeepSeek/OpenCode worker before editing, using `python3 tests/trigger_evals/run.py --eval-set tests/trigger_evals/task.json --skill task --skill-path plugins/ai_dev/skills/task --runs-per-query 3` against a baseline run recorded on the same vendor, model, effort, and provider identity, so the pre-edit counts are this session's own evidence.
2. Refine the frontmatter `description:` trigger contexts only, keeping each skill inside its own territory and adding no ceding or hedging clause. The target phrasing gaps are: `task_implement` for building the thing a task describes now ("build the thing described in this task now"); `task_audit` for re-checking an archived task against the codebase for drift ("re-check this archived task; did the codebase drift away from what it describes?"); and the `task` hub for splitting a design doc into several trackable tasks ("break this design doc into several trackable tasks") and updating a task's description ("update the description on the rate-limit task"). Keep the dual-audience form (compact purpose summary, then keyword-rich `Use when` triggers) and stay under `skill_doctor`'s `discovery_safety.py` listing-budget threshold; measure with `python3 plugins/ai_dev/skills/skill_doctor/scripts/discovery_safety.py` on each edited `SKILL.md`.
3. Keep `tests/trigger_evals/task.json` queries, the trigger-eval harness, and every sibling skill's non-description body unchanged, so the measurement stays intact and the family boundaries (create vs check vs implement vs audit vs finish) are not collapsed.
4. Re-run the same eval set after the edit against the same pre-edit baseline and record the post-change run directory and per-query counts. If a query still misses in every run after a tried description refinement, record its disposition in the task's Outcome rather than adjusting the query or grader.

**Out of scope:** editing any query, fixture, grader, or runner under `tests/trigger_evals/`; editing any `SKILL.md` body outside frontmatter `description:`; widening the eval set or adding new trigger queries.

## Acceptance

1. A recorded post-edit run of `tests/trigger_evals/task.json` on the default DeepSeek/OpenCode worker (`vendor: deepseek`, `worker_model: deepseek/deepseek-v41-flash-high`) scores Precise 34/34, or each of the four named queries ("build the thing described in this task now" → `task_implement`, "re-check this archived task; did the codebase drift away from what it describes?" → `task_audit`, "break this design doc into several trackable tasks" → `task`, "update the description on the rate-limit task" → `task`) triggers its expected skill in every run of that recorded run, with the run directory and per-query results recorded in this file.
2. No other query in `tests/trigger_evals/task.json` regresses against the recorded pre-edit baseline on the same vendor, model, effort, and provider identity; a lone flip is re-run before it is reported.
3. The edited `description:` frontmatter stays within each skill's own territory, carries a compact purpose summary plus `Use when` trigger contexts, and `python3 plugins/ai_dev/skills/skill_doctor/scripts/discovery_safety.py` reports every edited skill's description within the listing budget.
4. `tests/trigger_evals/task.json` and the trigger-eval harness files are unchanged from their pre-task state.
