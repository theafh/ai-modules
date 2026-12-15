---
description: "Open a user gate when dispose --narrowing retires or drops a check row, so close refuses until the user answers a narrowing that removes a mandated check."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-15T10:18:25Z
updated: 2026-12-15T10:18:25Z
status: open
reported-by: Andreas Hoffmann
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

1. In `cmd_dispose`, classify a narrowing as check-removing when any `--rows` label names a roster row whose kind is `check` or whose label starts with `check:`, or when any `--drops` label names a roster row whose kind is `check` or whose label starts with `check:`. Compute this before writing any record, and open exactly one `user_gate` record for the call when it is check-removing.
2. Give the gate a deterministic unique id (for example the next `narrowing:<n>` id over existing narrowing gates), store that id on the narrowing record as `gate`, and put the narrowing text, dropped row labels, and dropped label count in the gate's `question`. Append the gate before the narrowing/dropped records so the ledger shows the gate opening with the narrowing. The existing `dispose --gate ID --answered TEXT` path answers it, and close condition 6 refuses the unanswered gate on both `close` and `close --stopped`.
3. Keep narrowings that remove no check gate-free: a narrowing over only non-check rows, a narrowing with an empty `--drops` and no `--rows`, and a narrowing recorded internally by `init` for a non-repository working root open no gate.
4. Document the automatic gate and its answer command in `references/run-protocol.md` `### dispose`, under the existing `--narrowing`/`--drops`/`--rows` entry, and name in `### close` condition 6 that a check-removing narrowing's gate is answered the same way.
5. Update existing scenarios in `tests/agent_spinner/script_tests/ledger_run.sh` that drop check rows and then expect `close` or `close --stopped` to succeed, including the tally check-count scenarios that drop check rows to test `checks 0`, so each asserts the open gate refusal and then answers the gate before the close assertion. Add scenarios for a `--drops` narrowing naming a classified check row, a non-check narrowing opening no gate, and an unanswered gate still refusing `close --stopped`.

**Out of scope:**

- Changing what a stopped run's path-level `stopped` records mean for a changed path the stop left unchecked.

## Acceptance

- In a staged run with pending `check:a.txt` and `check:b.txt` rows, `dispose --narrowing 'grouped verifier' --rows check:a.txt,check:b.txt` records one open `user_gate` whose question names the narrowing text and both labels, and the narrowing record carries that gate id; `close` exits non-zero with condition 6 naming the gate, and `close --stopped` exits non-zero with the same open gate.
- After `dispose --gate <gate-id> --answered 'approved grouped verifier'`, `close --stopped` exits 0 and prints the answered narrowing.
- A narrowing whose `--drops` names a check row closed by `accept --classify` opens the same user gate, and an unanswered gate keeps close refusing until it is answered.
- A narrowing that drops only a non-check row, and a narrowing with no `--rows` and empty `--drops`, record no `user_gate` and close as before; the internal non-repository narrowing at `init` opens no gate.
- `references/run-protocol.md` `### dispose` documents that a check-removing narrowing opens a user gate and that `dispose --gate ID --answered TEXT` answers it, and `### close` condition 6 names the same answer path.
- The updated and new scenarios in `tests/agent_spinner/script_tests/ledger_run.sh` pass under `bash tests/agent_spinner/script_tests/ledger_run.sh`, and `bash tests/agent_spinner/run_all.sh` passes.
