---
description: "Normalize ANSI escape sequences when agent_spinner accept matches an examined receipt against the recorded input version."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-27T16:00:52Z
status: open
reported-by: "Andreas Hoffmann"
---

# Accept a visible receipt from ANSI-colored recorded text

## Goal

`accept` matches an examined receipt against the recorded input version after stripping ANSI CSI and OSC control sequences from both texts, so a helper quoting the visible text of a recorded line whose tokens carry escape codes is accepted, and the docs state control characters may be omitted from a receipt.

## Context

- `validate_return` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` computes `needle = receipt.strip()` and checks `needle in recorded_text` with no ANSI normalization. `cmd_snapshot` copies raw bytes, so a recorded line with color resets between tokens cannot match its visible text.
- A substring that contains no escape sequence and sits outside the colored tokens still matches; the defect is a quoted span whose visible text is interrupted by ANSI codes.
- `references/checks.md` `## C8. Sweep residuals and classes, and check receipts.` step 4 requires one verbatim line as the receipt; no shipped text says control characters may be omitted.
- In `ses_agent_spinner_daily_review_0400`, a read-only checker was rejected because its receipt omitted the ANSI escape codes from the line.
- Repository source and the deployed copy agree.

## Approach

1. Add a helper in `run_ledger.py` that strips ANSI CSI sequences and OSC sequences (for example `\x1b\[[0-9;?]*[ -/]*[@-~]` and `\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)`) from a string, and apply it to both `needle` and `recorded_text` before the substring check in `validate_return`; keep the raw-text comparison as an accepted path or normalize both sides consistently so a receipt carrying raw codes still matches.
2. State in `references/checks.md` `## C8. Sweep residuals and classes, and check receipts.` and `references/run-protocol.md` Return contract `examined` that a receipt may omit terminal control characters from a verbatim line.
3. Add `ledger_run.sh` scenarios: a snapshot line contains ANSI-colored tokens, a return quotes the visible text and is accepted (the scenario fails against the pre-fix raw comparison), a receipt quoting the raw escape sequences is still accepted, and a non-matching receipt is refused.

## Acceptance

- A `ledger_run.sh` scenario snapshots a file whose line carries ANSI CSI codes between words, returns the visible text as the examined receipt, and asserts `accept` exits 0; the scenario fails against the pre-fix code.
- A receipt carrying the raw ANSI bytes still exits 0, and a receipt that does not match the visible line is refused.
- `references/checks.md` `## C8. Sweep residuals and classes, and check receipts.` and `references/run-protocol.md` state that control characters may be omitted from a receipt.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
