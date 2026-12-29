---
description: "Deduplicate init --probe routes and track created labels so passing the same route to --cheapest and --role never writes a duplicate probe row."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-25T13:05:57Z
updated: 2026-12-29T22:31:38Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Deduplicate agent_spinner init --probe routes

## Goal

`init --probe` creates one probe row per distinct route: a route passed to both `--cheapest` and `--role` (or repeated in `--role`) produces one row and one brief, and each accepted label is tracked so a duplicate is skipped rather than written twice.

## Context

- `init_probe` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` builds `routes` from `args.cheapest` plus `args.role` without deduplication and builds `labels` only from existing roster rows (`existing = read_rows(...)`, `labels = set(row.get("label") for row in existing)`), never adding a newly created label to `labels`; the loop then writes a second identical row and overwrites the brief.
- Reproduced on the current tree: running `init --probe --cheapest subagent --role subagent` in a fresh temporary run root prints `probe rows: 2`, exits 0, and writes two byte-identical `probe:subagent` rows to `.agent_spinner/roster.tsv` with one brief file.
- In `ses_agent_spinner_daily_review_0400`, session `ses_d76e1d8e4ffdJ1VvPJUIwZNTnk` removed a pending duplicate probe row by hand before accepting it.
- No live task covers duplicate probe rows. Repository source and deployed copy agree.

## Approach

1. In `init_probe`, deduplicate `routes` preserving first-seen order before iterating, and add each emitted `label` to `labels` as its row is created so a repeated slug is skipped.
2. Keep the existing-roster skip behavior and the `readonly_route` metadata assignment for each retained route; ensure `probe rows:` reports the rows actually created.
3. Add a `ledger_run.sh` scenario running `init --probe --cheapest subagent --role subagent` and asserting one `probe:subagent` roster row, one brief, and the correct created count; add a case repeating a route in `--role`.
4. Rewrite `references/run-protocol.md` P1 step 1 in place so the probe brief is spawned once per distinct route — the cheapest route plus each registered role, deduplicated — matching the ledger's one row and one brief per distinct route, and state one probe row per distinct route beside the `init` reference entry's `--role ROUTE` (repeatable), `--cheapest ROUTE`: probe routes line.

## Acceptance

- A `ledger_run.sh` scenario runs `init --probe --cheapest subagent --role subagent` in a fresh run root and asserts `roster.tsv` has exactly one `probe:subagent` row, `briefs/probe:subagent.txt` exists, and the printed probe row count matches the created rows; the scenario fails against the pre-fix code.
- A second case repeats the same route twice in `--role` and asserts the same single row, and a route already present in the roster is still skipped.
- A third case in the same `ledger_run.sh` scenario passes two distinct routes that share one slug (`init --probe --cheapest subagent --role SUBAGENT`) in a fresh run root and asserts `roster.tsv` has exactly one `probe:subagent` row, `briefs/probe:subagent.txt` exists, and the printed probe row count is 1; the case fails against a route-string-dedup-only implementation that never adds an emitted label to `labels`.
- `references/run-protocol.md` P1 step 1 directs spawning the probe brief once per distinct route (the cheapest route plus each registered role, deduplicated) instead of once through the cheapest route and once through each registered role, and the `init` reference entry beside `--role ROUTE` (repeatable), `--cheapest ROUTE`: probe routes states one probe row per distinct route.
- `bash tests/agent_spinner/script_tests/ledger_run.sh` and `bash tests/agent_spinner/run_all.sh` pass.
