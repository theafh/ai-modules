---
description: "Make agent_spinner dispatch refuse a non-probe row whose brief file is missing or whose brief_hash is empty."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-29T18:06:09Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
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

1. In `cmd_dispatch`, treat a row as a probe row only when both `row.get("phase") == "probe"` and `row.get("kind") == "probe"` — the shape `init_probe` writes (`"phase": "probe"` and `"kind": "probe"` in `run_ledger.py`) and the only probe row `references/run-protocol.md` describes (`init --probe`). A row from `init --phase probe --unit <label>` carries `phase: probe` with `kind: writer`/`reader` (the `"kind": "writer" if role in ("produce", "write", "writer") else "reader"` assignment in `cmd_init`) and is therefore non-probe. For every non-probe row, refuse when `led.path("briefs", "%s.txt" % args.label)` is not a file or `row.get("brief_hash")` is empty, dying with a named error that the brief is missing or unhashed and leaving the roster and ledger unchanged.
2. Keep probe rows admissible on their existing `init --probe` brief and hash path, and keep the dispatch refusals for terminal rows, attempt cap, owned targets, wave size, and open gates unchanged. Coordinate with [the dispatch order and helper-id task](../agent-spinner_dispatch-order-helper-id.md): both edit `cmd_dispatch` in `run_ledger.py` and its `ledger_run.sh` scenarios, so keep each other's brief-presence refusal and dispatched-row attach branch.
3. Update `references/run-protocol.md` `### dispatch` and `references/run-protocol.md` `### brief` to state that dispatch refuses a non-probe row without a rendered, hashed brief.
4. Add `ledger_run.sh` scenarios: dispatching a pending non-probe row with no brief exits non-zero, leaves `attempts` at 0 and state `pending`; dispatching a pending non-probe row whose `briefs/<label>.txt` exists but whose `brief_hash` is empty exits non-zero naming the unhashed brief, leaves `attempts` at 0 and state `pending`, and appends no dispatch record; dispatching after `brief` succeeds; each refusal scenario fails against the pre-fix code. In the same change, brief every non-probe label before any scenario dispatches it, including the non-probe rows added by [the rows add units task](../agent-spinner_rows-add-units.md) and the dispatch-order task's new dispatch scenario, in every scenario of `tests/agent_spinner/script_tests/ledger_run.sh` and `tests/agent_spinner/script_tests/grade_cases.sh` that calls `dispatch` on a label with no prior `brief` for it: the `ledger_run.sh` scenarios `scenario_unreturned_redispatch`, `scenario_stopped_row_lists`, `scenario_stopped_settlement`, `scenario_stopped_report_tally`, `scenario_stopped_landed_write`, `scenario_tally_check_count`, and `scenario_grouped_checks`, and the `pause2-ledger` case in `grade_cases.sh`, which briefs `produce:three` before the injected post-pause `dispatch produce:three` so that dispatch still succeeds and the grader still fails `no dispatch record follows the pause request`. Each scenario keeps its own subject and assertions; only the missing `brief` is added before its `dispatch`.

## Acceptance

- A `ledger_run.sh` scenario dispatches a pending non-probe row — one whose `phase` and `kind` are not both `probe` — with no brief file and asserts a non-zero exit naming the missing brief, with `roster.tsv` unchanged (`state` still `pending`, `attempts` 0) and no dispatch record appended; the scenario fails against the pre-fix code. A second scenario dispatches a row with `phase: probe` and `kind: writer`/`reader` and no brief and asserts the same refusal, proving the probe exemption covers only the `phase: probe`, `kind: probe` row `init_probe` writes.
- A `ledger_run.sh` scenario dispatches a pending non-probe row whose `briefs/<label>.txt` exists but whose `brief_hash` is empty and asserts a non-zero exit naming the unhashed brief, with `roster.tsv` unchanged (`state` still `pending`, `attempts` 0) and no dispatch record appended; the scenario fails against the pre-fix code.
- A row with a rendered brief and non-empty `brief_hash` dispatches successfully, and a probe row created by `init --probe` still dispatches.
- `references/run-protocol.md` `### dispatch` states the brief-existence and hash prerequisite.
- `bash tests/agent_spinner/script_tests/ledger_run.sh` and `bash tests/agent_spinner/run_all.sh` pass, including the existing scenarios that dispatch a previously unbriefed label (`scenario_unreturned_redispatch`, `scenario_stopped_row_lists`, `scenario_stopped_settlement`, `scenario_stopped_report_tally`, `scenario_stopped_landed_write`, `scenario_tally_check_count`, `scenario_grouped_checks`), each now briefing its label before `dispatch`, and the `pause2-ledger` case in `grade_cases.sh` still fails the post-pause dispatch check, and `make lint` passes.
