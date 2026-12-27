---
description: "Require every task to ship a concrete deliverable: settle forks before writing, add a blocking no-deliverable predicate, block Open decision labels, and run the task linter in make lint."
scope: plugins/ai_dev
created: 2026-12-27T11:05:38Z
updated: 2026-12-27T11:05:38Z
status: open
reported-by: "Andreas Hoffmann"
---

# Require every task to ship a concrete deliverable

## Goal

The task family rejects a task that ships no concrete deliverable. An unresolved fork is settled with the user before a task file is written, so a task's `## Goal` names a concrete artifact state or behaviour change and its `## Acceptance` carries at least one implementer-runnable, flippable tree-artifact check that proves it. A results or notes file alone is not a deliverable. The base `task` skill's `<readiness_checklist>` **Blocking bar** carries a `no-deliverable` blocking predicate, the task linter blocks a live task carrying a labeled `**Open decision:**`, and `make lint` runs the task linter so the block gates commits.

## Context

- `plugins/ai_dev/skills/task/SKILL.md` `<body>` **Decide or label** writes a qualifying open decision into the task body as a labeled `Open decision:` (one is the ceiling) and surfaces it, and `plugins/ai_dev/skills/task_create/SKILL.md` **Self-check the draft** and **Offer open-decision reconciliation** carry that label forward. The archived [open-decision burden-of-proof task](archive/task-family_open-decision-burden-of-proof.md) established that design. The family's other skills and agents name the same labeled-decision path, and `tests/task_create/evals/evals.json`, `tests/task_create/evals/grade.sh`, `tests/task_create/script_tests/run.sh`, and `tests/task/script_tests/contract_run.sh` pin the labeled outcome.
- `plugins/ai_dev/skills/task/SKILL.md` `<body>` **Deliverable items flip.** lists "a results or notes file prepared for commit" among the proof surfaces, and the `<readiness_checklist>` **Blocking bar** has no predicate that rejects a task whose Goal names no shipped artifact or behaviour change. A task whose Goal is "Decide whether to ship or retire X" or whose only deliverable is a notes file therefore passes the structural lens.
- The live [routed-decision reporting task](task-family_routed-decision-not-self-settled.md) consumes the open-decision concept in `task_auto_check`; keep the human-routed stuck channel and `unresolved-choice` blocking for decisions found on an existing task, and align that task's wording where removing the labeled body path changes what "a task carrying an open decision" means.
- The standing repo rule **Documentation and wiki updates are inline work** keeps doc updates out of the backlog; [the doc-only gate](task-family_doc-only-task-gate.md) owns that separate check. This task owns the deliverable check.
- `plugins/ai_dev/skills/task/scripts/lint.py` has no check for a labeled `**Open decision:**`, and the `Makefile` `lint` target runs only `lint-md`, `lint-json`, `lint-sh`, and `lint-frontmatter`, not the task linter. `plugins/ai_dev/agents/auto_gate_task.md` enumerates the predicate set in its verdict contract, and `tests/task_auto_check/script_tests/run.sh` asserts the sentence "neither is a sixth predicate" that changes when a predicate is added.

## Approach

1. **Settle forks before writing.** Rewrite the base `task` skill's **Decide or label** rule so a fork the evidence base cannot settle is surfaced to the user before a task file exists; once the user chooses, the task is written with the chosen path and records the resolution in its body. Remove the labeled `Open decision:` body path from the base rule and from every family surface that writes, carries, or accepts one: `task_create` **Self-check the draft** and **Offer open-decision reconciliation**, `task_check`, `task_auto_check` (including the Decide-or-label advocate and `<verify_repairs>`), `task_implement`'s boundary-crossing hold, and the `auto_*_task` agents and `task_fix` references. Keep the human-routed stuck channel and the `unresolved-choice` blocking classification for an unresolved choice found on an existing task: the loop surfaces it and stops without writing a label. Find the surfaces with `rg -n 'Open decision|Decide or label' plugins/ai_dev` and align each.
2. **Tighten the deliverable contract.** Rewrite `<body>` **Deliverable items flip.** so a results or notes file is a proof surface only for a measurement whose number is the deliverable, never a standalone deliverable; every task names the shipped artifact or behaviour change in `## Goal`, and every Acceptance item proves that change against the tree. Add the blocking `no-deliverable` predicate to the `<readiness_checklist>` **Blocking bar**: a Goal naming no concrete artifact state or behaviour change, a Goal that only asks to decide between paths, or an Acceptance carrying no implementer-runnable, flippable tree-artifact check fires it. Update the **Ambiguity / under-specification** and **Acceptance proof surface** lenses to cite the new predicate and the tightened rule, and update the predicate enumeration in `auto_gate_task.md` and the "neither is a sixth predicate" sentence in `tests/task_auto_check/script_tests/run.sh` to match the new set.
3. **Block the label mechanically.** Add a blocking check to `plugins/ai_dev/skills/task/scripts/lint.py` for a live pre-implementation task carrying a labeled `Open decision:` (the `**Open decision:**` and `Open decision:` lead-in forms the existing tests use), and a warning for a Goal phrased as a decision-only question (`Decide whether`, `ship or retire`). Archived legacy tasks stay quiet. Add unit scenarios to `tests/task/script_tests/run.sh` proving the blocking finding on a labeled live task and the clean control.
4. **Gate commits on the task linter.** Add a `lint-tasks` target to the `Makefile` that runs `python3 plugins/ai_dev/skills/task/scripts/lint.py --quiet`, list it in the `lint` aggregate, `.PHONY`, the help line, and the header comments. Confirm the current live tree passes.
5. **Update the pinned tests and docs.** Update `tests/task/script_tests/contract_run.sh` assertions for **Decide or label**, `task_create`, `task_check`, and `task_implement`; update `tests/task_create/evals/evals.json` expected outputs, `grade.sh`, `stage.sh`, `script_tests/run.sh`, and the harness READMEs so the open-decision fixtures expect the pre-write user question instead of a labeled body. Add a violation-and-control `task_check` eval pair in `tests/task/evals/` for a decision-only task and a concrete-deliverable control, following the existing `check_*` fixture pattern.

**Out of scope:**

- The doc-only check owned by the doc-only gate task.
- Changing the readiness loop's handling of `frozen-text-change` and other routed findings; those routes stay.

## Acceptance

- Base `task` skill **Decide or label** states an unresolved fork is surfaced to the user before writing and the task records the chosen path; it no longer instructs writing a labeled `Open decision:` into the body. `task_create` **Self-check the draft** and **Offer open-decision reconciliation** ask before writing, and the family and agent surfaces named in Approach no longer instruct writing or carrying a labeled decision. `tests/task/script_tests/contract_run.sh` passes with assertions pinning the new wording and the absence of the old labeled-body instructions.
- Base `<readiness_checklist>` **Blocking bar** defines a blocking `no-deliverable` predicate covering a decision-only Goal and an Acceptance with no implementer-runnable tree-artifact check; `plugins/ai_dev/agents/auto_gate_task.md` lists `no-deliverable` in every predicate enumeration; `tests/task_auto_check/script_tests/run.sh` passes with its predicate-count sentence updated.
- `plugins/ai_dev/skills/task/SKILL.md` **Deliverable items flip.** no longer treats a results or notes file as a standalone deliverable and requires every task to name the shipped artifact or behaviour change.
- `plugins/ai_dev/skills/task/scripts/lint.py` exits non-zero on a staged live task carrying `**Open decision:**` and exits zero on the unlabeled control; a `tests/task/script_tests/run.sh` scenario proves both; archived tasks with the label stay clean.
- `make lint` runs `lint-tasks` (visible in `make -n lint` and `make help`) and fails when a staged live task carries `**Open decision:**`; the clean repo passes `make lint`.
- `tests/task_create/evals/evals.json`, `grade.sh`, `stage.sh`, `script_tests/run.sh`, and the READMEs expect the pre-write user question and no labeled body; `bash tests/task_create/script_tests/run.sh` and `bash tests/task/script_tests/contract_run.sh` pass.
- The new `task_check` eval pair grades a decision-only task and a results-only task as blocked under `no-deliverable` without a `ready` stamp, and grades a task with a concrete artifact and flippable Acceptance as clean; `python3 tests/task/evals/run.py` passes for the new ids.
