---
description: "Make auto_shaper_task print one Repeated-link disposition line per finding, including surfaced findings, and pin the report contract."
scope: plugins/ai_dev/agents
created: 2026-12-27T10:34:14Z
updated: 2026-12-29T07:38:52Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Print per-finding repeated-link disposition lines in auto_shaper_task

## Goal

`auto_shaper_task`'s `<output_contract>` requires one `repeated-link:` disposition line per finding it dispositioned — regrouped or surfaced — in the base `<lint>` **Repeated-link disposition line** shape, printed on its own line, instead of summarizing the set in one sentence. The report contract and a deterministic assertion pin the per-finding form.

## Context

- `plugins/ai_dev/skills/task/SKILL.md` **Repeated-link disposition line.** says "Every surface that dispositions a `repeated-link` finding reports it in this shared per-finding disposition line shape, one line per finding" and names `auto_shaper_task` among the writing owners.
- `plugins/ai_dev/agents/auto_shaper_task.md` `<output_contract>` currently says "Report each repeated-link regroup in the base `<lint>` **Repeated-link disposition line** shape." In session `ses_d5d07b2fcffePNVQ7D4dgGf18m` (2026-12-23, no-cms), the report summarized 32 `repeated-link` findings as one sentence in its repeated-link section and Run summary and carried no `repeated-link:` line for any of them.
- Finished [the repeated-link link-strip task](task-family_repeated-link-link-strip-repair.md) edits the same agent's `<output_contract>` and `tests/task/script_tests/contract_run.sh`; coordinate clauses and assertions.

## Approach

- Rewrite the repeated-link sentence in `plugins/ai_dev/agents/auto_shaper_task.md` `<output_contract>` so the `## Applied fixes` bullet requires one disposition line per regrouped finding and the `## Rejected or surfaced` bullet requires one disposition line per surfaced finding, each in the base `<lint>` **Repeated-link disposition line** shape and printed verbatim on its own line even when the report also describes the change in prose.
- Add deterministic assertions to `tests/task/script_tests/contract_run.sh` requiring the per-finding rule and the base shape reference, and failing when the sentence is removed.
- **Out of scope:** changing the base **Repeated-link react protocol** or the disposition values `regrouped` / `surfaced because <reason>`.

## Acceptance

- `plugins/ai_dev/agents/auto_shaper_task.md` `<output_contract>` requires one `repeated-link:` line per finding, including surfaced findings, in the base `<lint>` **Repeated-link disposition line** shape.
- `bash tests/task/script_tests/contract_run.sh` passes and asserts the per-finding rule; removing it fails the assertion.
- The existing report sections and the normal-path closing line remain intact (the helper-failure stop ending is owned by [the shaper verifier gate wait task](../task-family_shaper-verifier-gate-wait.md)).
