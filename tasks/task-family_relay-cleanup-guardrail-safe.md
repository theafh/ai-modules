---
description: "Replace task_auto_check relay cleanup wording with the guardrail-safe rm -rf and mkdir -p form and forbid find -exec rm for relay cleanup."
scope: plugins/ai_dev/skills/task_auto_check
created: 2026-12-25T11:02:32Z
updated: 2026-12-26T01:41:11Z
status: ready
reported-by: "Andreas Hoffmann"
---

# Use guardrail-safe relay cleanup in task_auto_check

## Goal

`task_auto_check`'s `<relay>` freeze setup names an explicit guardrail-safe cleanup command, `rm -rf .task_auto_check/<task-file-stem> && mkdir -p .task_auto_check/<task-file-stem>`, and states that `find … -exec rm` is not used for relay cleanup. A freeze no longer triggers the charter guardrail's false rejection or costs a retry.

## Context

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<relay>` says "During `<freeze>`, create that relay directory, clear everything an earlier run left there for the same task-file stem, and create `.task_auto_check/.gitignore` containing `*`." It names no command, and the natural `find .task_auto_check/<stem> -mindepth 1 -maxdepth 1 -exec rm -rf {} +` form is rejected by `plugins/ai_dev/hooks/charter_guardrail.sh`.
- Reproduced on the current tree: sending the exact `find .task_auto_check/foo -mindepth 1 -maxdepth 1 -exec rm -rf {} +` command to `plugins/ai_dev/hooks/charter_guardrail.sh` exits 2 with `CHARTER.md is protected. Switch to a guardrail/charter-* branch for human-reviewed charter changes.` The explicit form `rm -rf .task_auto_check/foo && mkdir -p .task_auto_check/foo` exits 0. On 2026-12-20 the relay cleanup hit this rejection and cost a retry.
- Archive `tasks/archive/charter-guardrail_shell-command-false-positive.md` covers a different false-positive class; no live task covers the relay cleanup form.

## Approach

- In `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<relay>`, replace "clear everything an earlier run left there for the same task-file stem" with the explicit guardrail-safe sequence `rm -rf .task_auto_check/<task-file-stem> && mkdir -p .task_auto_check/<task-file-stem>` and keep the `.task_auto_check/.gitignore` creation.
- Add one sentence to `<relay>` that relay cleanup does not use `find … -exec rm` or another form the charter guardrail rejects.
- Add a deterministic content assertion to `tests/task_auto_check/script_tests/run.sh` for the safe sequence and the removal of the old phrase, and run the task_auto_check deterministic gate.

## Acceptance

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<relay>` carries the explicit sequence `rm -rf .task_auto_check/<task-file-stem> && mkdir -p .task_auto_check/<task-file-stem>`: `rg -n "rm -rf \\.task_auto_check/<task-file-stem> && mkdir -p \\.task_auto_check/<task-file-stem>" plugins/ai_dev/skills/task_auto_check/SKILL.md` matches.
- The old phrase "clear everything an earlier run left there for the same task-file stem" no longer appears in the skill: `rg -n "clear everything an earlier run left there" plugins/ai_dev/skills/task_auto_check/SKILL.md` exits 1.
- `<relay>` states that relay cleanup does not use `find … -exec rm` or another form the charter guardrail rejects: `rg -n "find.*-exec rm" plugins/ai_dev/skills/task_auto_check/SKILL.md` matches in the cleanup rule, and `rg -n "charter guardrail" plugins/ai_dev/skills/task_auto_check/SKILL.md` matches in `<relay>`.
- `tests/task_auto_check/script_tests/run.sh` asserts the new sequence and the old-phrase absence and exits 0 on `bash tests/task_auto_check/script_tests/run.sh`.
- `<relay>` keeps the `.task_auto_check/.gitignore` creation: `rg -n "\.task_auto_check/\.gitignore" plugins/ai_dev/skills/task_auto_check/SKILL.md` matches in `<relay>`.
