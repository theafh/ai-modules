---
description: "Record agent_spinner snapshot timestamps and refuse an examined receipt whose input copy was snapshotted after the row was dispatched."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-29T06:42:49Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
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
2. In `validate_return`, for each examined path that `snapshot` recorded — the label carries a `run["snapshots"][label]` entry whose `paths` field names the examined path — compare that entry's recorded snapshot time with the row's `dispatched_at` when the row carries one, and refuse a copy whose snapshot time is strictly later than `dispatched_at` with a named error identifying the path and the ordering violation (an equal or earlier snapshot time is accepted). When the row has no `dispatched_at` record, accept the snapshot copy unchanged, matching P4's pending-row acceptance. Leave baseline copies recorded by `brief --target` before dispatch accepted; apply the check only to paths listed in `run["snapshots"][label]`, so reader `brief --target` copies under `snapshots/inputs/<label>/<target>`, non-reader copies under `baseline/inputs/<label>/<target>`, and brief-materialized copies stay accepted without a recorded time. Both times carry sub-second precision — a UTC ISO 8601 timestamp that keeps microseconds, written to the snapshot entry by `cmd_snapshot` and to `row["dispatched_at"]` by `cmd_dispatch` — so a `dispatch` and a `snapshot` run back-to-back in the same wall-clock second still order deterministically instead of depending on when the second boundary falls. Keep the `--own-session` audit window that reads `dispatched_at` consistent with that precision: `row_window` truncates both its window bounds to whole seconds (`replace(microsecond=0)`) before `audit_helper_log` compares each log record's timestamp against them, because the shipped log-format timestamps and `returned_at` stay second-granular, so the microsecond-precise `dispatched_at` never places the lower bound past a same-second `returned_at` or log record.
3. Update `references/run-protocol.md` `` ### `snapshot` `` and `` ### `accept` `` to state that a row's input snapshot must be made before dispatch and that a later snapshot is refused at accept, and add a bullet for that post-dispatch refusal to the enumerated rejection list in `## P3, return files and the acceptance gate` (the list under "`accept` applies every rejection rule below"), so the protocol's complete set of accept refusals names the new rule; coordinate with [the accept absolute path task](../agent-spinner_accept-absolute-path-live.md), which also adds a bullet to that same P3 list, so each adds its bullet without dropping the other's. Coordinate also with [the dispatch brief-exists task](../agent-spinner_dispatch-brief-exists.md) and [the dispatch order helper-id task](../agent-spinner_dispatch-order-helper-id.md), which also edit `cmd_dispatch` and its scenarios, so keep each other's guards and timestamp behavior.
4. Add `ledger_run.sh` scenarios: a snapshot taken before dispatch followed by an accepted return succeeds; a snapshot taken after dispatch and before `accept` is refused with the ordering error, and the scenario fails against the pre-fix acceptance. Update the existing `family-examined` and `family-own-authority` scenarios in `ledger_run.sh` to run `snapshot writer:family ...` before `dispatch writer:family`, so their examined snapshots remain accepted and their attribution assertions still hold.

## Acceptance

- A `ledger_run.sh` scenario dispatches a reader row, runs `snapshot` afterwards, then returns a receipt quoting the copied file and asserts `accept` exits non-zero naming the post-dispatch snapshot; the scenario runs `dispatch` and `snapshot` back-to-back with no sleep between them and asserts `run.json` records the snapshot timestamp for the label with a fractional-second component; the scenario fails against the pre-fix code.
- A scenario that snapshots before dispatch and accepts the return exits 0.
- The existing `ledger_run.sh` plain-`--stdin` case and `scenario_reader_two_inputs` scenario accept a receipt quoting a reader `brief --target` copy that no `snapshot` call recorded, proving brief-written copies with no recorded snapshot time stay accepted.
- A `ledger_run.sh` scenario snapshots a pending row that was never dispatched and accepts a return quoting the copied file, asserting `accept` exits 0.
- `run.json` records the snapshot timestamp for the label with a fractional-second component, and `references/run-protocol.md` `` ### `snapshot` `` and `` ### `accept` `` state the before-dispatch requirement and the post-dispatch refusal, with the P3 rejection list carrying a bullet for the post-dispatch snapshot refusal.
- The `family-examined` and `family-own-authority` scenarios in `ledger_run.sh` snapshot `writer:family` before dispatch and still pass under the new refusal.
- The existing `inline-floor-blind` own-session scenario in `ledger_run.sh` still records `full_reads == ["a.txt"]` after dispatch, return, and a `--own-session` audit, proving a microsecond-precise `dispatched_at` leaves the audit window's tool evidence intact.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
