---
description: "Open a user gate when dispose --narrowing retires or drops a check row, so close refuses until the user answers a narrowing that removes a mandated check."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-15T10:18:25Z
updated: 2026-12-15T21:57:35Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Gate a narrowing that removes a check row

## Goal

When `dispose --narrowing` retires a check row through `--rows` or names a check label through `--drops`, the ledger records an open user gate for that narrowing and `close`, including `close --stopped`, refuses until the gate is answered with `dispose --gate ID --answered TEXT`. A narrowing that removes no check records no gate and closes as before. A run can no longer drop a mandated check silently and still exit 0.

## Context

- `SKILL.md` `<width>` says a declared shape binds and a mid-run switch is a ledger event naming the checks it drops, reported as a narrowing and put to the user when it removes a check. `<coverage_tradeoff>` says to proceed on the user's word where the narrowing removes a check the fuller shape would make.
- `cmd_dispose` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` validates `--rows` as pending roster rows and sets them to `dropped`, and records `--drops` on the narrowing record; neither path opens a user gate or checks whether the narrowing removes a check. `close_open_items` condition 6 already refuses any open `user_gate` through `led.open_gates()`, and `dispose --gate ID --answered TEXT` records `gate_answered`, so the enforcement point exists but nothing opens the gate.
- In a staged reproduction against the current ledger, `diff --add-checks` creates `check:a.txt` and `check:b.txt`, `dispose --narrowing 'grouped verifier replaced per-path checks' --rows check:a.txt,check:b.txt` exits 0, the ledger holds no `user_gate` or `gate_answered` record, and `close --stopped` exits 0 after settling both uncovered changed paths as stopped path records. A recorded 2026-12-10 wiki sweep likewise dropped all per-path check rows in one narrowing with no user-gate record.
- [The grouped check rows task](agent-spinner_grouped-check-rows.md) adds a check row over several covered paths; that row is still a check row and falls under this gate when a narrowing retires it or names its label in `--drops`.

## Approach

1. In `cmd_dispose`, classify a narrowing as check-removing when any `--rows` or `--drops` label names a roster row for which `row_is_checker(row)` holds (covering `kind` `check`/`checker`/`recheck` and `role` `check`/`checker`/`verify`/`verifier`, so `check:`, `verify:`, and `recheck:` labels all count). Compute this before writing any record, and open exactly one `user_gate` record for the call when it is check-removing.
2. Give the gate a deterministic unique id (for example the next `narrowing:<n>` id over every existing `user_gate` id, answered and open alike, so an id is never reused after its gate is answered), store that id on the narrowing record as `gate`, and put the narrowing text, dropped row labels, and dropped label count in the gate's `question`. Append the gate before the narrowing/dropped records so the ledger shows the gate opening with the narrowing. The existing `dispose --gate ID --answered TEXT` path answers it, and close condition 6 refuses the unanswered gate on both `close` and `close --stopped`.
3. Keep narrowings that remove no check gate-free: a narrowing over only non-check rows, a narrowing with an empty `--drops` and no `--rows`, and a narrowing recorded internally by `init` for a non-repository working root open no gate.
4. Document the automatic gate and its answer command in `references/run-protocol.md` `### dispose`, under the existing `--narrowing`/`--drops`/`--rows` entry, and name in `### close` condition 6 that a check-removing narrowing's gate is answered the same way. Rewrite in place the two recipe passages that describe a `--drops` narrowing as leaving `close` with no open row or as refusing only an omitted path: `references/recipes/multi-file-task.md` `<width>` ("so the sample is a recorded narrowing whose dropped labels the ledger checks and `close` finds no open row") and `references/recipes/prose-sweep.md` `<ledger_steps>` and `<width>` ("so the classification text closes the row while the `--drops` list is what makes each sampled-out path count as covered; `close` refuses a sampled-out path the list omits" and "so the sample is a recorded narrowing whose dropped labels the ledger checks rather than an open row"). Each rewritten passage names the user gate the narrowing opens and the `dispose --gate ID --answered TEXT` call that answers it before `close` or `close --stopped` passes, superseding the claim that the `--drops` narrowing leaves no open row or leaves `close` refusing only an omitted path.
5. Update existing scenarios in `tests/agent_spinner/script_tests/ledger_run.sh` that drop check rows and then expect a later ledger command to succeed, including the tally check-count scenarios that drop check rows to test `checks 0` and the `scenario_dispatch` scenario whose `dispose --narrowing 'sampled out; per-file gates cover it' --drops check:a.txt,check:b.txt` precedes its `dispatch produce:c` assertion (which refuses while a user gate is open), so each asserts the open gate refusal and then answers the gate with `dispose --gate ID --answered TEXT` before the dependent command. Add scenarios for a `--drops` narrowing naming a classified check row, a non-check narrowing opening no gate, and an unanswered gate still refusing `close --stopped`.

**Out of scope:**

- Changing what a stopped run's path-level `stopped` records mean for a changed path the stop left unchecked.

## Acceptance

- In a staged run with pending `check:a.txt` and `check:b.txt` rows, `dispose --narrowing 'grouped verifier' --rows check:a.txt,check:b.txt` records one open `user_gate` whose question names the narrowing text and both labels, and the narrowing record carries that gate id; `close` exits non-zero with condition 6 naming the gate, and `close --stopped` exits non-zero with the same open gate.
- After `dispose --gate <gate-id> --answered 'approved grouped verifier'`, `close --stopped` exits 0 and prints the answered narrowing.
- After a first check-removing narrowing's gate is answered with `dispose --gate <gate-id> --answered TEXT`, a second check-removing narrowing records a `user_gate` with a distinct id that `open_gates()` treats as open; `close` and `close --stopped` refuse with condition 6 naming the new gate until `dispose --gate <new-gate-id> --answered TEXT` answers it, and the first gate's answer does not mark the second answered.
- A narrowing whose `--drops` names a check row closed by `accept --classify` opens the same user gate, and an unanswered gate keeps close refusing until it is answered; a narrowing whose `--rows` or `--drops` names a checker row whose label does not start with `check:` (for example a `verify:<slug>` row created by `rows --phase verify --role verify`, or a `recheck:<slug>` row) opens the same user gate, and `close` and `close --stopped` refuse with condition 6 naming that gate until it is answered.
- A narrowing that drops only a non-check row, and a narrowing with no `--rows` and empty `--drops`, record no `user_gate` and close as before; the internal non-repository narrowing at `init` opens no gate.
- `references/run-protocol.md` `### dispose` documents that a check-removing narrowing opens a user gate and that `dispose --gate ID --answered TEXT` answers it, and `### close` condition 6 names the same answer path; the sampled-out passages in `references/recipes/multi-file-task.md` `<width>` and `references/recipes/prose-sweep.md` `<ledger_steps>` and `<width>` name that gate and its `dispose --gate ID --answered TEXT` answer and no longer state that a `--drops` narrowing leaves `close` with no open row or refuses only an omitted path.
- The updated and new scenarios in `tests/agent_spinner/script_tests/ledger_run.sh` pass under `bash tests/agent_spinner/script_tests/ledger_run.sh`, and `bash tests/agent_spinner/run_all.sh` passes; in `scenario_dispatch`, the `--drops check:a.txt,check:b.txt` narrowing opens a user gate, `dispatch produce:c` refuses with the open-gate message while it is unanswered, and after `dispose --gate <gate-id> --answered TEXT` the dispatch succeeds.
