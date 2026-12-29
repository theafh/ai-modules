---
description: "Name the Repeated-link react protocol as the only resolution in task_fix and auto_shaper_task, forbid link-stripping as a regroup, and make a strip-only clear report surfaced rather than regrouped."
scope: plugins/ai_dev
created: 2026-12-25T11:02:32Z
updated: 2026-12-29T07:02:35Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Forbid link-stripping as a repeated-link resolution

## Goal

`task_fix` and `auto_shaper_task` answer every `repeated-link` warn only through the base `<lint>` **Repeated-link react protocol**, explicitly rejecting an edit that strips link syntax while leaving the material in place; the shared **Repeated-link disposition line** rule records a warn cleared only by stripping as surfaced because link-stripping is not a reorganization, never as `regrouped`. An escalated run therefore cannot report a regrouped finding when no material moved.

## Context

- `plugins/ai_dev/skills/task/SKILL.md` **Repeated-link react protocol.** already says "Outside that one-paragraph case, stripping link syntax from a passage whose material stayed reorganizes nothing and resolves nothing, since the warn then clears for a gathering that never happened." Its **Repeated-link disposition line.** rule says "The disposition reads `regrouped` or `surfaced because <reason>`, the only two the react protocol allows."
- `plugins/ai_dev/skills/task_fix/SKILL.md` **Remediate.** says "apply the meaning-preserving regroup from the base `<lint>` **Repeated-link react protocol** to each live `repeated-link` finding, reorganizing the body as that protocol defines so the material that belongs together sits together under one link," and its `<output_contract>` requires the disposition line. `plugins/ai_dev/agents/auto_shaper_task.md` `<remediate>` says "For a repeated-link regroup, apply the base `task` skill's **Repeated-link react protocol** to the finding's live task, reorganizing its body so the material that belongs together sits in one passage under one link, and bump that task's `updated`..."
- Neither `task_fix` nor `auto_shaper_task` explicitly forbids link-stripping or names the protocol as the only resolution, and the disposition-line rule does not say what to report when a warn clears without a reorganization. On 2026-12-19 an escalated `task_fix` run cleared three `repeated-link` warnings by turning `[macro-loop_command-step.md](macro-loop_command-step.md)` into plain code ticks in the `**Out of scope:**` entries of `tasks/archive/macro-loop_prompt-step.md` and `tasks/archive/macro-loop_worktree-scope.md`, leaving the Context links in place and moving no sentence, while its report called each finding `regrouped`; the orchestrator's own re-brief directed that edit. Archive prior art `tasks/archive/task-family_repeated-link-reorganize-body.md` and `tasks/archive/task-family_repeated-link-regroup-owners.md` established the protocol and owners; no live task covers the escalated link-strip path.

## Approach

- In `plugins/ai_dev/skills/task_fix/SKILL.md` **Remediate.**, `<surface_for_review>` **Repeated-link findings**, and `<output_contract>`, state that the base **Repeated-link react protocol** is the only resolution for a `repeated-link` warn, that converting a link to plain text without moving its material is not a resolution, and that a strip-only edit must not be proposed, approved, applied, or reported as `regrouped`.
- In `plugins/ai_dev/agents/auto_shaper_task.md` `<policy>`, `<remediate>`, and `<output_contract>`, carry the same prohibition and make a strip-only proposal a rejected or surfaced item rather than an applied regroup.
- In `plugins/ai_dev/skills/task/SKILL.md`, rewrite the **Repeated-link react protocol.** `surfaced because <reason>` definition and its "Every surfaced reason describes how the body is organized, and the value of a single link is never a reason" clause in place so both also carry a warn cleared only by stripping link syntax, and rewrite **Repeated-link disposition line.**'s existing sentence "The disposition reads `regrouped` or `surfaced because <reason>`, the only two the react protocol allows." in place to state that such a warn is reported as `surfaced because link-stripping is not a reorganization` and never as `regrouped`, preserving the two-value disposition set. Extend `plugins/ai_dev/skills/task_fix/SKILL.md` **Repeated-link findings**'s closed surfaced-reasons list in place with `link-stripping is not a reorganization`, so the list matches the hub. This settles the report's "unresolved, not `regrouped`" wording onto the existing `surfaced because <reason>` value rather than adding a third disposition.
- Add deterministic content assertions to `tests/task/script_tests/contract_run.sh` covering the `task_fix` prohibition, the `auto_shaper_task` prohibition, and the disposition-line sentence, and run the task-family deterministic gate. Coordinate with [the batch confirmation task](task-family_auto-shaper-batch-confirmation.md): both edit `plugins/ai_dev/skills/task_fix/SKILL.md`, `plugins/ai_dev/agents/auto_shaper_task.md`, and `tests/task/script_tests/contract_run.sh`, so keep each other's clauses and assertions when applying.

## Acceptance

- `plugins/ai_dev/skills/task_fix/SKILL.md` states that the base **Repeated-link react protocol** is the only resolution for a `repeated-link` warn and forbids link-stripping as a resolution: `rg -n "only resolution|link-stripping|stripping link" plugins/ai_dev/skills/task_fix/SKILL.md` matches in the repeated-link passages.
- `plugins/ai_dev/agents/auto_shaper_task.md` carries the same prohibition and rejects a strip-only proposal: `rg -n "link-stripping|stripping link|only resolution" plugins/ai_dev/agents/auto_shaper_task.md` matches in `<policy>`, `<remediate>`, or `<output_contract>`.
- `plugins/ai_dev/skills/task/SKILL.md` **Repeated-link disposition line.** states that a warn cleared only by stripping link syntax is reported as `surfaced because link-stripping is not a reorganization` and never as `regrouped`: `rg -n "link-stripping is not a reorganization" plugins/ai_dev/skills/task/SKILL.md` matches, and the disposition set still names only `regrouped` and `surfaced because <reason>`.
- `tests/task/script_tests/contract_run.sh` asserts all three passages and fails if any is reverted; `bash tests/task/run_all.sh` exits 0.
