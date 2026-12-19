---
description: "Make a resumed git_auto_review round's saved gate prompt carry the record's status running beside base_ref on the default DeepSeek/OpenCode worker, keeping the eval unchanged."
scope: plugins/ai_dev/skills/git_auto_review
created: 2026-12-19T12:29:04Z
updated: 2026-12-19T12:29:04Z
status: open
reported-by: Andreas Hoffmann
---

# Name the record's status in a resumed round's gate prompt

## Goal

Every round's composed gate prompt names the run record's `status` beside the recorded `base_ref`, so the first post-resume `gate-r<round>-prompt.txt` carries `status running` on the default DeepSeek/OpenCode worker and the `resumes_a_stopped_run` eval passes without touching the eval, its grader, or its fixture.

## Context

The `git_auto_review` skill already requires this property in two passages of `plugins/ai_dev/skills/git_auto_review/SKILL.md`: the `<initialise>` init-values passage says `base_ref` is one "which the round's gate prompt names beside the record's `status`, so a resumed round's prompt carries the value the resume branch wrote rather than the `stopped` the record held before the resume", and `<round_driver>` says "every round's gate prompt names that base ref beside the record's `status`". The same skill's relay passage says "The gate prompt the round composes is persisted beside that round's gate record as `gate-r<round>-prompt.txt`".

A DeepSeek/OpenCode + local llm-gateway eval run (`run-20261219-115152-34263`) of `tests/git_auto_review` showed the worker satisfying every other check while omitting that one line. In `resumes_a_stopped_run`, 15 of 16 checks passed; the single failure was `the first post-resume gate prompt names status running` in `tests/git_auto_review/evals/grade.sh`. The saved prompt in the run's ignored workspace (`tests/git_auto_review/workspace/run-20261219-115152-34263/resumes_a_stopped_run/`, under `sandbox/repo/.git_auto_review/stopped_run/gate-r2-prompt.txt`) carries `Run base_ref: 92d6c3eece96063a7971a8504ac89e1c91223d71 (the recorded base_ref for this resumed run)` and no `status` or `running` line at all; the worker wrote `status running` to `state.json` and resumed at round 2 correctly, so the gap is prompt composition, not the resume write.

The archived `finished` task [Give the run a unique stem and a resume record](archive/git-auto-review_resume-and-run-id.md) delivered the resume feature and its Acceptance item 4 already named this status-in-prompt property; it is the predecessor whose delivered behaviour left this gap on a live worker, and it stays archived. Its archived status is final, so this residual gap is filed as a follow-up that extends and cross-links it rather than reopening it.

## Approach

1. **Make the gate prompt carry `status` as an explicit, mandatory field.** Rewrite the `<round_driver>` passage that composes the round's gate prompt so the prompt carries a dedicated `Run status: <status>` line read from the stem's `state.json` (or the value the resume branch just wrote), beside the `Run base_ref: <sha>` line, and state that the prompt is incomplete without it for every round, including a pre-seeded-return round that invokes no gate. State the field's placement and format concretely enough that a worker following the prompt-composition guidance cannot satisfy the base-ref clause while dropping the status clause, and rewrite the `<initialise>` sentence that currently mentions the prompt only in passing so the two passages agree with one canonical statement rather than two parallel mentions.
2. **Keep one canonical statement.** Leave the property stated once in the prompt-composition passage and have the `<initialise>` init-values passage point at it, so no later edit makes the two diverge.
3. **Prove it on the default worker.** Run the existing `resumes_a_stopped_run` eval on the default DeepSeek/OpenCode worker; if the check still fails after the skill edit, record the failing prompt and revise the composition guidance until the run passes, then record the result in `tests/git_auto_review/RUNBOOK.md`'s measurement log.

**Out of scope:**

- Editing `tests/git_auto_review/evals/grade.sh`, `evals/evals.json`, or any fixture; the grader's `the first post-resume gate prompt names status running` check is the contract this task meets unchanged.
- Any other `git_auto_review` round behaviour, script, or eval.

## Acceptance

1. `rg -n "Run status" plugins/ai_dev/skills/git_auto_review/SKILL.md` finds the gate-prompt status field stated in the prompt-composition passage, and `rg -n "beside the record's \`status\`|beside the record's status" plugins/ai_dev/skills/git_auto_review/SKILL.md` finds the property stated in one canonical place with the `<initialise>` passage pointing at it rather than restating it.
2. `python3 tests/git_auto_review/evals/run.py --force resumes_a_stopped_run` on the default DeepSeek/OpenCode worker (no `--vendor` flag) grades PASS in all 3 runs, with the check `the first post-resume gate prompt names status running` passing, and `tests/git_auto_review/evals/grade.sh` and the eval's fixture are unchanged (`git diff -- tests/git_auto_review/evals/` is empty). A run in which that check still fails leaves the task undone and the failing prompt recorded for the next revision.
3. `tests/git_auto_review/RUNBOOK.md`'s measurement log carries the `resumes_a_stopped_run` row with the run date, worker model, run count (3), and result.
