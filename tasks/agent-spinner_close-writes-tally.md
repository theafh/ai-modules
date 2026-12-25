---
description: "Make a normal agent_spinner close write the current tally block into report.md before evaluating condition 7, so one clean close succeeds."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-25T13:05:57Z
updated: 2026-12-25T13:05:57Z
status: open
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
3. Extend `tests/agent_spinner/script_tests/ledger_run.sh` with a clean-close scenario whose `report.md` has no tally region: assert `close` exits 0, prints the tally, and leaves exactly one tally region in `report.md` equal to the printed block; add a case where an existing tally region is updated.

## Acceptance

- A `ledger_run.sh` scenario stages a clean run with a `report.md` carrying no tally region: `close` exits 0 in one call, its stdout contains the tally block, and `report.md` contains exactly one `TALLY-BEGIN` to `TALLY-END` region equal to that block; the scenario fails against pre-fix code.
- A second scenario stages a `report.md` with a stale tally region and asserts `close` replaces it with the current block and exits 0.
- A close with another open condition still exits 3 and names that condition, and `close --stopped` keeps its existing settlement and tally behavior.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass, and the deployed skill copy matches the repository source.
