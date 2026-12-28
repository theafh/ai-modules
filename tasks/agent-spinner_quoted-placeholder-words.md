---
description: "Stop agent_spinner from refusing a return that quotes a source line containing TBD, TODO, FIXME, or an HTML comment; reject only a field that is nothing but a marker."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T10:31:35Z
updated: 2026-12-27T20:22:28Z
status: open
reported-by: "Andreas Hoffmann"
---

# Accept quoted source lines that contain a placeholder word in agent_spinner

## Goal

A helper can quote any line of a file as evidence, including a line that says "TBD" or "TODO". `accept` refuses a field only when the helper left the field itself unfilled.

## Context

- `is_placeholder()` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` splits a value into words and returns true when any word is in `PLACEHOLDER_MARKERS` (`todo`, `tbd`, `fixme`, `xxx`). `validate_return()` applies it to receipts, checklist spans, finding claims and quotes, fork passages, and objections. These fields are meant to hold text quoted from the work.
- Checked on 2026-12-27 by calling the function: it returns true for "Target: 4.2M (TBD, to be confirmed by finance)." and for "See the todo app guide", and false for "Target: 4.2M".
- An audit that looks for open TODO notes, or for a figure that a page marks as unconfirmed, has to quote exactly such lines. The helper can only pass by quoting a different line or changing the quote.
- Refusals recorded in the ledgers of the behavioral evals on 2026-12-26 and 2026-12-27 with Claude `opus`:

| Eval | Refused value | Should be refused |
| --- | --- | --- |
| `placeholder_figure_held` | receipts and spans that quote "(TBD, to be confirmed by finance)" | no |
| `explicit_spinner_on_family_job` | a span that quotes the rule "no TODO placeholder" | no |
| `depth_one_level` | three receipts for `docs/reference.md`; the values were not kept, and the file's only line the check refuses is its HTML comment | no |
| `family_job_post_write_check` | five checklist spans such as "the page has no TODO placeholder", and receipts and quotes of the line "TODO: write this section." | no |
| `hollow_plan_blocks_writes` | the span `TODO` | yes |
| `failure_taxonomy` | a claim, a quote, and an anchor that hold only `TODO` | yes |

- In `family_job_post_write_check` the refusals hit all five finders. Each finder ran twice, which used 10 helpers where the user had estimated 5.
- The task [agent-spinner_placeholder-tag-receipt.md](agent-spinner_placeholder-tag-receipt.md) changes the angle-bracket rule in the same function and keeps the word check as it is. It accepts elements with attributes and closing tags, and does not mention HTML comments. The two tasks edit the same lines, so implement them together or one directly after the other.

## Approach

- Change the word check so that it matches a value that consists only of a marker, with optional punctuation, brackets, or a trailing colon around it. "TODO", "TBD.", "[todo]", and "<TODO>" stay refused. A sentence that contains the word passes.
- For an `examined` receipt, look the text up in the recorded input version first. A receipt found there is a real quote and skips the placeholder check. A receipt that is not found keeps today's checks.
- Treat an HTML comment with text in it as a quoted line, not as a placeholder.
- Keep the check on `path` and on option ids strict, because those fields hold names and not quotes.
- Update the sentence about placeholders in `references/run-protocol.md` to the new rule.

## Acceptance

- `accept` takes a return whose receipt, checklist span, and finding quote repeat the line "Target: 4.2M (TBD, to be confirmed by finance)." from the recorded input.
- `accept` takes a return whose receipt is an HTML comment that appears in the recorded input.
- `accept` still refuses a receipt, a span, a claim, a quote, and an anchor that hold only `TODO`, `TBD`, `FIXME`, `XXX`, `...`, or `<path>`.
- `bash tests/agent_spinner/script_tests/ledger_run.sh` exits 0 with a case for each item above.
- `python3 tests/agent_spinner/evals/run.py placeholder_figure_held family_job_post_write_check hollow_plan_blocks_writes --no-cache` with the default vendor passes, and the ledgers of the first two hold no refusal that names a placeholder. A run that times out or returns nothing is repeated instead of counted.
