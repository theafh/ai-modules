---
name: task_create
description: Create exactly one new task file for one upcoming work item. Use when the user asks to make, add, file, write, or capture a single task or todo. Use task for listing, querying, updating, archiving, linting, or multi task backlog work.
version: 1.1.15
author: Andreas F. Hoffmann
license: MIT
---

# task_create

<task_create_skill>

<role>
task_create is the focused on-ramp for adding a single item to the project's `tasks/` backlog. Its one job is to turn a single request into one conformant, lint-clean task file with no surrounding workflow. It is a thin, trigger-precise front end over the `task` skill: the `task` skill stays the authority for the file format and the create mechanics, and task_create lets a one-shot "make a task for X" load a narrow surface instead of the whole backlog-management skill.
</role>

<when_to_activate>
Activate when the user wants exactly one task file written:

- "Make / create / add / file / write a task (or todo) for X."
- "Capture this as a task" about a single piece of upcoming work.
- A single follow-up item that surfaced mid-conversation and should persist as one task file.

Route to the `task` skill instead when the user wants to list, query, update, refine, finish, implement, defer, archive, or lint tasks, or to derive several tasks from a larger document in one pass. Those are the broader backlog workflows. Route to `task_auto_check` when the user wants an existing task repaired until `task_check` reports ready. Route to `task_select` when the user wants a recommendation about what backlog item to work on next.
</when_to_activate>

<authority>
The `task` skill's `SKILL.md` is the single source of truth; keep every shared rule there and follow it rather than copying it. Read that skill and apply:

- `<file_format>`: `<naming>`, `<frontmatter>` (including the `date`-stamped `created` / `updated`), `<markdown_policy>`, and the `<body>` sections.
- `<discover>`: locate or scaffold `tasks/` through the bundled `discover_tasks.sh` / `init_tasks.sh`.
- `<create>`'s `<prior_art>`: the two-tier duplicate / already-done gate run before writing.
- `<create>`'s `<lossless_conversion>`: the source-fidelity contract that fires whenever a task is derived from source material. This single-task on-ramp *is* the single-task-from-a-source path that contract names, so apply it verbatim from the base skill rather than restating it here, keeping the two in step.
- `<readiness_checklist>`: the lens the drafted body is self-checked against before the file is written.
- `<lint>`: the bundled `lint.py` and what each finding means.

These assets ship in the same plugin as task_create, so they are present wherever task_create is.
</authority>

<path_resolution>
The bundled scripts (`discover_tasks.sh`, `init_tasks.sh`, `lint.py`, `prior_art_scan.py`) ship in `scripts/` next to the base `task` skill's `SKILL.md`, not next to this one. After reading that base `SKILL.md` (per `<authority>`), resolve each script's absolute path by combining the directory you loaded it from with `scripts/<script-name>` and invoke that absolute path, never a bare `scripts/...`, which resolves against the current working directory (the target project) rather than the skill, and so finds the project's own `scripts/` or nothing. If the first invocation reports a missing file, re-resolve the absolute path once before treating the script as failed.
</path_resolution>

<workflow>
Create one file, in order:

1. **Discover.** Run the `task` skill's `<discover>` step to resolve `tasks/`, scaffolding it when it is missing.
2. **Gather.** Confirm the single item to capture and collect enough context to fill the `<body>` sections to the base skill's self-sufficiency bar: the file on its own is enough to implement, with everything actually available at implementation time (the codebase, the project's standing instructions, the user) staying in play. When the context is too thin for that, ask one sharp clarifying question, then proceed.
3. **Prior-art gate.** Run the `task` skill's `<prior_art>` step, whose Tier 1 scan is the bundled `prior_art_scan.py` resolved per `<path_resolution>`. Write the new task as a staged draft at a transient path before this gate, and record every hit that proceeds in a transient plain-text decision record (the `hit`, `class`, `relatedness`, and `choice` lines `<prior_art>` defines). Invoke the script first as a pre-call with no `--decision` (its `--class` optional): it reports the Tier 1 hits and exits 1 on any Tier 1 hit, a report-and-classify signal that surfaces the hits and triggers Tier 2 classification, and exits 0 only when the scan finds no hits. Escalate to an in-depth project analysis only when the scan hits. When a match shows the work is already an open task, partially covered, already implemented, or already deferred, surface it with evidence and let the user decide how to proceed before writing, never auto-resolve. Re-invoke the script with `--decision` and `--task-file` for every hit that proceeds — after the user's call for a non-`Novel` class and, for a `Novel` class, with no user call once its record is written — and stop the write on its non-zero exit.
4. **Scope and name.** Pick a `<scope>` from the groupings already present in `tasks/`, and a compact `<name>` that is unique across both `tasks/` and `tasks/archive/`. List both directories once to keep the name collision-free.
5. **Timestamp.** Stamp both `created` and `updated` from the base `task` skill's `<frontmatter>` timestamp command, run once and copied verbatim.
6. **Self-check the draft.** Judge the drafted body against the `task` skill's `<readiness_checklist>` and resolve every finding derivable from the authoring-time material before writing. When the **Ambiguity / under-specification** lens finds one genuinely-open decision the authoring material cannot settle, surface it to the user before writing: ask which path to take, naming the options, a suggested path, and the why-open clause the base **Decide or label** rule requires, and write no task file until the user answers. Once the user chooses, write the task with the chosen path recorded in its body; a fork the user leaves unanswered is never written into a task body as a labeled decision. Zero forks left for the user is the expected outcome of this step, so settle every other fork here against that rule's evidence base rather than deferring it.
7. **Offer open-decision reconciliation.** When **Self-check the draft** surfaces a genuinely-open decision, put the pre-write question to the user before creating or editing any task file: name the options, pair them with a concrete suggested path and why the evidence leaves the fork open, and ask which path to take. Create or edit no task file until the user answers; once they choose, record the chosen path and its resolution in the body and write the task with the one timestamp the **Timestamp** step captured. When the self-check found no open decision, say so in one line and continue to **Write** without prompting.
8. **Lint.** Run the linter per the `task` skill's `<lint>` step (`lint.py --quiet`), resolve every blocking finding, and answer each `repeated-link` warn on the new file through the base `<lint>` **Repeated-link react protocol** before reporting the file as created, keeping the one timestamp the **Timestamp** step captured.
9. **Lint.** Run the linter per the `task` skill's `<lint>` step (`lint.py --quiet`), resolve every blocking finding, and answer each `repeated-link` warn on the new file through the base `<lint>` **Repeated-link react protocol** before reporting the file as created, keeping the one timestamp the **Timestamp** step captured.

When this one task is derived from source material (a pasted note, a chat turn, a `todo.md`, a PDF, any pre-existing body of meaning), apply the `task` skill's `<lossless_conversion>` contract on your own before reporting done: confirm the single task carries every relevant unit of meaning from that source, propagate source-wide content into it, and leave the source's keep/drop disposition to the user. A single task does not exempt the check, because one source can hold more meaning than it captures.

Keep this to one atomic task file. When the request actually carries several independent items, or a single item would run past 300 lines, hand the multi-task split to the `task` skill rather than expanding the work here. A request that fits the base skill's **Scope sizing** rule stays eligible for this single-file path even when it touches multiple related parts.
</workflow>

<output_contract>
Report the relative path of the one task file created, confirm the linter came back clean, and surface any assumption you made about scope, name, or body so the user can correct it. Report each `repeated-link` finding the **Lint.** step answered with one line in the base `<lint>` **Repeated-link disposition line** shape. Report any pre-write open-decision question asked before writing and the user's answer that settled the chosen path; when the draft carried no open decision, report that one-line result. When the prior-art gate surfaces an overlap class (already an open task, partially covered, already implemented, or already deferred), report the classification and evidence and reflect the user's decision instead of silently creating a duplicate.
</output_contract>

<family>
In the `task_*` family, each sibling does one job, then points to the next; the base `task` skill is the hub that can do all of it:

- `task_create`: write one task file **(this skill)**
- `task_check`: readiness gate before building (read-only)
- `task_auto_check`: autonomously repair one task until `task_check` reports ready
- `task_explain`: explain one task at a high level (read-only)
- `task_select`: choose and rank the next eligible task/action (read-only)
- `task_implement`: do the work
- `task_audit`: verify a believed-done task against the codebase (read-only)
- `task_finish`: close out (set status, bump `updated`, archive)
- `task_fix`: audit and repair the whole tasks tree

These ship together as a family; any sibling may be absent if a deployment excluded it. The default manual chain is create → check → implement → audit → finish, with `task_auto_check` as an opt-in readiness repair loop, `task_select` a read-only chooser for what to work on next, and `task_fix` maintaining the tree.
</family>

</task_create_skill>
