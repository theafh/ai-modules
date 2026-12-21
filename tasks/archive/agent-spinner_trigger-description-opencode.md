---
description: "Refine agent_spinner's description triggers so fan-out-with-agents and implement-audit-in-sub-agents phrasing fires on the default DeepSeek/OpenCode worker without neighbor overlap."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-19T19:45:13Z
updated: 2026-12-21T13:38:40Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Make agent_spinner's trigger description catch fan-out and implement-audit phrasing

## Goal

On the default DeepSeek/OpenCode worker, the `description:` frontmatter of `plugins/ai_dev/skills/agent_spinner/SKILL.md` reliably triggers `agent_spinner` on requests that phrase a parallel fan-out over many files as "have agents do them in parallel" and on requests that phrase an implement-and-audit loop as doing both steps "in sub-agents until one audit stamps the task as audited", while staying distinct from neighboring skills such as the `task_*` family and `wiki_fix`.

## Context

The evidence is the DeepSeek/OpenCode + local llm-gateway trigger-eval run recorded at `tests/trigger_evals/results/agent_spinner/2026-12-19_203538/` in the eval worktree (run date 2026-12-19, vendor `deepseek`, worker model `deepseek/deepseek-v41-flash-high`). Its `results.json` summary is Precise 20/22 (91%), with two queries passing in only 1 of 3 runs:

- "fan this refactor out across the twenty files under src/ and have agents do them in parallel" produced `triggered_skill_per_run` `[null, null, "agent_spinner"]`.
- "implement and audit tasks/api_rate-limit.md in sub-agents until one audit stamps the task as audited" produced `triggered_skill_per_run` `[null, "agent_spinner", null]`.

The current description already names "sizing a fan-out over files, spawning parallel helpers, ... running a serial implement-then-audit loop until the task is stamped audited, in sub-agents", yet the router still misses these phrasings on this worker.

The archived task [agent-spinner_description-recall](agent-spinner_description-recall.md) is the prior-art precedent for editing this description. It was measured on a Claude sonnet worker against an earlier 16-query set and concluded that adding keyword surface alone was not the fix on that baseline. This task targets a different worker and eval set, where the failure is intermittent (1 of 3 runs) on two specific phrasings rather than zero recall.

## Approach

Rewrite the `description:` value in `plugins/ai_dev/skills/agent_spinner/SKILL.md` in place to refine its `Use when` trigger context: add the phrasings "have agents do them in parallel" for a fan-out across files and "implement and audit ... in sub-agents until one audit stamps the task as audited" for the implement-then-audit loop, while keeping the description's summary of the skill distinct from the `task_*` family and `wiki_fix` and within the 1500-character bound the skill's script tests assert. Keep the body, `references/`, the trigger eval queries, and the trigger harness intact.

Measure the rewritten source through a scratch home, not the user's deployed copy. Build `$cfg/.config/opencode/skills/agent_spinner` as a copy of `plugins/ai_dev/skills/agent_spinner` (copying the rest of `~/.config/opencode/skills` if present) and run the trigger eval with `HOME="$cfg"`, so `deployed_skill_root()` resolves `agent_spinner` under `$cfg` instead of `~/.config/opencode/skills/agent_spinner`. Do not run `make deploy`.

After the edit, re-run the overlap check `python3 tests/agent_spinner/trigger_overlap.py`, which names any eval set sharing vocabulary with the new `description:`, and record the measured run as a new row in the `### Recorded measurements` table of `tests/agent_spinner/RUNBOOK.md`, because the trigger-eval output under `tests/trigger_evals/results/` is gitignored and the RUNBOOK table is the durable record.

**Out of scope:**

- Editing the agent_spinner body or `references/`, the trigger eval query set under `tests/trigger_evals/agent_spinner.json`, or the trigger-eval runner; they stay intact as the measurement contract.
- Editing any product or test file outside `plugins/ai_dev/skills/agent_spinner/SKILL.md` and the `tests/agent_spinner/RUNBOOK.md` measurement record.

## Acceptance

- `plugins/ai_dev/skills/agent_spinner/SKILL.md` carries one rewritten `description:` value within the 1500-character bound, whose `Use when` trigger context covers fan-out-with-agents phrasing and implement-and-audit-in-sub-agents phrasing while retaining the distinct routing away from `task_*` and `wiki_fix`; `bash tests/agent_spinner/script_tests/run.sh` passes.
- On the default DeepSeek/OpenCode worker (`HOME="$cfg" python3 tests/trigger_evals/run.py --eval-set tests/trigger_evals/agent_spinner.json --skill agent_spinner --skill-path plugins/ai_dev/skills/agent_spinner`, no `--vendor`, where `$cfg` is the scratch home holding the rewritten `agent_spinner`), a run recorded in a new results directory under `tests/trigger_evals/results/agent_spinner/` shows both that each of the two named queries ("fan this refactor out across the twenty files under src/ and have agents do them in parallel" and "implement and audit tasks/api_rate-limit.md in sub-agents until one audit stamps the task as audited") triggers `agent_spinner` in all three runs — its `triggered_skill_per_run` holds three `"agent_spinner"` entries — and that `summary.precise_passed` is 22/22, so no `should_trigger: false` query regresses onto `agent_spinner`. The run's `run.log` `deployed_root:` line names `$cfg/.config/opencode/skills/agent_spinner` rather than `~/.config/opencode/skills/agent_spinner`. If either named query still misses or `precise_passed` falls below 22, the recorded result names the missed or regressed query and its trigger list for another pass.
- `python3 tests/agent_spinner/trigger_overlap.py` has been re-run on the rewritten description, and `tests/agent_spinner/RUNBOOK.md` `### Recorded measurements` carries a new row recording the measured run (date, build, model, vendor, description, true/negative/naming query counts).
