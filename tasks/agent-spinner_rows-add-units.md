---
description: "Add a ledger verb option to agent_spinner rows that creates arbitrary new-phase role:item rows through validation instead of hand-editing roster.tsv."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-25T13:05:57Z
updated: 2026-12-25T22:20:37Z
status: open
reported-by: "Andreas Hoffmann"
---

# Add new-phase rows through the agent_spinner ledger

## Goal

The ledger can create arbitrary new-phase rows through a `rows` option (for example `rows --phase NAME --add role:item` with optional `--unit-path`), validating labels and slugs the way `init` does and appending them through the ledger, so an orchestrator never hand-edits `roster.tsv` to add draft, judge, or other later-phase units.

## Context

- `cmd_rows` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` accepts only `--from-records`, `--from-repair-list`, and `--from-gaps`; it dies with `rows needs --from-records, --from-repair-list, or --from-gaps` otherwise. Its argparse exposes `--phase` (required), `--from-records`, `--from-repair-list`, `--from-gaps`, and `--role`, with no arbitrary row option.
- `SKILL.md` states `Change rows only through the ledger.` In `ses_agent_spinner_daily_review_0400`, session `ses_d6fd84c00ffdXWHnIQkswLJ3vd` rewrote `.agent_spinner/roster.tsv` with Python `csv.DictReader`/`DictWriter` to add `draft:*` and `judge:*` rows because no ledger verb could create them; session `ses_d76e1d8e4ffdJ1VvPJUIwZNTnk` independently rewrote `roster.tsv` to add nine widened tasks.
- No live task covers arbitrary new-phase row creation. Repository source and deployed copy agree.

## Approach

1. Extend the `rows` parser and `cmd_rows` with repeatable `--add ROLE:ITEM` (and an optional `--unit-path LABEL=PATH`) that builds each row through the same validation and row-creation path `init` uses, validating label shape, slug collisions, and role/item fields and appending to `roster.tsv` and the ledger.
2. Keep `--from-records`, `--from-repair-list`, and `--from-gaps` working unchanged and keep the `--add` path from creating a duplicate label.
3. Document the new option in `references/run-protocol.md`'s `### rows` entry, and add `ledger_run.sh` scenarios for adding a later-phase row, rejecting an invalid label or duplicate, and confirming the row is dispatchable.

Coordinate with [the init probe dedupe task](agent-spinner_init-probe-dedupe.md): `--add` reuses `init`'s row-creation and label-tracking path, which that task fixes, so keep its dedupe behavior and land the shared `ledger_run.sh` scenarios without dropping either task's assertions.

## Acceptance

- A `ledger_run.sh` scenario runs `rows --phase draft --add draft:structure` (with a target path where used) and asserts a `draft:structure` row exists in `roster.tsv` with the expected phase, role, item, and state, is dispatchable, and is recorded through the ledger.
- A duplicate label or invalid `role:item` exits non-zero and leaves the roster and ledger unchanged; existing `--from-records`, `--from-repair-list`, and `--from-gaps` scenarios still pass.
- `references/run-protocol.md`'s `### rows` entry documents `--add` and the optional `--unit-path`, and `rg` finds the option there.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass, and the deployed skill copy matches the repository source.
