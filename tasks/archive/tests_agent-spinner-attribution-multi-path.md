---
description: "Make run_ledger's change attribution skip reader and check rows and credit a multi-path writer row, so a family writer's pages never attribute to a finder."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-12T14:56:29Z
updated: 2026-12-15T02:47:56Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Attribute a changed path to its real writer row

## Goal

`run.json` attributes each changed path to the roster row that wrote it: a reader or check row never takes a write, and a writer row that owns several paths, such as a family writer dispatched with no single `--target`, takes the changes on every path its return examined.

## Context

- `attribution_for` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` returns the first roster row whose `path` matches the changed file and falls back to `orchestrator`. In the 2026-12-12 Claude run of `family_job_post_write_check`, one `writer:find-alpha-findings-0` row routed to `notes_repairer` changed all five notes pages, and `run.json` attributed every change to the read-only `find:<name>` rows that shared those paths.
- The eval's grader now credits the family writer through its ledger `examined` and `own_authority` records (`tests/agent_spinner/evals/grade.sh`, `family_changes_attributed_to_writer`), so this task fixes the attribution at its source. The triage is recorded in `tests/agent_spinner/results/claude-suite-2026-12-05.md` under `## Triage, 2026-12-12`.

## Approach

1. Rewrite `attribution_for` so it considers only writing rows and skips reader and check rows. For attribution a writing row is one whose `kind` is `writer`, `write`, `produce`, or `repair`, or whose `role` is `produce`, `write`, `writer`, or `repair`; keep that set local to `attribution_for`, so `row_is_writer` and its other call sites keep their current meaning.
2. When no writing row carries the path, credit an accepted writing row whose accepted return lists the path in `examined` or carries an `own_authority` record whose `page` field names the path; keep `orchestrator` as the fallback when none does. Document `page` as the `own_authority` entry field that names the page in `references/run-protocol.md` `### Return contract`, beside the other return keys.
3. Add `tests/agent_spinner/script_tests/ledger_run.sh` cases for both rules.

## Acceptance

- A `ledger_run.sh` case that registers the reader row before the writer row on the same changed path and carries a `check:<slug>` row that `diff --add-checks` created on that same path asserts the check row's roster `kind` is `check` and that a second `run_ledger.py diff` over the unchanged baseline, taken after `--add-checks` appended the check row, attributes the change to the writer row.
- A `ledger_run.sh` case whose only row carrying a changed path is a `check:<slug>` row that `diff --add-checks` created reports that path's change as `orchestrator` in a second `run_ledger.py diff` over the unchanged baseline, taken after `--add-checks` appended the check row.
- A `ledger_run.sh` case with one family writer row and no `--target`, whose return examines three pages, attributes each page's change to that row; a page the return neither examined nor named in an `own_authority` `page` stays `orchestrator`.
- A `ledger_run.sh` case with one family writer row and no `--target`, whose accepted return examines two pages and carries one `own_authority` entry whose `page` names a third page absent from `examined`, attributes that third page's change to the writer row, while a fourth changed page the return neither examined nor named stays `orchestrator`.
- A `ledger_run.sh` case with a `repair:` row as the only row at a changed path attributes the change to that repair row.
- `bash tests/agent_spinner/run_all.sh` passes.
