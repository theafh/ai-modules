---
description: "Render the agent_spinner return channel at .agent_spinner/returns/<label>.md so a writing helper writes where accept reads instead of at the repo root."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-25T13:05:57Z
updated: 2026-12-25T13:05:57Z
status: open
reported-by: "Andreas Hoffmann"
---

# Point the agent_spinner return channel at the run directory

## Goal

The rendered closing block and the skill references tell a writing helper to write its return at the run directory's `returns/<label>.md` path, rendered as an absolute `.agent_spinner/returns/<label>.md` path (the path `accept` reads), so no helper writes `returns/<label>.md` at the repository root and no orchestrator moves the file before accepting it.

## Context

- `cmd_brief` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` appends `Return channel: write returns/%s.md as your last act.` while `accept` reads `led.path("returns", "%s.md" % label)` where `Ledger.run_dir` is `<root>/.agent_spinner`, so the two paths differ by the `.agent_spinner/` prefix. A helper's working directory is the repository root.
- `references/role-prompts.md` documents `write returns/<label>.md as your last act`, and `references/run-protocol.md` states `returns/<label>.md` in its return-files, channels, and start-marker rules.
- In `ses_agent_spinner_daily_review_0400`, session `ses_d76e1d8e4ffdJ1VvPJUIwZNTnk` moved a helper's return into the run directory before accepting it (`mv "returns/task_auto_check_runner:auth-failure-logging.md" ".agent_spinner/returns/task_auto_check_runner:auth-failure-logging.md"`).
- [The archived checker-return-channel task](archive/agent-spinner_checker-return-channel.md) chose the file channel for writers versus read-only checkers, not the path. Repository source and deployed copy agree.

## Approach

1. In `cmd_brief`, render the absolute run-directory path `led.path("returns", "%s.md" % args.label)` in the closing block's `Return channel` line, and render the matching start-marker path where the brief or docs name it.
2. Update `references/role-prompts.md` and `references/run-protocol.md` to name `.agent_spinner/returns/<label>.md` (and `.agent_spinner/returns/<label>.start`) consistently, keeping the `--relay` admission path and the by-hand ledger-floor fallback clear.
3. Add a `ledger_run.sh` scenario that renders a writer brief, asserts the `Return channel` line names `.agent_spinner/returns/<label>.md`, writes a return at that path, and accepts it without a manual move.

## Acceptance

- A `ledger_run.sh` scenario renders a writer brief and asserts its `Return channel` line names the absolute `.agent_spinner/returns/<label>.md` path; writing a valid return at that path and running `accept <label>` exits 0, and the scenario fails against the pre-fix `returns/<label>.md` text.
- `references/role-prompts.md` and `references/run-protocol.md` name `.agent_spinner/returns/<label>.md` and the start-marker path consistently, with no remaining instruction to write `returns/<label>.md` at the repository root except the clearly marked ledger-floor fallback.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass, and the deployed skill copy matches the repository source.
