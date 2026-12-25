---
description: "Stop agent_spinner's placeholder guard from rejecting a verbatim HTML-tag receipt, accepting it as a real examined receipt when it matches the recorded input."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-25T13:05:57Z
updated: 2026-12-25T13:05:57Z
status: open
reported-by: "Andreas Hoffmann"
---

# Accept a verbatim HTML-tag receipt in the agent_spinner ledger

## Goal

`is_placeholder` no longer rejects a verbatim HTML-tag line as a placeholder, so a helper can return a `<div ...>` line from the recorded input as its `examined` receipt and `accept` accepts it when the line appears in the recorded input version.

## Context

- `is_placeholder` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` returns True on `if re.match(r"^<[^>]+>$", text): return True`, treating any single angle-bracketed string as a placeholder. `validate_return` calls it for each `examined` receipt before checking that the receipt appears in the recorded input version.
- In the review session `ses_agent_spinner_daily_review_0400`, the orchestrator in `ses_d6fd84c00ffdXWHnIQkswLJ3vd` rewrote `"receipt": "<div id=\"confirm-overlay\" ...>"` to `"receipt": "confirm-overlay"` before `accept reader:ui-robustness` and repeated the rewrite for `draft:structure-robustness` and `judge:impact-evidence`; a verbatim source line is exactly what C8 asks a receipt to be.
- [The archived init-probe-after-close task](archive/agent-spinner_init-probe-after-close.md) narrowed substring placeholder markers to whole tokens (`todo`, `tbd`, `fixme`, `xxx`); it did not change the angle-bracket tag rule. Repository source and deployed copy agree (version `1.1.36`).

## Approach

1. In `is_placeholder`, replace the blanket `^<[^>]+>$` match with a rule that rejects only obvious placeholder slots (for example `<path>`, `<label>`, `<TODO>`, `<...>`) and accepts a verbatim HTML element such as `<div id="confirm-overlay">`. Keep the tokenized `PLACEHOLDER_MARKERS` check unchanged.
2. Add a `ledger_run.sh` scenario where a staged reader row's recorded input contains an HTML element line, a return's `examined` receipt quotes that line verbatim, and `accept` succeeds; add a negative control where a placeholder slot such as `<path>` is still rejected.
3. Keep the deployed copy in sync through the normal deploy flow after the change.

## Acceptance

- `bash tests/agent_spinner/script_tests/ledger_run.sh` passes a scenario whose recorded input contains `<div id="confirm-overlay">`, whose return quotes it as the `examined` receipt, and whose `accept` exits 0; a test on the pre-fix `is_placeholder` fails that scenario.
- The same scenario keeps rejecting a placeholder slot (`<path>` or `<TODO>`) as an `examined` receipt, so the fix narrows the guard rather than removing it.
- `bash tests/agent_spinner/run_all.sh` and `make lint` pass, and the deployed skill copy matches the repository source.
