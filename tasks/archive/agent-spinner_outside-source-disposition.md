---
description: "Add an outside-source path disposition so diff attributes external changes to outside source and close condition 5 can dispose a stray path the run did not write."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-15T10:18:25Z
updated: 2026-12-15T23:17:44Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Add an outside-source disposition for a path the run did not write

## Goal

A run records a path it did not write as outside source through `dispose --path PATH --outside-source REASON`. A subsequent `diff` attributes that path to `outside source` when no writing row owns it, `close` condition 3 accepts the outside-source disposition as covering the changed path, and `close` condition 5 accepts it as disposing a stray path; the status stray paths block omits the disposed path. A path with no disposition still refuses under condition 5, and a writing row's attribution still wins over an outside-source record on its path.

## Context

- `references/checks.md` C1 step 1 says `diff` measures every path's net change and `attributes each change to a writer row, the orchestrator, or an outside source`.
- `attribution_for` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` returns only a matching writing row's label or the literal `orchestrator`; no code path returns an outside-source attribution.
- `stray_entries` and `close_open_items` condition 5 report any working-root path outside the recorded changes and baseline as `condition 5: tree guard sees <path> with no disposition`. `cmd_dispose` accepts `--path` only with `--routed GATE` for an owned target, or with `--open-fork` to attach a path to a fork record; neither clears a stray path, because `stray_entries` reads only recorded changes and the baseline status.
- Staged against the current ledger: a modified tracked path not named by any writing row is attributed `orchestrator` by `diff`; an untracked `stray.txt` refuses `close --stopped` under condition 5; `dispose --path stray.txt --outside-source` is rejected as an unknown argument, `dispose --path stray.txt --routed outside` is rejected because the path is no owned target, and `dispose --open-fork f --path stray.txt --issue x --question y` records a fork but leaves condition 5 refusing `stray.txt`. The prior weekly review recorded this gap as still open on 2026-12-05 and it reproduces on version 1.1.20.

## Approach

1. Extend `dispose` with `--outside-source REASON`, valid only with `--path PATH` and a non-empty reason. Record a `disposition` record carrying `type: disposition`, `target: rel`, `path: rel`, `disposition: outside_source`, and `reason: REASON`, where `rel` is the normalised path. Refuse `--outside-source` without `--path` or with an empty reason, and keep it mutually exclusive with `--routed` and `--open-fork` on the same call so one call records one kind of path disposition.
2. Teach `attribution_for` to return `outside source` when the path has an outside-source disposition record and no writing row owns it; a matching writing row keeps its label. Teach `change_covered` to return true for a change whose path has an outside-source disposition record and no writing row owns it, beside the existing path-level `stopped` record branch; a writing-row path still requires its accepted check or gate to close condition 3. Teach `stray_entries` to treat a path with an outside-source disposition record as known, so both `status` and close condition 5 stop reporting it; leave a path with no such record refusing condition 5 as today. Teach `diff --add-checks` to skip a change whose path has an outside-source disposition record and no writing row owns it, so no `check:<slug>` roster row or `check` record is created for a path the run did not write and close condition 1 never waits on a checker with no producer return; a writing-row path keeps its `check:<slug>` row as today.
3. Document `--path PATH --outside-source REASON` in `references/run-protocol.md` `### dispose`, name `outside source` among the attribution values in `### diff`, and state in `### close` condition 3 and condition 5 that an outside-source path disposition covers the path. Keep `references/checks.md` C1 step 1's existing outside-source wording as the canonical doctrine. Also state in `references/checks.md` C1 step 2 that a changed path carrying an outside-source disposition and no writing-row owner gets no check row, so the procedure matches `--add-checks`.
4. Add scenarios to `tests/agent_spinner/script_tests/ledger_run.sh`: a changed path with no writing row attributes `orchestrator` before the disposition and `outside source` after it, and closes once the disposition is recorded; a writing-row path keeps its writer attribution even with an outside-source disposition record; a stray untracked path still refuses condition 5 without a disposition and closes after `dispose --path PATH --outside-source REASON` while `status` stops listing it; and the refusal cases for missing `--path`, empty reason, and `--routed` combined with `--outside-source`.

**Out of scope:**

- Attributing HEAD or stash movement to an outside source; this task covers a changed or stray path.
- Auto-detecting outside-source writes; the orchestrator records the disposition with its reason.

## Acceptance

- In a staged run where `c.txt` changes and no writing row names it, `diff` records `attribution: orchestrator`; after `dispose --path c.txt --outside-source 'concurrent edit'` and a second `diff`, `run.json` records `attribution: outside source` for `c.txt`, and close exits 0 with the change covered.
- In a staged run where a writing row names `a.txt`, an outside-source disposition on `a.txt` leaves `attribution` equal to that writing row's label.
- In a staged run where a writing row names `a.txt`, `dispose --path a.txt --outside-source 'external process'` followed by `diff --add-checks` still writes the `check:a.txt` row to `roster.tsv` and a `check` record for `a.txt` to `ledger.jsonl`, and `close --stopped` still refuses under condition 3 naming `a.txt` until that check is accepted.
- In a staged run with untracked `stray.txt`, `close --stopped` refuses with `condition 5: tree guard sees stray.txt with no disposition` before any disposition; after `dispose --path stray.txt --outside-source 'external process'`, `status`'s stray paths block omits `stray.txt` and `close --stopped` exits 0 with no condition 5 entry for it.
- `dispose --outside-source reason` without `--path`, `dispose --path c.txt --outside-source ''`, and `dispose --path c.txt --outside-source reason --routed gate` each exit non-zero and write no disposition record.
- `references/run-protocol.md` `### dispose` documents `--path PATH --outside-source REASON`, `### diff` names `outside source` as an attribution value, and `### close` condition 3 and condition 5 name the outside-source path disposition; `bash tests/agent_spinner/script_tests/ledger_run.sh` passes with the new scenarios.
- In a staged run where `c.txt` changes and no writing row names it, `dispose --path c.txt --outside-source 'concurrent edit'` followed by `diff --add-checks` writes no `check:c.txt` row to `roster.tsv`, records `checks: []` for `c.txt` in `run.json`, adds no `check` record for `c.txt` to `ledger.jsonl`, and leaves `close --stopped` exiting 0 with no condition 1 entry for that path; `diff --add-checks` on an undisposed changed path still adds its `check:<slug>` row.
