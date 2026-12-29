---
description: "Make task_fix report a proposed auto_shaper_task batch and wait for approval before dispatching any 10+ file fix group, and make a missing batch report a stop in auto_shaper_task."
scope: plugins/ai_dev
created: 2026-12-25T11:02:32Z
updated: 2026-12-29T06:03:22Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Gate auto_shaper_task on the 10+ file batch confirmation

## Goal

Before `task_fix` escalates a fix group that touches 10 or more task files to `auto_shaper_task`, the orchestrator reports the proposed batch to the user and waits for explicit approval; `auto_shaper_task` stops before writing when a 10+ file group arrives without that reported batch and approval. An escalated run therefore never rewrites 10 or more task files without the user's approval, and the confirmation rule is enforced before the writer is dispatched as well as inside it.

## Context

- `plugins/ai_dev/agents/auto_shaper_task.md` `<policy>` carries "Ask for confirmation before any fix group touches 10 or more files. Report the proposed batch and wait for the user's approval before writing that group." The rule sits only in the spawned writer.
- `plugins/ai_dev/skills/task_fix/SKILL.md`'s **Remediate.** step says "In the escalated path, hand the full assessed defect set to `auto_shaper_task` and perform no inline writes for that run; the agent owns serial remediation and returns its verification report." Its escalation paragraph requires only the escalation-scope opt-in or confirmation and names no batch report, file-count check, or approval wait before dispatch. On 2026-12-19 an escalated `task_fix` run produced an `auto_shaper_task` batch that edited eleven task files in one turn without reporting the batch or obtaining approval.
- Prior art `tasks/archive/task-family_stamp-consequence-on-any-rewrite.md` covers status consequences on rewrites, and `tasks/archive/tests_task-fix-shaper-evals.md` records the confirmation threshold while its escalation fixture keeps each fix group below it. No live task covers the batch-confirmation gate.

## Approach

- In `plugins/ai_dev/skills/task_fix/SKILL.md`, require the orchestrator to apply the batch gate at every `auto_shaper_task` dispatch — the **Remediate.** escalated path and the **Gated coherence reconcile.** handoff — by determining the proposed batch's affected file set before dispatching; when the batch touches 10 or more files, it reports the proposed batch to the user and waits for explicit approval before dispatching, and a batch below the threshold continues under the existing escalation opt-in. Cite `auto_shaper_task`'s `<policy>` rule as the threshold definition rather than restating a second count rule.
- In `plugins/ai_dev/agents/auto_shaper_task.md` `<policy>`, extend the existing rule so a 10+ file fix group with no reported batch or approval is a stop before any write, and report that stopped batch in `## Rejected or surfaced`.
- Add deterministic content assertions to `tests/task/script_tests/contract_run.sh` for the new `task_fix` dispatch gate and the `auto_shaper_task` stop, and run the task-family deterministic gate.

## Acceptance

- `plugins/ai_dev/skills/task_fix/SKILL.md` requires a batch report and user approval before dispatching `auto_shaper_task` for any proposed fix group touching 10 or more files, at both the **Remediate.** escalated path and the **Gated coherence reconcile.** handoff: `rg -n "10 or more files" plugins/ai_dev/skills/task_fix/SKILL.md` matches in the escalated path, the reconcile passage names the same gate, and each surrounding passage names both the proposed batch and waiting for approval.
- `plugins/ai_dev/agents/auto_shaper_task.md` states that a 10+ file group without the reported batch and approval is a stop before writing, and names the stopped batch in its report contract: `rg -n "without.*batch|missing.*batch|stop before" plugins/ai_dev/agents/auto_shaper_task.md` matches in `<policy>` or `<output_contract>`.
- `tests/task/script_tests/contract_run.sh` asserts both passages and fails if either is reverted; `bash tests/task/run_all.sh` exits 0.
- The threshold is stated in one canonical place: `rg -n "10 or more files" plugins/ai_dev/skills/task_fix/SKILL.md plugins/ai_dev/agents/auto_shaper_task.md` finds the definition in `auto_shaper_task.md` and a citation or reference to that rule in `task_fix/SKILL.md`, not two independent restatements.
