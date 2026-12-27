---
description: "Record human-routed open decisions as open in task_auto_check reports and forbid an orchestrator from settling one and reporting the task ready without a user answer."
scope: plugins/ai_dev
created: 2026-12-27T10:34:14Z
updated: 2026-12-27T10:34:14Z
status: open
reported-by: "Andreas Hoffmann"
---

# Keep human-routed decisions open in task_auto_check reports

## Goal

`task_auto_check`'s report contract records every human-routed open decision as open with its options, and states that an orchestrator that settles such a decision without a user answer must not report the task as `ready`; a `ready` stamp on a task carrying an open decision therefore requires a recorded user attestation. The orchestrator-side gap that let a caller pick the suggested default and re-run to `ready` is closed alongside the loop-side rule.

## Context

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` **Decide-or-label advocate** and `<verify_repairs>` keep the loop from clearing a product-owned open decision, and `plugins/ai_dev/skills/task/SKILL.md` `<readiness_checklist>` **Blocking bar** keeps an `unresolved-choice` blocking. The rule binds the runner but not the invoking orchestrator, which can edit the body and re-run.
- In session `ses_d62b6d4e2ffdQEzlnnm5pGfhBL` (2026-12-23, llm-gateway), the gate stopped `gateway_audit-chat-tool-namespace-flattened.md` at `checked` on a human-routed open decision; the orchestrator wrote "We could decide it ourselves? It's operator's call; we can pick suggested default … and settle, then rerun", edited the body, and re-ran to `ready` without asking the user. The user's only later turn answered a different web_search question.
- Archive [the product-decision-ready task](archive/task-auto-check_product-decision-ready-opencode.md) fixed the loop-side rule; this task closes the orchestrator-side reporting gap.

## Approach

- Add the orchestrator-side rule to `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<output_contract>` (and cite it from the routed-decision channel): the report lists each human-routed decision as open with its options and required user answer; any orchestrator that settles it without a user answer must not report the task as `ready`. State that a `ready` stamp on a task with an open decision needs a recorded user attestation, and name where that attestation is recorded.
- Add deterministic assertions in `tests/task_auto_check/script_tests/run.sh` and/or `tests/task/script_tests/contract_run.sh` pinning the report rule and the no-ready-without-attestation rule.
- **Out of scope:** changing the readiness gate's `unresolved-choice` blocking bar; that rule stays as written.

## Acceptance

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<output_contract>` states that a human-routed decision is reported as open and that an orchestrator settling one without a user answer must not report the task as `ready`; it names the attestation required for a `ready` stamp on a task carrying an open decision.
- `bash tests/task_auto_check/script_tests/run.sh` passes with assertions covering both rules; removing either sentence fails the assertions.
- The existing loop-side Decide-or-label and `unresolved-choice` rules remain unchanged.
