---
description: "Make a normal agent_spinner close write the current tally block into report.md before evaluating condition 7, so one clean close succeeds."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-25T13:05:57Z
updated: 2026-12-25T23:23:02Z
status: ready
reported-by: "Andreas Hoffmann"
---

# Write the tally block on a normal agent_spinner close

## Goal

A normal `close` writes the current tally block into `report.md` before it evaluates close condition 7, so one clean `close` call both prints and records the tally instead of refusing until the orchestrator hand-splices the block into the report and calls `close` again.

## Context

- `close_open_items` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` appends `condition 7: report.md does not carry the current tally block` when `tally_block(led) not in report`.
- `rewrite_report_tally` exists and replaces or inserts the `TALLY-BEGIN` to `TALLY-END` region, but its only call site is inside `if args.stopped:` in `cmd_close`; a normal `close` never writes `report.md`.
- In `ses_agent_spinner_daily_review_0400`, session `ses_d6fd84c00ffdXWHnIQkswLJ3vd` ran a first close `# first close to obtain current tally block`, spliced the printed tally into `report.md`, and ran `close` again. `SKILL.md` says `Before the report, run close, which prints the tally block the report carries verbatim`, and `references/run-protocol.md` states `report.md` carries the current tally block verbatim.
- [The archived stopped-run-close task](archive/agent-spinner_stopped-run-close.md) added `rewrite_report_tally` for the `--stopped` path only; it did not make normal close write the tally. Repository source and deployed copy agree.

## Approach

1. In `cmd_close`, call `rewrite_report_tally(led)` on the normal (non-`--stopped`) path before `close_open_items(led)` evaluates condition 7, so the current tally block is written into `report.md` (replacing an existing region or inserting one) and condition 7 sees it.
2. Keep the `--stopped` settlement and tally rewrite unchanged and preserve the printed tally and refusal behavior for every other open condition.
3. Extend `tests/agent_spinner/script_tests/ledger_run.sh` with a clean-close scenario whose `report.md` has no tally region: assert `close` exits 0, prints the tally, and leaves exactly one tally region in `report.md` equal to the printed block; add a case where an existing tally region is updated; and rewrite the `scenario_close_conditions` c7 case (the `report.md` reading `no tally here`) in place so it asserts the new behaviour — `close` inserts exactly one `TALLY-BEGIN` to `TALLY-END` region into that report and exits 0 — superseding the `condition 7 refuses an altered report with exit 3` refusal.

4. Rewrite the shipped `agent_spinner` passages that assign the `report.md` tally write to `--stopped` alone or list the tally block as a close refusal in place, replacing the existing sentences rather than appending notes, and keeping the close-condition numbering 1–11 stable so the code's `condition 7`/`condition 8`/`condition 10`/`condition 11` messages stay aligned: `references/run-protocol.md` `### close` condition 7 and its `--stopped` settlement paragraph, `SKILL.md`'s `close` and `close --stopped` sentences, and `references/report-shapes.md` `## Stop report`. The rewritten condition 7 states that `close` writes the current tally block into `report.md` (replacing an existing `TALLY-BEGIN` to `TALLY-END` region or inserting one) before it evaluates the close conditions, and the other passages state that a normal `close` writes the current tally block while `close --stopped` writes the settled block.

## Acceptance

- A `ledger_run.sh` scenario stages a clean run with a `report.md` carrying no tally region: `close` exits 0 in one call, its stdout contains the tally block, and `report.md` contains exactly one `TALLY-BEGIN` to `TALLY-END` region equal to that block; the scenario fails against pre-fix code.
- A second scenario stages a `report.md` with a stale tally region and asserts `close` replaces it with the current block and exits 0.
- The `scenario_close_conditions` c7 case in `tests/agent_spinner/script_tests/ledger_run.sh` is rewritten in place to assert that `close` inserts exactly one tally region and exits 0, superseding the `condition 7` refusal, and `bash tests/agent_spinner/script_tests/ledger_run.sh` passes.
- A close with another open condition still exits 3 and names that condition, and `close --stopped` keeps its existing settlement and tally behavior.
- `references/run-protocol.md` `### close` condition 7 and its `--stopped` settlement paragraph, `SKILL.md`'s `close` and `close --stopped` sentences, and `references/report-shapes.md` `## Stop report` each read in place that a normal `close` writes the current tally block into `report.md` before evaluating the close conditions, and no passage still lists the tally block as a refusal condition a normal `close` can hit or assigns the `report.md` write to `close --stopped` alone.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass, and the deployed skill copy matches the repository source.
