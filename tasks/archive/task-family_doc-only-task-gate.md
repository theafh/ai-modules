---
description: "Reject doc-only follow-up tasks: add a blocking doc-only check to the readiness bar and task linter so documentation and wiki updates stay inline, while shipped skill markdown stays product work."
scope: plugins/ai_dev
created: 2026-12-27T11:05:38Z
updated: 2026-12-29T08:55:15Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
---

# Reject doc-only follow-up tasks

## Goal

The task family rejects a doc-only follow-up task. `task_check` and the task linter flag a live task whose work changes only documentation (`README.md`, `CHANGELOG.md`, `wiki/`, `docs/`, or a root standing doc) and no shipped component's behaviour, so documentation and wiki updates stay inline with the change that caused them. A task that edits shipped product markdown (`SKILL.md`, agent definitions) plus its tests is implementation work and passes, and a task that pairs a wiki update with a shipped change passes.

## Context

- The standing repo rule **Documentation and wiki updates are inline work** forbids filing a documentation or wiki change as a follow-up task; the rule lives in the repo rules and is not copied into a task.
- The base `task` skill `<readiness_checklist>` **Blocking bar** has no predicate for a doc-only deliverable, and `plugins/ai_dev/skills/task/scripts/lint.py` has no doc-only check. `task_check` inherits the base bar; `plugins/ai_dev/agents/auto_gate_task.md` enumerates the predicate set.
- In this repository `SKILL.md` and agent markdown are the shipped product, so a task changing them plus tests is not documentation work; `wiki/` is the project's meta knowledge and a wiki change that accompanies a shipped change rides with it.

## Approach

1. **Add the blocking predicate.** In the base `task` skill `<readiness_checklist>` **Blocking bar**, add a blocking `doc-only` predicate: a task whose `## Goal`, `## Approach`, and `## Acceptance` change only documentation paths and no shipped component behaviour fires it; the fix is to fold the documentation into the change that caused it or name the shipped product change. Add a content-lens finding under **Content lens** that flags a doc-only task and routes its disposition through **Decide or label**. Ship after [the deliverable gate](task-family_task-ships-something.md), which lands first, adds the `no-deliverable` predicate, and wires the task linter into `make lint` through `lint-tasks`; this task adds a separate `doc-only` predicate and linter check on the same bar and linter, and applies its edits to the shared bar, gate, and test surfaces on top of that post-state. Rewrite in place every predicate surface the added predicate makes stale: the base `SKILL.md` **Blocking bar** count sentences derived from the resulting seven-predicate list (`one of seven named predicates`, `Six block and one routes:`, `neither is an eighth predicate`, counting the sibling's `no-deliverable` beside this task's `doc-only`), the four `predicate:` value lists in `plugins/ai_dev/agents/auto_gate_task.md` (each gaining `doc-only` to read `contradiction | broken-reference | unresolved-choice | unproven-deliverable | no-deliverable | doc-only | frozen-text-change | none`), the `PREDICATES` set in `tests/task_auto_check/evals/relay_checks.py` (gaining `doc-only` beside `no-deliverable`), and the predicate-count assertions in `tests/task_auto_check/script_tests/run.sh` to that same seven-predicate set.
2. **Block it mechanically.** Add a live-task check to `plugins/ai_dev/skills/task/scripts/lint.py` that blocks a task whose body names at least one repo path and every named repo path is a documentation path (`README.md`, `CHANGELOG.md`, `wiki/`, `docs/`, or a root-level `*.md` standing doc). A named repo path is a repo-relative token recognised in prose, inline code, or a markdown link destination: a directory prefix ending in `/`, a filename carrying an extension, a known extension-less root filename such as `Makefile`, or a root-level `*.md` glob; matching is on spelling, so a not-yet-existing path such as `docs/` counts as documentation. Classify a named path by its documentation file kind before its shipped prefix: a documentation file under a shipped prefix (`plugins/ai_dev/README.md`, `tests/README.md`) is a documentation path, not a shipped path, and the shipped path set (`plugins/`, `deployment/`, `harness-plugins/`, `scripts/`, `tests/`, `styles/`, `Makefile`) covers only non-documentation files under those prefixes (`SKILL.md`, agent definitions, scripts, tests). A token in neither the doc set nor the shipped set counts as non-documentation, so a body naming one stays clean. Define the doc path set and shipped path set in one place; a task whose body names a non-documentation shipped path stays clean, and archived tasks stay quiet. Add fixture scenarios to `tests/task/script_tests/run.sh` covering a doc-only task blocked (one naming a bare filename and one naming only the not-yet-existing `docs/`), a documentation file under a shipped prefix (`plugins/ai_dev/README.md`) blocked, a task naming only a path in neither set (`tasks/`) clean, a task naming `Makefile` beside `README.md` clean, a wiki-plus-skill task clean, a skill-only task clean, and an archived legacy doc-only task quiet.
3. **Pin the rule.** Update `tests/task/script_tests/contract_run.sh` to assert the new predicate and lens wording, and add a violation-and-control `task_check` eval pair in `tests/task/evals/` (a doc-only fixture fails under `doc-only`; a shipped skill-markdown task passes) following the existing `check_*` fixture pattern.

**Out of scope:**

- Changing the standing repo rule itself; this task adds its enforcement in the task family and linter.
- Migrating archived legacy doc-only tasks; the check applies to live tasks.

## Acceptance

- Base `<readiness_checklist>` **Blocking bar** defines a blocking `doc-only` predicate covering a task that changes only documentation paths and no shipped component behaviour; **Content lens** carries the matching finding routed through **Decide or label**; `tests/task/script_tests/contract_run.sh` passes with assertions pinning both.
- `plugins/ai_dev/agents/auto_gate_task.md` lists `doc-only` in every predicate enumeration, `tests/task_auto_check/evals/relay_checks.py`'s `PREDICATES` set includes `doc-only` beside `no-deliverable`, and `tests/task_auto_check/script_tests/run.sh` passes with its predicate-count assertion updated.
- `plugins/ai_dev/skills/task/scripts/lint.py` exits non-zero on a staged live task whose named repo paths are all documentation paths, including a body naming only the bare filename `README.md`, a body naming the not-yet-existing `docs/` path, and a body naming only a documentation file under a shipped prefix (`plugins/ai_dev/README.md`), and exits zero on controls whose body names a shipped path (including the extension-less root filename `Makefile` beside a documentation path) or a path in neither set; a `tests/task/script_tests/run.sh` scenario proves the blocked case, the bare-filename blocked case, the not-yet-existing `docs/` blocked case, the docs-under-shipped-prefix blocked case, the neither-set clean case, the `Makefile`-plus-documentation clean case, the wiki-plus-skill clean case, the skill-only clean case, and the archived legacy case.
- The new `task_check` eval pair grades a doc-only task as blocked under `doc-only` without a `ready` stamp, and grades a task changing shipped skill markdown plus tests as clean; `python3 tests/task/evals/run.py` passes for the new ids.
- Adding the `doc-only` check leaves the live `tasks/` tree clean: `python3 plugins/ai_dev/skills/task/scripts/lint.py --quiet` exits zero on it, and that same check is the one that blocks the staged doc-only fixture the script tests drive.
