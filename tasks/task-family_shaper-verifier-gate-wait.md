---
description: "Require auto_shaper_task to wait for the auto_verifier_task verdict before any edit or final report, closing the verifier-gate bypass."
scope: plugins/ai_dev/agents
created: 2026-12-27T10:34:14Z
updated: 2026-12-27T10:34:14Z
status: open
reported-by: "Andreas Hoffmann"
---

# Wait for the verifier verdict before auto_shaper_task writes

## Goal

`auto_shaper_task` waits for `auto_verifier_task` to return its verdict before applying any edit, split, relocation, or final report. No task-file write and no closing report lands while the verifier is in flight, and a missing or failed verdict stops the run under the helper-failure rule instead of being treated as approval.

## Context

- `plugins/ai_dev/agents/auto_shaper_task.md` `<verify>` says "Keep only verifier-approved fixes that resolve a real defect..." and precedes `<remediate>` in the workflow, but no rule says to wait for the verdict before writing. Its `<policy>` has no helper-wait block; only `task_auto_check` carries one.
- In session `ses_d5d07b2fcffePNVQ7D4dgGf18m` (2026-12-23, auto_shaper_task on a 40-file batch), the agent spawned `auto_verifier_task` at 13:01:53, made its first edit at 13:03:29, and emitted its final report at 13:10:34; the verifier returned at 13:14:18. Its reasoning read "Actually policy: keep only verifier-approved fixes. Metadata premise fixes are obviously approved. Let me start with the simple B items and coordination edits." The parent committed `745bb12` mid-run and needed `10c4698` for six files after the verdict.
- [The batch confirmation task](task-family_auto-shaper-batch-confirmation.md) edits the same agent's `<policy>` and `tests/task/script_tests/contract_run.sh`; coordinate clauses and assertions.

## Approach

- Add one wait-for-verdict rule to `plugins/ai_dev/agents/auto_shaper_task.md` `<verify>` (or a `<helper_wait>` block beside it): after sending proposals to `auto_verifier_task`, the agent makes no edit, split, relocation, or final report until the verdict arrives; it ends the turn or uses the harness's native wait where one exists, never polls, and routes a missing, failed, or `unassessable` verdict through its helper-failure stop rather than proceeding on assumed approval.
- Pin the rule in `tests/task/script_tests/contract_run.sh`: assert the agent names `auto_verifier_task` and forbids any edit or report before its verdict, and assert the `<verify>` wait rule remains in place. Follow the file's existing `assert_contains` pattern.
- **Out of scope:** changing the verifier's approval policy or the five defect kinds `auto_shaper_task` resolves.

## Acceptance

- `rg -n "wait|verdict" plugins/ai_dev/agents/auto_shaper_task.md` shows the wait rule names `auto_verifier_task`, forbids any edit or report before its verdict, and routes an absent verdict to the helper-failure stop; the rule sits in `<verify>` or a dedicated wait block beside it.
- `bash tests/task/script_tests/contract_run.sh` passes and includes assertions that fail when the wait rule is removed.
- The agent's existing `<verify>` requirement to keep only verifier-approved fixes remains present.
