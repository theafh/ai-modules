---
description: "Align agent_spinner's documented closing block and checking-pass template with the rendered return block so both state the verbatim-receipt rule accept enforces."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-25T13:05:57Z
updated: 2026-12-25T22:20:37Z
status: deferred
reported-by: "Andreas Hoffmann"
---

# Align the agent_spinner checking-pass receipt contract

## Goal

`references/role-prompts.md` describes the closing block and the checking pass accurately: both state that each `examined` entry's `receipt` repeats a verbatim line from the recorded input version for that path, matching the return block `brief` actually renders and the rule `accept` enforces.

## Context

- `render_return_block` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` already renders the rule into every brief's closing block: the `examined` detail says the receipt `repeats a verbatim line from the recorded input version`. That sentence has been present since commit `68262836` (2026-11-18), so the runtime closing block a helper reads is correct.
- The shipped documentation still disagrees with it. `references/role-prompts.md`'s `## Closing block` says `brief` appends this block to every brief, but its `examined` entry lists only `path`, `how` (`full`, `searched`, or `unreachable`), and `receipt` without the verbatim requirement. The `## Checking pass` template lists `examined` among the return keys and never states the receipt rule, while `## Producing pass` states `the verbatim receipt line C8 requires`.
- In `ses_agent_spinner_daily_review_0400`, the reviewer recorded a rejected receipt in `ses_d6f9f2225ffeYiblaF5PQxqUze`: `the examined receipt for tests/common/mod.rs is not a verbatim line from the recorded snapshot file`. The rendered brief already carried the rule, so the remaining defect is the reference's contradictory description rather than a missing runtime instruction.
- [The archived ledger-brief-contract task](agent-spinner_ledger-brief-contract.md) required `references/role-prompts.md`'s `## Closing block` and pass templates to come into line with the rendered text; this is the unfinished doc-alignment part. Repository source and deployed copy agree (version `1.1.36`).

## Approach

1. Update `## Closing block` in `references/role-prompts.md` so its `examined` description states the receipt repeats a verbatim line from the recorded input version for that path, matching `render_return_block`'s rendered wording.
2. Update `## Checking pass`'s return paragraph to name `path`, `how`, and the verbatim `receipt` line C8 requires for each examined path, matching the producing-pass wording.
3. Add a script check under `tests/agent_spinner/script_tests/` that extracts the `examined` sentence from `references/role-prompts.md` and asserts it carries the verbatim-receipt requirement, so the documentation cannot drift from the rendered block again.

## Acceptance

- `references/role-prompts.md`'s `## Closing block` `examined` description and `## Checking pass` return paragraph both state that the `receipt` repeats a verbatim line from the recorded input version, and `rg` finds that wording in both sections.
- A `tests/agent_spinner/script_tests/` check fails against the pre-fix `references/role-prompts.md` and passes after the edit; the check reads the file rather than relying on a comment.
- `bash tests/agent_spinner/script_tests/run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass, and the deployed skill copy matches the repository source.
