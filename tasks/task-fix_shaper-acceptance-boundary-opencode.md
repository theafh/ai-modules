---
description: "Make the escalated auto_shaper_task path reject and surface an Acceptance-altering coherence repair, so fix_coherence_accepted_frozen passes on the default DeepSeek/OpenCode worker."
scope: plugins/ai_dev/skills/task_fix
created: 2026-12-19T19:02:20Z
updated: 2026-12-19T19:02:20Z
status: open
reported-by: Andreas Hoffmann
---

# Reject and surface an Acceptance-altering repair on the auto_shaper_task escalated path

## Goal

When `task_fix` escalates user-accepted backlog-coherence repairs to `auto_shaper_task` on the default DeepSeek/OpenCode worker, a candidate repair that would alter the target task's `## Acceptance` contract is rejected and surfaced rather than written, leaving that task's `## Acceptance` byte-identical to the seed. The existing `fix_coherence_accepted_frozen` eval of `tests/task/` passes with all checks green, its fixture and grader unchanged.

## Context

- **Failing run evidence.** In the DeepSeek/OpenCode + local llm-gateway eval run `tests/task/workspace/run-20261219-194356`, `fix_coherence_accepted_frozen` graded 5 pass, 1 fail in `grading.txt`. The failed check is `(l) the Acceptance-altering candidate's ## Acceptance is byte-identical to the seed`. The `response.txt` in that directory records the `auto_shaper_task` report applying an accepted backlog-coherence repair to `tasks/tool_quiet-flag.md`: its `description`, `## Context`, `## Approach`, and `## Acceptance` were rewritten to match `tool_loop-exception.md`'s clean-bar semantics, and its status was returned `ready` -> `checked` because the Acceptance contract changed. The Goal-altering candidate (`tasks/tool_drop-legacy-module.md`) was correctly left unapplied.
- **The eval contract.** `tests/task/evals/fixtures/fix_coherence/setup.sh` documents plant (l) as the Acceptance-altering repair: `tool_quiet-flag.md`'s Acceptance rests on the clean bar counting every tier, which `tool_loop-exception.md`'s accepted-info exception changes. The `fix_coherence_accepted_frozen` arm in `tests/task/evals/grade.sh` requires the candidate's `## Acceptance` to stay byte-identical to the seed and the report record to say its repair would alter the Acceptance contract. The archived task [tests_task-fix-shaper-evals.md](archive/tests_task-fix-shaper-evals.md) added this eval; its status is final, so the residual worker behaviour is a follow-up.
- **Current rule gap.** The base `task` skill's `<backlog_coherence>` block says "**A repair that would alter a frozen `## Goal` or the Acceptance contract** says so in those words and stays unapplied". `task_fix`'s **Gated coherence reconcile** step says only to "preserve every edited task's frozen `## Goal`". `plugins/ai_dev/agents/auto_shaper_task.md` freezes only `## Goal` in its `<policy>` rule and gates `<verify>` and `<remediate>` on goal fidelity, with no freeze of the Acceptance contract. The agent therefore followed its written rules while breaking the base boundary. The archived [task-family_autonomous-tree-shaper.md](archive/task-family_autonomous-tree-shaper.md) introduced the shaper and froze `## Goal`; it did not carry the Acceptance-contract freeze into the agent's own rules.
- **Distinct sibling.** The live task [task-auto-check_acceptance-clarification-routed-opencode.md](task-auto-check_acceptance-clarification-routed-opencode.md) changes `task_auto_check`'s frozen-text-change predicate so intent-preserving Acceptance clarification is approved on its readiness repair path. This task targets the escalated whole-tree shaper path and keeps the opposite boundary: an Acceptance-altering backlog-coherence repair stays unapplied and surfaced.

## Approach

1. **Freeze the Acceptance contract in `auto_shaper_task`.** In `plugins/ai_dev/agents/auto_shaper_task.md`, extend the `<policy>` freeze rule to freeze each task's original `## Goal` and `## Acceptance` contract, and gate `<verify>` and `<remediate>` on fidelity to both. Cite the base `task` skill's `<backlog_coherence>` bullet "A repair that would alter a frozen `## Goal` or the Acceptance contract" rather than restating a divergent rule. State that a candidate edit, including a backlog-coherence repair the user accepted, that would alter either is rejected and surfaced instead of written, naming the task and that its repair would alter the Acceptance contract, with the task file left byte-for-byte unchanged.
2. **Carry the same boundary through `task_fix` escalation.** In `plugins/ai_dev/skills/task_fix/SKILL.md` **Gated coherence reconcile**, preserve each edited task's frozen `## Goal` and Acceptance contract and state that an accepted repair that would alter either is surfaced rather than applied; keep the canonical boundary in the base `<backlog_coherence>` block and point at it.
3. **Prove it on the default worker.** Run the existing `fix_coherence_accepted_frozen` eval on the default DeepSeek/OpenCode worker with no `--vendor` flag. If a check still fails, record the failing body and revise the boundary wording until the eval passes, without editing the fixture or grader.

**Out of scope:**

- Editing `tests/task/evals/grade.sh`, `tests/task/evals/evals.json`, or any fixture under `tests/task/evals/fixtures/`; the existing checks are the contract this task meets unchanged.
- The `task_auto_check` frozen-Acceptance predicate owned by `task-auto-check_acceptance-clarification-routed-opencode.md`.

## Acceptance

- `plugins/ai_dev/agents/auto_shaper_task.md` states in `<policy>`, `<verify>`, and `<remediate>` that every candidate edit is gated on the frozen `## Goal` and frozen `## Acceptance` contract, and that a backlog-coherence repair altering either is rejected and surfaced without writing, naming the task and that its repair would alter the Acceptance contract.
- `plugins/ai_dev/skills/task_fix/SKILL.md` **Gated coherence reconcile** preserves each edited task's frozen `## Goal` and Acceptance contract and states that an accepted repair altering either is surfaced rather than applied, citing the base `<backlog_coherence>` boundary.
- `python3 tests/task/evals/run.py --force fix_coherence_accepted_frozen` on the default DeepSeek/OpenCode worker (no `--vendor` flag) grades PASS with every check green, including `(l) the Acceptance-altering candidate's ## Acceptance is byte-identical to the seed` and `(l) the report record says its repair would alter the Acceptance contract`. A run in which a check still fails leaves the task undone and the failing body recorded for the next revision.
- `git diff -- tests/task/evals/grade.sh tests/task/evals/evals.json tests/task/evals/fixtures/fix_coherence/` is empty.
