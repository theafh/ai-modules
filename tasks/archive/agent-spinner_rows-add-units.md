---
description: "Add a ledger verb option to agent_spinner rows that creates arbitrary new-phase role:item rows through validation instead of hand-editing roster.tsv."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-25T13:05:57Z
updated: 2026-12-29T20:30:04Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Add new-phase rows through the agent_spinner ledger

## Goal

The ledger can create arbitrary new-phase rows through a `rows` option (for example `rows --phase NAME --add role:item` with optional `--unit-path`), validating labels and slugs the way `init` does and appending them through the ledger, so an orchestrator never hand-edits `roster.tsv` to add draft, judge, or other later-phase units.

## Context

- `cmd_rows` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` accepts only `--from-records`, `--from-repair-list`, and `--from-gaps`; it dies with `rows needs --from-records, --from-repair-list, or --from-gaps` otherwise. Its argparse exposes `--phase` (required), `--from-records`, `--from-repair-list`, `--from-gaps`, and `--role`, with no arbitrary row option.
- `SKILL.md` states `Change rows only through the ledger.` In `ses_agent_spinner_daily_review_0400`, session `ses_d6fd84c00ffdXWHnIQkswLJ3vd` rewrote `.agent_spinner/roster.tsv` with Python `csv.DictReader`/`DictWriter` to add `draft:*` and `judge:*` rows because no ledger verb could create them; session `ses_d76e1d8e4ffdJ1VvPJUIwZNTnk` independently rewrote `roster.tsv` to add nine widened tasks.
- No live task covers arbitrary new-phase row creation. Repository source and deployed copy agree.

## Approach

1. Extend the `rows` parser and `cmd_rows` with repeatable `--add ROLE:ITEM` (and an optional `--unit-path LABEL=PATH`) that builds each row through `cmd_init`'s row-creation path, writing `cmd_init`'s field set: `label` (`"%s:%s" % (role, item)`), `phase`, `role`, `item` (`slugify(item)`), `path` from `--unit-path` or `""`, `kind` `writer` for `produce`/`write`/`writer` and `reader` otherwise, `state` `pending`, and `attempts` `0`, with an empty `stamp_owner`, and appending each row to `roster.tsv`. Each `--add` parses like `init`'s `parse_unit`: it must hold a `:` with a non-blank role and item, else it dies; the label is the raw `role:item` and the row's `item` field holds `slugify(item)`, with no further label-shape rule. It refuses a label already on a roster row (`led.row_or_none(label)`) or a slug whose `slugify(item).casefold()` matches any existing roster row or an earlier `--add` in the same command, dying before any write so the roster and ledger stay unchanged; the collision scope is the whole roster plus the current batch, not only the batch. Each added row also appends one `row_added` record to `ledger.jsonl` through `Ledger.append` with fields `label`, `phase`, `role`, `item`, and `path` (with `at` set by `Ledger.append`), so the record carries the row's `label` and `Ledger.records_of(label)` finds it.
2. Keep `--from-records`, `--from-repair-list`, and `--from-gaps` working unchanged and keep the `--add` path from creating a duplicate label. `--add` is mutually exclusive with `--from-records`, `--from-repair-list`, and `--from-gaps`: when `--add` is combined with any of those three flags, `rows` dies naming both the `--add` option and the conflicting source flag before any write, leaving the roster and ledger unchanged.
3. Document the new option in `references/run-protocol.md`'s `### rows` entry, and add `ledger_run.sh` scenarios for adding a later-phase row, rejecting an invalid label or duplicate, and confirming the row is dispatchable once briefed (`brief LABEL` then `dispatch LABEL`); a non-probe row added by `rows --add` must be briefed before `dispatch` under [the dispatch brief-exists task](agent-spinner_dispatch-brief-exists.md), so the scenario runs `brief` before `dispatch` and asserts dispatch refuses the unbriefed row.

Both this task and [the init probe dedupe task](../agent-spinner_init-probe-dedupe.md) edit `run_ledger.py` and `ledger_run.sh`. This task extracts `cmd_init`'s inline row-validation logic (`seen_slugs`/`seen_labels` over `args.unit`) into a helper that `init` and `rows --add` share; the sibling task's `init_probe` dedupe builds its own `labels` set and is independent of that helper. Each task adds its own `ledger_run.sh` scenarios, so neither drops the other's assertions. Coordinate also with [the read-only run-root task](../agent-spinner_readonly-run-root.md), which adds `--root` to every verb parser including `rows`; keep each other's `rows` options and `build_parser()` edits.

## Acceptance

- A `ledger_run.sh` scenario runs `rows --phase draft --add draft:structure` (with a target path where used) and asserts a `draft:structure` row exists in `roster.tsv` with the expected phase, role, item, state, kind, and attempts, and an empty `stamp_owner`, is refused by `dispatch` before a brief is rendered and becomes dispatchable after `brief` renders its brief, and is recorded through the ledger as a `row_added` record in `ledger.jsonl` whose `label` is `draft:structure` and whose `phase`, `role`, `item`, and `path` match the added row.
- A duplicate label (`--add draft:structure` twice, or a label already on the roster), a case-folded slug collision (`--add draft:x --add draft:X`, or a slug already on the roster), and an invalid `role:item` (`--add no-colon` or `--add draft:`) each exit non-zero and leave the roster and ledger unchanged, and each refusal scenario also runs a valid `--add` in the same scenario that succeeds and lands its row, so the refusal comes from the ledger's own validation rather than the parser rejecting `--add`; existing `--from-records`, `--from-repair-list`, and `--from-gaps` scenarios still pass.
- A row added with `--unit-path LABEL=PATH` (for example `rows --phase draft --add draft:structure --unit-path draft:structure=docs/structure.md`) carries that path in the row's `path` field in `roster.tsv`.
- The text of `references/run-protocol.md` between the ``### `rows` `` heading and the next heading, ``### `dispose` ``, contains `--add ROLE:ITEM` and `--unit-path LABEL:PATH`; neither string appears in that span on the untouched tree, so the check flips when the entry is documented.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
