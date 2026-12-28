---
description: "Tell a writing agent_spinner helper that its return file ends with the END line, and make accept map a snapshot copy's path to the file it copies."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T05:42:13Z
updated: 2026-12-28T05:22:03Z
status: open
reported-by: "Andreas Hoffmann"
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
- Three live tasks edit the same code and leave these two gaps open:
  - [agent-spinner_return-channel-path.md](agent-spinner_return-channel-path.md) changes the path in the "Return channel" line, so both edits need to land in one consistent sentence.
  - [agent-spinner_closing-block-examined-contract.md](agent-spinner_closing-block-examined-contract.md) states the path rule in the closing block. This task does not repeat that text.
  - [agent-spinner_accept-absolute-path-live.md](agent-spinner_accept-absolute-path-live.md) normalizes `examined` paths and refuses those outside the recorded tree. The mapping here has to run before that refusal.

## Approach

- For the file channel, render one instruction that ties the two parts together: the return file holds the json block and then the `END <label>` line as its last line. For the message channel, say the same about the final message.
- Before the lookup in `recorded_input_path()`, map a path under `.agent_spinner/snapshots/inputs/<label>/` or `.agent_spinner/baseline/inputs/<label>/`, relative or absolute, to the file it copies. Accept only the row's own label. Keep every other check on the receipt.
- Store the original path in the accepted return's coverage record, so the coverage counts do not split between a file and its copy.
- Update the matching sentences in `references/role-prompts.md` and `references/run-protocol.md`.

## Acceptance

- The rendered brief for a writing helper says that the return file's last line is `END <label>`, and the brief for a read-only helper says so about the final message.
- `accept` takes a return whose `examined` path is the snapshot copy of a recorded input, relative or absolute, and records the original path.
- `accept` still refuses a snapshot path that belongs to another label, a receipt that does not appear in the recorded version, and a path that was never recorded.
- `bash tests/agent_spinner/script_tests/ledger_run.sh` exits 0 with a case for each item above.
- `python3 tests/agent_spinner/evals/run.py roster_partial_stop depth_one_level --no-cache` with the default vendor passes, and neither ledger holds an `accept_reject` record with "missing END line" or with "has no recorded input version" for a snapshot path. A run that times out or returns nothing is repeated instead of counted.
