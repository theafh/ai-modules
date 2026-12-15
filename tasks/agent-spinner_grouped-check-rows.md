---
description: "Let diff --add-checks record one grouped check row over a homogeneous class of changed paths, so a bulk sweep keeps its checks in the ledger instead of dropping per-path rows."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-15T10:18:25Z
updated: 2026-12-15T10:18:25Z
status: open
reported-by: Andreas Hoffmann
---

# Record one grouped check row for a homogeneous class of changed paths

## Goal

`diff --add-checks` accepts repeatable `--group NAME=PATH[,PATH...]` definitions and creates one check row per named group, carrying every covered path on its check record and attaching that row's label to each covered path's change. A bulk sweep of homogeneous edits, such as one-sentence source-fidelity fixes across many pages, can then dispatch one grouped refute-by-default verifier over that class instead of creating one check row per path and retiring all of them through a narrowing. Every changed path outside a named group keeps its per-path `check:<slug>` row, and a grouped row's checker still reads each covered path's diff against the baseline.

## Context

- `SKILL.md` `<paired_refute_check>` sets the width as `one check per written file against the recorded baseline` and `one checker reads each file whose diff changes a claim`. `references/checks.md` C1 step 2 says `diff --add-checks` gives each changed path a check row, and `references/run-protocol.md` `### diff` documents `--add-checks` as adding one `check:<slug>` row per changed path.
- `cmd_diff` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` implements `--add-checks` by looping every non-angle-bracket change, slugifying its path, and creating a `check:<slug>` roster row plus a `{"type": "check", "label": label, "path": rel, "state": "open"}` record. No grouping option or multi-path check record exists.
- A recorded 2026-12-10 wiki source-fidelity sweep changed 72 pages, created 72 per-path check rows, and retired all 72 in one narrowing whose text said `one grouped refute-by-default verifier pass covered each changed path; per-path check rows retired`, while three grouped verifier rows ran. The ledger had no row shape that could represent the grouped verifiers' coverage, so the only recorded path was dropped rows.
- `change_covered` already accepts a changed path whose `change["checks"]` list names an accepted check row, so a grouped row attached to every covered change can satisfy close condition 3. `tally_block` counts a check record once when its roster row is accepted and unclassified, which makes one grouped check count as one check. `settle_stopped` derives `dropped_check` from rows whose label starts with `check:` and whose single `path` matches; it needs to read grouped check records' covered paths as well.
- The per-file width default remains correct for independent edits. Grouping applies only to a homogeneous class whose edits share one edit kind and one acceptance contract, and whose checker reads every covered path's diff in one pass.

## Approach

1. Extend the `diff` argument parser with repeatable `--group NAME=PATH[,PATH...]`, valid only with `--add-checks`. In `cmd_diff`, validate before writing anything: every named path is a current non-angle-bracket change in this diff, no path appears in two groups or twice in one group, each group name is non-empty, and `--group` without `--add-checks` is refused. Create one roster row labelled `check:<slugify(NAME)>` with kind `check`, role `check`, item `slugify(NAME)`, and an empty single `path`, and append one ledger `check` record carrying `paths` as the ordered covered-path list. Attach that label to every covered change's `checks` list and create no per-path `check:<slug>` row for a grouped path. Every changed path outside the groups keeps its existing per-path row and record.
2. Make `diff --add-checks` idempotent over grouped rows: when a grouped check row already exists for a covered path, re-attach its label instead of creating a per-path row, and keep `settle_stopped`'s `dropped_check` list naming the grouped label for each covered path its record names.
3. Keep `change_covered` and `tally_block` using the attached label and the accepted roster row; confirm one accepted grouped row covers every path its record names and prints `checks 1` in the tally, while an unaccepted grouped row covers none of them.
4. Update the doctrine in place. In `SKILL.md` `<paired_refute_check>`, keep the per-file default and add the grouped homogeneous-class width whose checker reads every covered path's diff against the baseline. State the same rule in `references/checks.md` C1 step 2 and C8, and document `--group` and the multi-path check record in `references/run-protocol.md` `### diff` and `### close` condition 3 where it names accepted checks. In `references/role-prompts.md` `## Checking pass`, require a grouped checker to examine every covered path.
5. Add a scenario to `tests/agent_spinner/script_tests/ledger_run.sh` that stages a repository with three changed paths, creates a group over two of them, checks the roster, ledger record, and change mappings, accepts a valid grouped return, and runs close to a clean exit with `checks 1` in the tally; add refusal cases for an unknown path, a path repeated across groups, and `--group` without `--add-checks`.

**Out of scope:**

- Requiring a user gate when a narrowing drops check rows. The grouped row shape is independent of that enforcement.

## Acceptance

- In a staged repository with changed paths `a.txt`, `b.txt`, and `c.txt`, `diff --add-checks --group pair=a.txt,b.txt` creates exactly one roster row labelled `check:pair` with kind `check`, one ledger `check` record whose `paths` list is `["a.txt", "b.txt"]`, and no `check:a.txt` or `check:b.txt` row; `c.txt` still gets its per-path `check:c.txt` row; the `changes` entries for `a.txt` and `b.txt` both name `check:pair` in their `checks` list.
- After a valid return for `check:pair` is accepted and the other close conditions are satisfied, `close` exits 0 and the tally prints `checks 1`; the accepted grouped row covers both `a.txt` and `b.txt` under condition 3.
- `diff --add-checks --group pair=a.txt,missing.txt`, a path named in two groups, and `diff --group pair=a.txt` without `--add-checks` each exit non-zero and leave the roster, ledger, and `run.json` changes unchanged.
- `SKILL.md` `<paired_refute_check>` replaces the sentence `one check per written file against the recorded baseline: gates clear pointer-only hunks, and one checker reads each file whose diff changes a claim.` with wording that keeps the per-file default, names the grouped homogeneous-class exception, and requires the grouped checker to read every covered path's diff. `references/checks.md` C1 step 2 and C8 and `references/run-protocol.md` `### diff` carry the same grouped-row rule, and `references/role-prompts.md` `## Checking pass` requires every covered path examined.
- `bash tests/agent_spinner/script_tests/ledger_run.sh` passes with the new grouped-row scenario and refusal cases, and `bash tests/agent_spinner/run_all.sh` passes.
