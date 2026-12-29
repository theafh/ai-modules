---
description: "Require auto_shaper_task to wait for the auto_verifier_task verdict before any edit or final report, closing the verifier-gate bypass."
scope: plugins/ai_dev/agents
created: 2026-12-27T10:34:14Z
updated: 2026-12-29T08:02:01Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Wait for the verifier verdict before auto_shaper_task writes

## Goal

`auto_shaper_task` waits for `auto_verifier_task` to return its verdict before applying any edit, split, relocation, or final report. No task-file write and no closing report lands while the verifier is in flight, and a missing or failed verdict stops the run under the helper-failure rule instead of being treated as approval.

## Context

- `plugins/ai_dev/agents/auto_shaper_task.md` `<verify>` says "Keep only verifier-approved fixes that resolve a real defect..." and precedes `<remediate>` in the workflow, but no rule says to wait for the verdict before writing. Its `<policy>` has no helper-wait block; `task_auto_check` and `git_auto_review` each carry a `<helper_wait>` block.
- In session `ses_d5d07b2fcffePNVQ7D4dgGf18m` (2026-12-23, auto_shaper_task on a 40-file batch), the agent spawned `auto_verifier_task` at 13:01:53, made its first edit at 13:03:29, and emitted its final report at 13:10:34; the verifier returned at 13:14:18. Its reasoning read "Actually policy: keep only verifier-approved fixes. Metadata premise fixes are obviously approved. Let me start with the simple B items and coordination edits." The parent committed `745bb12` mid-run and needed `10c4698` for six files after the verdict.
- [The batch confirmation task](task-family_auto-shaper-batch-confirmation.md) edits the same agent's `<policy>` and `tests/task/script_tests/contract_run.sh`; coordinate clauses and assertions. Coordinate also with [the shaper disposition lines task](task-family_shaper-disposition-lines.md), which edits the same `<output_contract>`; keep its per-finding disposition lines and the normal-path closing line intact.

## Approach

- Add one wait-for-verdict rule to `plugins/ai_dev/agents/auto_shaper_task.md` as a top-level `<helper_wait>` block placed after `</workflow>` and before `<output_contract>`, matching the two existing `<helper_wait>` blocks in `task_auto_check` and `git_auto_review`: after sending proposals to `auto_verifier_task`, the agent makes no edit, split, relocation, or final report until the verdict arrives. The rule waits through the canonical `<helper_wait>` protocol (`task_auto_check/SKILL.md` and `git_auto_review/SKILL.md`) rather than restating a shortened form: use the host's native wait tool first when it exposes one, otherwise follow the host's recorded delivery shape, and where the host's delivery is unrecorded name the verification gap and use foreground or batch delivery rather than assuming a result-bearing notice; end the turn only on a result-bearing completion notice, and never busy-poll. On a missing, failed, or `unassessable` verdict it stops the run as a helper-failure stop: applies no edit, split, relocation, or report of success, and ends with an error report naming the failed helper, the observed failure, and the options the loop sees, rather than proceeding on assumed approval. The same edit amends `<output_contract>` to carry the stop-path ending the `<helper_wait>` block states: on a helper-failure stop the final message ends with the error report in place of the `tree shaping complete — N fixes applied, K issues surfaced` closing line.
- Pin the rule in `tests/task/script_tests/contract_run.sh`: assert the agent names `auto_verifier_task` and forbids any edit, split, relocation, or report before its verdict, assert the wait rule states the wait mechanism (native wait tool first, recorded host delivery shape, or foreground/batch delivery on an unrecorded host, ending the turn only on a result-bearing completion notice, and never busy-polling) and the helper-failure stop clause (apply no edit, split, relocation, or report of success, and end naming the failed helper, the observed failure, and the options), and assert the `<helper_wait>` block sits after `</workflow>` and before `<output_contract>`, assert `<output_contract>` states that a helper-failure stop ends with the error report in place of the `tree shaping complete — N fixes applied, K issues surfaced` closing line, and assert the existing `<verify>` requirement remains in place. Follow the file's existing `assert_contains` pattern.
- **Out of scope:** changing the verifier's approval policy or the five defect kinds `auto_shaper_task` resolves.

## Acceptance

- `rg -n "wait|verdict" plugins/ai_dev/agents/auto_shaper_task.md` shows the wait rule names `auto_verifier_task`, forbids any edit, split, relocation, or report before its verdict, states the helper-failure stop (apply no edit, split, relocation, or report of success, and end naming the failed helper, the observed failure, and the options), and states the wait mechanism (native wait tool first, recorded host delivery shape, or foreground/batch delivery on an unrecorded host, ending the turn only on a result-bearing completion notice, and never busy-polling); the rule sits in a top-level `<helper_wait>` block placed after `</workflow>` and before `<output_contract>`.
- `bash tests/task/script_tests/contract_run.sh` passes and includes assertions that fail when the wait rule, its wait-mechanism clause, its helper-failure stop clause, or the `<output_contract>` amendment that ends a helper-failure stop with the error report in place of the `tree shaping complete — N fixes applied, K issues surfaced` closing line is removed.
- The agent's existing `<verify>` requirement to keep only verifier-approved fixes remains present.
