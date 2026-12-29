---
description: "Normalize ANSI escape sequences when agent_spinner accept matches an examined receipt against the recorded input version."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-29T12:17:15Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Accept a visible receipt from ANSI-colored recorded text

## Goal

`accept` matches an examined receipt against the recorded input version after stripping ANSI CSI and OSC control sequences from both texts, so a helper quoting the visible text of a recorded line whose tokens carry escape codes is accepted, and the docs state ANSI CSI and OSC escape sequences may be omitted from a receipt.

## Context

- `validate_return` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` computes `needle = receipt.strip()` and checks `needle in recorded_text` with no ANSI normalization. `cmd_snapshot` copies raw bytes, so a recorded line with color resets between tokens cannot match its visible text.
- A substring that contains no escape sequence and sits outside the colored tokens still matches; the defect is a quoted span whose visible text is interrupted by ANSI codes.
- `references/checks.md` `## C8. Sweep residuals and classes, and check receipts.` step 4 requires one verbatim line as the receipt; no shipped text says ANSI CSI and OSC escape sequences may be omitted.
- In `ses_agent_spinner_daily_review_0400`, a read-only checker was rejected because its receipt omitted the ANSI escape codes from the line.
- Repository source and the deployed copy agree.

## Approach

1. Add a helper in `run_ledger.py` that strips ANSI CSI sequences and OSC sequences (for example `\x1b\[[0-9;?]*[ -/]*[@-~]` and `\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)`) from a string, and apply it to both `needle` and `recorded_text` before the substring check in `validate_return`. Normalize both sides as the settled path, so a receipt carrying the raw escape codes matches because its normalized form equals the visible text. Refuse a receipt whose normalized form contains no non-whitespace text, so an escape-only receipt such as `"\u001b[0m"` (which passes the raw `is_placeholder` check) is rejected instead of matching the empty string against every recorded text.
2. Rewrite in place the three passages that state the receipt requirement so they carry the omission allowance, naming `references/checks.md` `## C8. Sweep residuals and classes, and check receipts.` step 4 ("one verbatim line"), `references/role-prompts.md` `## Producing pass` ("the verbatim `receipt` line C8 requires for that path"), and the `examined` detail text in `render_return_block` (`run_ledger.py`, "`receipt` repeats a verbatim line from the recorded input version for `path`"). Extend the field list in the `references/run-protocol.md` `### Return contract` `examined` bullet (`path`, `how` (`full`, `searched`, or `unreachable`), and `receipt`), which carries no prior verbatim-line wording, with the same allowance. Every site then carries one consistent statement that a receipt may omit ANSI CSI and OSC escape sequences from a verbatim line. Coordinate with [the accept absolute path task](agent-spinner_accept-absolute-path-live.md), [the end-line and snapshot-paths task](../agent-spinner_end-line-and-snapshot-paths.md), and [the closing-block examined contract task](../agent-spinner_closing-block-examined-contract.md), which also edit the `### Return contract` `examined` bullet or `render_return_block`'s examined text; each rewrite keeps the others' rules and the END-line wording.
3. Add `ledger_run.sh` scenarios: a snapshot line contains ANSI CSI-colored tokens, a return quotes the visible text and is accepted (the scenario fails against the pre-fix raw comparison); a snapshot line carries an OSC sequence (for example a hyperlink or title sequence) around its visible text and a return quoting the visible text is accepted; a receipt quoting the raw escape sequences is still accepted; and a non-matching receipt is refused.

**Out of scope:** omitting terminal control characters other than ANSI CSI and OSC escape sequences from a receipt; the task strips and documents only the CSI and OSC classes.

## Acceptance

- A `ledger_run.sh` scenario snapshots a file whose line carries ANSI CSI codes between words, returns the visible text as the examined receipt, and asserts `accept` exits 0; the scenario fails against the pre-fix code.
- A `ledger_run.sh` scenario snapshots a file whose line carries an OSC sequence (for example a hyperlink or title sequence) around its visible text, returns the visible text as the examined receipt, and asserts `accept` exits 0.
- A receipt carrying the raw ANSI bytes still exits 0, and a receipt that does not match the visible line is refused.
- A `ledger_run.sh` scenario returns an escape-only examined receipt (for example `\u001b[0m`) and asserts `accept` refuses it.
- `references/checks.md` `## C8. Sweep residuals and classes, and check receipts.` step 4, `references/role-prompts.md` `## Producing pass`, and the `examined` detail in `render_return_block` state, with their prior verbatim-line wording rewritten in place rather than appended to, that ANSI CSI and OSC escape sequences may be omitted from a receipt, and the `references/run-protocol.md` `### Return contract` `examined` bullet carries the same allowance in its field list.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
