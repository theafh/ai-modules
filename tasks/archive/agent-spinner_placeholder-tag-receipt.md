---
description: "Stop agent_spinner's placeholder guard from rejecting a verbatim HTML-tag receipt, accepting it as a real examined receipt when it matches the recorded input."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-25T13:05:57Z
updated: 2026-12-29T07:40:05Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Accept a verbatim HTML-tag receipt in the agent_spinner ledger

## Goal

`is_placeholder` no longer rejects a verbatim HTML-tag line as a placeholder, so a helper can return a `<div ...>` line from the recorded input as its `examined` receipt and `accept` accepts it when the line appears in the recorded input version.

## Context

- `is_placeholder` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` returns True on `if re.match(r"^<[^>]+>$", text): return True`, treating any single angle-bracketed string as a placeholder. `validate_return` calls it for each `examined` receipt before checking that the receipt appears in the recorded input version.
- In the review session `ses_agent_spinner_daily_review_0400`, the orchestrator in `ses_d6fd84c00ffdXWHnIQkswLJ3vd` rewrote `"receipt": "<div id=\"confirm-overlay\" ...>"` to `"receipt": "confirm-overlay"` before `accept reader:ui-robustness` and repeated the rewrite for `draft:structure-robustness` and `judge:impact-evidence`; a verbatim source line is exactly what C8 asks a receipt to be.
- [The archived init-probe-after-close task](agent-spinner_init-probe-after-close.md) narrowed substring placeholder markers to whole tokens (`todo`, `tbd`, `fixme`, `xxx`); it did not change the angle-bracket tag rule. Repository source and deployed copy agree (version `1.1.36`).

## Approach

1. In `is_placeholder`, replace the blanket `^<[^>]+>$` match with a rule that rejects an angle-bracketed string whose interior is a bare lowercase identifier with no whitespace or attributes (`<path>`, `<label>`) or is `...` (`<...>`), and accepts a verbatim HTML element carrying attributes or a closing form (such as `<div id="confirm-overlay">` or `</div>`). A bare `<div>` with no attributes falls on the rejected side of this rule; the Goal's `<div ...>` is the attribute-bearing line quoted in Context. Leave the tokenized `PLACEHOLDER_MARKERS` check unchanged in this task; the sibling `tasks/agent-spinner_quoted-placeholder-words.md` task lands after this one and replaces it with a marker-only word rule, so this task's change is the angle-bracket rule alone.
2. Add a `ledger_run.sh` scenario where a staged reader row's recorded input contains an HTML element line, a return's `examined` receipt quotes that line verbatim, and `accept` succeeds; add a negative control where a placeholder slot such as `<path>` is still rejected.

## Acceptance

- `bash tests/agent_spinner/script_tests/ledger_run.sh` passes a scenario whose recorded input contains `<div id="confirm-overlay">`, whose return quotes it as the `examined` receipt, and whose `accept` exits 0; the scenario also asserts that the pre-fix predicate `^<[^>]+>$` rejects that receipt, so the scenario carries its own proof that the pre-fix guard would have failed it.
- The same scenario keeps rejecting the placeholder slots `<path>` and `<label>` as an `examined` receipt with a refusal naming the placeholder reason (`examined receipt is a placeholder`), so the refusal is proven to come from the placeholder guard rather than the recorded-input check, and the fix narrows the angle-bracket guard rather than removing it.
- `bash tests/agent_spinner/run_all.sh` and `make lint` pass.
