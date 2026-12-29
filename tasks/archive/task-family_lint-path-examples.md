---
description: "Replace bare scripts/lint.py, discover_tasks.sh, and init_tasks.sh invocations in task/SKILL.md with resolved absolute-path commands."
scope: plugins/ai_dev/skills/task
created: 2026-12-27T10:34:14Z
updated: 2026-12-29T06:32:58Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Use resolved script paths in task/SKILL.md examples

## Goal

`plugins/ai_dev/skills/task/SKILL.md` never shows a bare `scripts/...` invocation: its lint workflow steps, archive step, and command examples use the resolved absolute path form required by its own `<path_resolution>` rule, and the same correction covers the discover/init script examples. A reader who copies a command from the skill runs the bundled script instead of a nonexistent project-root path.

## Context

- `plugins/ai_dev/skills/task/SKILL.md` `<path_resolution>` says to resolve each bundled script's absolute path by combining the skill directory with `scripts/<script-name>` and to "invoke that absolute path, never a bare `scripts/...`". The same file then uses bare `python3 scripts/lint.py` in `<lint_after_create>`, `<update>`, `<archive>`, and the `<lint>` bash block, and bare `scripts/discover_tasks.sh` / `scripts/init_tasks.sh` in the discover block.
- In session `ses_d6c3ac498ffdivjyhchwhvqcuy`, the agent ran `python3 scripts/lint.py` from the repo root, found no such file, and re-ran via the deployed skill's absolute path.
- Live [the wiki lint command-form task](wiki_auto-shaper-lint-outcome-command-form.md) is a sibling fix in the wiki family; this task covers `task/SKILL.md`.

## Approach

- Rewrite every bare `scripts/...` invocation in `plugins/ai_dev/skills/task/SKILL.md` to a resolved absolute-path form, naming the skill directory resolution once: in prose use the shell-valid quoted form `python3 "$TASK_SKILL_DIR/scripts/lint.py"`, and in the `<discover>` and `<lint>` bash blocks assign `TASK_SKILL_DIR` from the resolved skill directory and invoke `python3 "$TASK_SKILL_DIR/scripts/lint.py"` / `"$TASK_SKILL_DIR/scripts/discover_tasks.sh"` / `"$TASK_SKILL_DIR/scripts/init_tasks.sh"`, stating beside the first use that `TASK_SKILL_DIR` is the skill directory resolved per `<path_resolution>` so each example runs as copied. Keep the `<path_resolution>` rule as the canonical statement. Coordinate with [the prior-art gate task](task-family_create-prior-art-gate.md), which adds a script invocation to `<prior_art>`; whichever lands second keeps that invocation in the resolved form.
- Add deterministic assertions in `tests/task/script_tests/contract_run.sh` that `plugins/ai_dev/skills/task/SKILL.md` contains no bare `scripts/<name>` invocation, matched with the anchored pattern `(^|[^/[:alnum:]_.-])scripts/[A-Za-z0-9_-]+(\.[A-Za-z0-9]+)?` so resolved forms such as `$TASK_SKILL_DIR/scripts/lint.py` do not match, with no carve-out for prohibition prose: `<path_resolution>` names the forbidden form as `scripts/...` and never quotes a concrete bare invocation, so the Acceptance grep exits 1 on the finished file.
- **Out of scope:** changing the script filenames or their behavior; this task only fixes the invocation paths in the skill text.

## Acceptance

- `rg -n '(^|[^/[:alnum:]_.-])scripts/[A-Za-z0-9_-]+(\.[A-Za-z0-9]+)?' plugins/ai_dev/skills/task/SKILL.md` exits 1, while the `<path_resolution>` rule still requires resolving the absolute path and the lint workflow still names the linter.
- `bash tests/task/script_tests/contract_run.sh` passes and asserts the no-bare-path rule; the pre-change file fails the assertion.
