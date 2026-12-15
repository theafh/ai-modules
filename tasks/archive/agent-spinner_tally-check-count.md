---
description: "Make the agent_spinner tally block's checks line count the check rows that were accepted, so a run that dropped every check row reports checks 0 instead of the number of rows it created."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-13T17:04:06Z
updated: 2026-12-15T01:25:21Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Count only accepted checks in the tally block

## Goal

The `checks N` line of the tally block states how many check rows ran and were accepted. A run that creates check rows and then drops them reports `checks 0` beside its `dropped` count. Today the line counts every `check` record `diff --add-checks` ever appended, so a run that dropped all of its check rows still reports the full number, and the tally block is the one coverage statement `close --stopped` writes into `report.md` on its own.

## Context

- `cmd_diff` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` appends one record per new check row with `led.append({"type": "check", "label": label, "path": rel, "state": "open"})`. The ledger is append-only, so that record's `state` stays `open` whatever happens to the row.
- `tally_block` selects `checks = [rec for rec in records if rec.get("type") == "check"]` and prints `"checks %d" % len(checks)`.
- A check row leaves the count of checks made in three ways, and the tally reads none of them: `dispose --narrowing TEXT --rows LABELS` sets the row to `dropped`, `close --stopped` settles a `pending` row to `dropped` through `settle_stopped`, and `accept --classify` closes the row as accepted free text, which `change_covered` already treats as "a sampled-out check, not a check made".
- `change_covered` joins a change's check labels through `led.row_or_none(label)`, the lookup the tally reuses. Its predicate is not the tally's: it keeps a classify-closed label that a narrowing names (`if label in classified and label not in narrowed: continue`), and this task does not adopt that carve-out.
- Reproduced on 2026-12-13 against the current ledger in a scratch repository: two changed paths, `diff --add-checks`, `dispose --narrowing ... --rows check:a.txt,check:b.txt`, then `close --stopped` exits 0 and prints `dropped 3` and `checks 2`, while `roster.tsv` shows both check rows `dropped`. A recorded sweep closed the same way with every one of its per-path check rows dropped and its `report.md` reading the full number on the `checks` line.

## Approach

1. In `tally_block`, count a `check` record only when the roster row its `label` names has state `accepted` and that label is outside `classified_labels(led)`. Join through `led.row_or_none(label)`. No narrowing carve-out enters the count.
2. Leave the `check` record as `diff --add-checks` writes it. The roster row carries the state, and the tally reads it at print time, which covers all three ways a row leaves the count.
3. Add a scenario to `tests/agent_spinner/script_tests/ledger_run.sh` that stages the reproduction above and reads the tally block from the `close --stopped` output and from `report.md`, plus one scenario in which a check row is accepted through a valid checker return and counts.

**Out of scope:** a mode that records one check row over several changed paths, since this task changes how existing check rows are counted and adds no new row shape.

## Acceptance

- In a staged run where every check row `diff --add-checks` created is dropped by `dispose --narrowing ... --rows`, `close --stopped` prints `checks 0`, and the tally block in `.agent_spinner/report.md` carries `checks 0`.
- In a staged run where a `pending` check row is settled by `close --stopped` alone, with no narrowing, the tally block carries `checks 0`.
- In a staged run where one check row is accepted from a valid checker return and a second is dropped, the tally block carries `checks 1`.
- In a staged run where a check row is closed by `accept --classify`, that row adds nothing to the `checks` line.
- `tally_block` no longer contains the expression `"checks %d" % len(checks)` over the unfiltered `check` record list; one counting expression remains.
- The new scenarios run under `bash tests/agent_spinner/script_tests/ledger_run.sh`, which reports `0 failed` and exits 0.
