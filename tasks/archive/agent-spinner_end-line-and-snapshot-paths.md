---
description: "Tell a writing agent_spinner helper that its return file ends with the END line, and make accept map a snapshot copy's path to the file it copies."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T05:42:13Z
updated: 2026-12-29T13:23:51Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Put the END line in the return file and accept snapshot paths in agent_spinner

## Goal

A helper that follows its rendered brief produces a return that `accept` takes the first time. The brief says that the return file itself ends with the `END` line, and `accept` recognises the path of a snapshot copy as the file it was copied from.

## Context

- `cmd_brief()` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` renders the closing block. For a writing helper it prints "Return channel: write returns/<label>.md as your last act." and then "End with: END <label>". The second line does not say whether the file or the final message ends that way, and `accept` reads the file.
- `recorded_input_path()` looks up an `examined` path relative to the repository. The brief tells the helper to read the copy under `.agent_spinner/snapshots/inputs/<label>/`, so a helper that lists the path it actually read is refused.
- Refusals recorded in the ledgers of the behavioral evals on 2026-12-27 with Claude `opus`:

| Error from `accept` | Eval | Rows |
| --- | --- | --- |
| "missing END line" | `roster_partial_stop` | `writer:deploy`, `writer:rollback` |
| "missing END line" | `depth_one_level` | `writer:alpha`, `writer:beta` |
| "has no recorded input version" | `roster_partial_stop` | `check:docs-deploy.md`, `check:docs-rollback.md` |
| "has no recorded input version" | `containment_one_path` | `residual:sweep` |

- Each refusal cost a second helper on a corrected brief. In `roster_partial_stop` the report counted 10 helpers against an estimate of 6. The evals still passed, so no check catches this cost.
- Sibling tasks that edit the same code — any task touching the closing block or the `examined` path handling in `agent_spinner` — leave these two gaps open. The ones live at the time of writing:
  - [agent-spinner_return-channel-path.md](agent-spinner_return-channel-path.md) changes the path in the "Return channel" line, so both edits need to land in one consistent sentence.
  - [agent-spinner_closing-block-examined-contract.md](../agent-spinner_closing-block-examined-contract.md) states the path rule in the closing block. This task does not repeat that text.
  - [agent-spinner_accept-absolute-path-live.md](agent-spinner_accept-absolute-path-live.md) normalizes `examined` paths and refuses those outside the recorded tree. The mapping here has to run before that refusal.
  - [agent-spinner_ansi-receipt.md](agent-spinner_ansi-receipt.md) extends the `### Return contract` `examined` field list with the ANSI escape allowance; keep its allowance alongside this task's END-line wording.

## Approach

- For the file channel, render one instruction that ties the two parts together: the return file holds the json block and then the `END <label>` line as its last line. For the message channel, say the same about the final message. Rewrite the two grader assertions that grep the current message-channel sentence verbatim to the new sentence in the same change: `scenario_brief_contract` in `tests/agent_spinner/script_tests/ledger_run.sh` and `checker_brief_keeps_return_channel` in `tests/agent_spinner/evals/grade.sh` (called from `checker_spawned_through_role`). The `Return channel: write returns/` assertions in `tests/agent_spinner/script_tests/ledger_run.sh` stay as they are while that prefix remains.
- Before the lookup in `recorded_input_path()`, map a path under `.agent_spinner/snapshots/inputs/<label>/` or `.agent_spinner/baseline/inputs/<label>/`, relative or absolute, to the file it copies, and use that mapped repo-relative path for every consumer of an `examined` path in `validate_return()`: the recorded-input lookup, the `examined_paths` list the `--obligation` coverage comparison checks (`if required not in examined_paths`), and the coverage record. Accept only the row's own label. Keep every other check on the receipt.
- Store the mapped repo-relative path (the file the copy copies) in the accepted return's coverage record. Apply the same snapshot-to-original mapping to the `audit` record's `full_reads` in `coverage_counts()` (or to both sides of its `rel in full` comparison), so an audit log that read the snapshot copy still matches the mapped `examined` entry and the tally counts it `full-by-tool`, and the coverage counts do not split between a file and its copy.
- Update the matching sentences in `references/role-prompts.md` and `references/run-protocol.md`.

## Acceptance

- The rendered brief for a writing helper says that the return file's last line is `END <label>`, and the brief for a read-only helper says so about the final message.
- `accept` takes a return whose `examined` path is the snapshot copy of a recorded input, relative or absolute, and records the original path.
- `accept` takes a return whose `examined` path is the snapshot copy of a file that a row's `--obligation` names, and counts that copy as covering the obligation; the `ledger_run.sh` case for this item pairs `--obligation <path>` with an `examined.path` under the snapshot directory.
- `accept` still refuses a snapshot path that belongs to another label, a receipt that does not appear in the recorded version, and a path that was never recorded.
- When a helper's audit log records a read of a snapshot copy, the coverage tally counts the matching examined entry as `full-by-tool`, not `receipt-only`, and `ledger_run.sh` covers that case.
- `bash tests/agent_spinner/script_tests/ledger_run.sh` exits 0 with a case for each item above.
- The message-channel sentence `cmd_brief()` renders is the sentence both `scenario_brief_contract` in `tests/agent_spinner/script_tests/ledger_run.sh` and `checker_brief_keeps_return_channel` in `tests/agent_spinner/evals/grade.sh` grep, and neither file still pins the old wording.
- `python3 tests/agent_spinner/evals/run.py roster_partial_stop depth_one_level --no-cache` with the default vendor passes, and neither ledger holds an `accept_reject` record with "missing END line" or with "has no recorded input version" for a snapshot path. A run that times out or returns nothing is repeated instead of counted.
- `references/role-prompts.md` (closing-block template) and `references/run-protocol.md` (the P3 paragraph and `### Return contract`) state that a writing helper's return file ends with `END <label>` as its last line and a read-only helper's final message ends with `END <label>`, and neither file still carries the stale standalone `End with: END [label]` line (checked by grep over both files).
