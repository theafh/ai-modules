---
description: "Record agent_spinner snapshot timestamps and refuse an examined receipt whose input copy was snapshotted after the row was dispatched."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-27T23:14:17Z
status: open
reported-by: "Andreas Hoffmann"
---

# Reject snapshots taken after a helper was dispatched

## Goal

`snapshot` records when each copy was made, and `accept` refuses an examined receipt whose recorded input version was snapshotted after the row's `dispatched_at`, so a recorded copy proves what the helper could have read when it ran.

## Context

- `cmd_snapshot` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` stores only `{"base": bool, "paths": [...]}` under `run["snapshots"][label]` and appends no ledger record carrying a time.
- `validate_return` resolves an examined path with `recorded_input_path`, which checks only file existence; no snapshot time is compared with `dispatched_at` or the return time.
- In `ses_agent_spinner_daily_review_0400`, a session snapshotted extra files after its helpers had already returned and then accepted receipts taken from them.
- Repository source and the deployed copy agree.

## Approach

1. In `cmd_snapshot`, record an ISO 8601 UTC timestamp with each snapshot entry under `run["snapshots"][label]` (and append a ledger event carrying the same time), keeping the existing `base` and `paths` fields. Coordinate with [the brief input materialization task](agent-spinner_brief-materialize-and-render-inputs.md) and [the snapshot outside-root task](agent-spinner_snapshot-outside-root.md): all three edit `cmd_snapshot` in `run_ledger.py` and its `ledger_run.sh` scenarios, so keep each other's copy, refusal, and timestamp behavior.
2. In `validate_return`, for each examined path resolved to a snapshot copy, compare the recorded snapshot time with the row's `dispatched_at`; refuse a copy recorded after dispatch with a named error identifying the path and the ordering violation. Leave baseline copies recorded by `brief --target` before dispatch accepted.
3. Update `references/run-protocol.md` `### snapshot` and `### accept` to state that a row's input snapshot must be made before dispatch and that a later snapshot is refused at accept.
4. Add `ledger_run.sh` scenarios: a snapshot taken before dispatch followed by an accepted return succeeds; a snapshot taken after dispatch and before `accept` is refused with the ordering error, and the scenario fails against the pre-fix acceptance.

## Acceptance

- A `ledger_run.sh` scenario dispatches a reader row, runs `snapshot` afterwards, then returns a receipt quoting the copied file and asserts `accept` exits non-zero naming the post-dispatch snapshot; the scenario fails against the pre-fix code.
- A scenario that snapshots before dispatch and accepts the return exits 0.
- `run.json` records the snapshot timestamp for the label, and `references/run-protocol.md` `### snapshot` states the before-dispatch requirement.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
