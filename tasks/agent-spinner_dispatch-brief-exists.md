---
description: "Make agent_spinner dispatch refuse a non-probe row whose brief file is missing or whose brief_hash is empty."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-27T23:14:17Z
status: open
reported-by: "Andreas Hoffmann"
---

# Refuse dispatch without a rendered brief

## Goal

`dispatch` refuses a non-probe row whose brief file `briefs/<label>.txt` is absent or whose `brief_hash` is empty, before changing the row state or incrementing `attempts`, so no row is dispatched against a brief that was never rendered.

## Context

- `cmd_dispatch` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` checks STOP, probe-run presence, terminal state, attempt cap, writer wave and gate conditions, and prior repair/recheck records, but never checks `briefs/<label>.txt` or the row's `brief_hash`.
- `cmd_brief` writes the brief and records `brief_hash`; `init_probe` writes probe briefs and their hashes. Nothing on the dispatch path requires either to exist.
- In `ses_agent_spinner_daily_review_0400`, a session dispatched a row whose brief was missing and then hit `File not found`.
- `references/run-protocol.md` `### dispatch` states every row's pass begins with its `dispatch` record but names no brief-presence prerequisite.
- Repository source and the deployed copy agree.

## Approach

1. In `cmd_dispatch`, for a row whose `phase` is not `probe` (or whose `kind` is not probe), refuse when `led.path("briefs", "%s.txt" % args.label)` is not a file or `row.get("brief_hash")` is empty, dying with a named error that the brief is missing or unhashed and leaving the roster and ledger unchanged.
2. Keep probe rows admissible on their existing `init --probe` brief and hash path, and keep the dispatch refusals for terminal rows, attempt cap, owned targets, wave size, and open gates unchanged. Coordinate with [the dispatch order and helper-id task](agent-spinner_dispatch-order-helper-id.md): both edit `cmd_dispatch` in `run_ledger.py` and its `ledger_run.sh` scenarios, so keep each other's brief-presence refusal and dispatched-row attach branch.
3. Update `references/run-protocol.md` `### dispatch` and `references/run-protocol.md` `### brief` to state that dispatch refuses a non-probe row without a rendered, hashed brief.
4. Add `ledger_run.sh` scenarios: dispatching a pending non-probe row with no brief exits non-zero, leaves `attempts` at 0 and state `pending`; dispatching after `brief` succeeds; the refusal scenario fails against the pre-fix code.

## Acceptance

- A `ledger_run.sh` scenario dispatches a pending non-probe row with no brief file and asserts a non-zero exit naming the missing brief, with `roster.tsv` unchanged (`state` still `pending`, `attempts` 0) and no dispatch record appended; the scenario fails against the pre-fix code.
- A row with a rendered brief and non-empty `brief_hash` dispatches successfully, and a probe row created by `init --probe` still dispatches.
- `references/run-protocol.md` `### dispatch` states the brief-existence and hash prerequisite.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
