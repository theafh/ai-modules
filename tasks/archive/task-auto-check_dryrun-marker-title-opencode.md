---
description: "Make auto_gate_task title each confirmed dry-run finding with (dry run dr<k>) on the default DeepSeek/OpenCode worker so dryrun_gap_confirmed passes."
scope: plugins/ai_dev/agents/auto_gate_task.md
created: 2026-12-19T16:53:35Z
updated: 2026-12-20T20:31:06Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Mark confirmed dry-run findings in the gate issue title on OpenCode

## Goal

`auto_gate_task` on the default DeepSeek/OpenCode worker titles every confirmed dry-run finding with `(dry run dr<k>)` in its `## Issues` entry, matching the rule it already carries, while keeping the `dryrun:` evidence line and the eval fixture and grader intact, so `dryrun_gap_confirmed` passes on that worker.

## Context

In the DeepSeek/OpenCode + local llm-gateway eval run of `tests/task_auto_check`, run `run-20261219-130644-1513`, eval `dryrun_gap_confirmed` failed the grader check "every ordinary gate has a dry-run return; special re-gates reuse one". Its relay `r1-gate.txt` carries the evidence line `dryrun: implementable no; dr1 confirmed → issue 1; dr2 confirmed → issue 2; dr3 confirmed as note; dr4 confirmed as note.`, but the verdict's `## Issues` entry title reads `**Append leaves two conflicting pinned directives**: ...` with no `(dry run dr<k>)` marker. Every other grader check in that eval passed.

The policy rule in `plugins/ai_dev/agents/auto_gate_task.md` that opens `Ground each finding of a supplied dry-run return the way task_check grounds any issue` already requires: "report each one as a readiness issue under the checklist item it falls under, marked `(dry run dr<k>)` in its title." The worker recorded the confirmation on the `dryrun:` evidence line but omitted the marker from the issue title, and the `## Issues` template in the same file's `<output_contract>` never shows the marker in an example entry.

The grader check lives in the `dryrun_gap_confirmed)` arm of `tests/task_auto_check/evals/grade.sh`, which reads the gate return between `# auto_gate_task verdict` and `## Evidence` and requires `(?i)\(dry run dr\s*\d+\)`. The eval's `expected_output` in `tests/task_auto_check/evals/evals.json` already states the confirmed finding is "titled with (dry run dr<k>)".

Prior-art gate: no live or archived task covers this marker omission. Archived [implementer dry-run task](task-family_implementer-dry-run.md) introduced the rule and the eval, and archived [gate-requires-dry-run task](task-family_auto-check-gate-requires-dry-run.md) covers a missing dry-run file, not the issue-title marker.

## Approach

1. **Strengthen the marker requirement in the dry-run policy rule.** Rewrite the rule that opens `Ground each finding of a supplied dry-run return the way task_check grounds any issue` in `plugins/ai_dev/agents/auto_gate_task.md` so the `(dry run dr<k>)` marker is stated as part of every confirmed finding's issue title in both the report's and the verdict's `## Issues`, using the dry-run identifier `dr<k>` the finding carries, and is not left only on the `dryrun:` evidence line.
2. **Show the marker in the output-contract example.** Update the verdict's `<output_contract>` `## Issues` template line (the placeholder opening `<No issues found. | the report's numbered list, copied or losslessly condensed, same numbers and order;`) so its example entry visibly carries `(dry run dr<k>)` for a confirmed dry-run finding. Keep the `dryrun:` evidence line contract unchanged, including its `confirmed → issue <n>` form.
3. **Keep the eval, fixture, and grader intact.** Leave `tests/task_auto_check/evals/grade.sh`, `tests/task_auto_check/evals/evals.json`, and the `dryrun_gap_confirmed` fixture unchanged; the grader check is the existing contract and is not weakened.
4. **Verify on the default worker.** Run `python3 tests/task_auto_check/evals/run.py --force dryrun_gap_confirmed` on the default DeepSeek/OpenCode vendor and record the date, worker model, run directory, and graded result in `tests/task_auto_check/results/dryrun-marker-title-opencode.md`. The runner requires `EVAL_DEEPSEEK_BASE_URL` and `EVAL_DEEPSEEK_API_KEY` in the environment (TESTING.md `## Stack and Runner`); when either is unset, record in that results file that the DeepSeek/OpenCode prerequisite is unconfigured and no run was made, surface the missing access to the user, and stop.

**Out of scope:**

- Changing the `dryrun_gap_confirmed` eval prompt, fixture, or grader checks.
- The `dryrun:` evidence line format or the dry-run confirmation semantics in the gate.
- Other `task_auto_check` evals' behavior or wording.

## Acceptance

1. The `auto_gate_task.md` dry-run policy rule and the `<output_contract>` `## Issues` example both show a confirmed dry-run finding's issue title carrying `(dry run dr<k>)` with the finding's `dr<k>` identifier, and no stale passage says only the evidence line records the confirmation.
2. `dryrun_gap_confirmed` passes on a fresh `python3 tests/task_auto_check/evals/run.py --force dryrun_gap_confirmed` run on the default DeepSeek/OpenCode vendor, with `tests/task_auto_check/results/dryrun-marker-title-opencode.md` recording the date, worker model, run directory, and graded result. A run that still misses the `(dry run dr<k>)` marker is recorded as a miss in that file and the agent wording is revised until a fresh run passes; a run that fails the `dryrun:` evidence-line check or any other check in that eval fails regardless. When `EVAL_DEEPSEEK_BASE_URL` or `EVAL_DEEPSEEK_API_KEY` is unset, `tests/task_auto_check/results/dryrun-marker-title-opencode.md` records that the vendor prerequisite is unconfigured and no run was made, and the missing access is surfaced to the user.
3. `tests/task_auto_check/evals/evals.json` `dryrun_gap_confirmed` entry and the `dryrun_gap_confirmed)` arm of `tests/task_auto_check/evals/grade.sh` are unchanged.
