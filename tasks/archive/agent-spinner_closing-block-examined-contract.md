---
description: "Render the recorded-input path rule and the row's obligation paths in agent_spinner's closing block and role-prompts template."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-29T15:43:36Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Render the examined rules accept enforces in the closing block

## Goal

`render_return_block` and the `references/role-prompts.md` `## Closing block` template state both `examined` rules `accept` enforces: each examined path must resolve to a recorded input version copy, and every path passed to `brief --obligation` must appear in `examined`; the rendered block lists the row's obligation paths when it has them.

## Context

- `render_return_block` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` describes `examined` only as taking `path`, `how`, and a `receipt` repeating a verbatim line from the recorded input version for `path`. It never names the path-resolution rule and never renders `led.run["obligations"][label]`.
- `validate_return` enforces both rules with the errors `examined %s has no recorded input version` and `examined list does not cover obligation %s`.
- `references/role-prompts.md` `## Closing block` mirrors the omission, while `references/run-protocol.md` states the rules in prose the brief does not cite.
- In `ses_agent_spinner_daily_review_0400`, helpers returned tilde paths, hand-wrote an absolute-path rule into a brief, and were rejected for missing obligation paths.
- [The brief input materialization task](agent-spinner_brief-materialize-and-render-inputs.md) and [the return channel path task](agent-spinner_return-channel-path.md) also edit `cmd_brief`'s closing block; coordinate the rendering edits so each keeps the others' text. Coordinate also with [the accept absolute path task](agent-spinner_accept-absolute-path-live.md), [the ANSI receipt task](agent-spinner_ansi-receipt.md), and [the end-line and snapshot-paths task](agent-spinner_end-line-and-snapshot-paths.md), which also edit `render_return_block`, `references/role-prompts.md` `## Closing block`, or `references/run-protocol.md` `### Return contract`; keep each other's examined, ANSI, and END-line rules.

## Approach

1. Extend `render_return_block` with the two rules stated explicitly beside the `examined` field description: a path resolves relative to the working root and must match a recorded input version copy (`snapshots/inputs/<label>/<path>` or the row's baseline copy), and every obligation path from the row's `--obligation` list must appear in `examined`. When the row's obligations are non-empty, list those paths verbatim in the rendered block.
2. Update `references/role-prompts.md` `## Closing block`'s return template so the same two rules appear in the template helpers read, and keep `references/run-protocol.md` consistent with the rendered wording.
3. Add a `ledger_run.sh` scenario that renders a brief with one or more `--obligation` paths and asserts the rendered closing block names each obligation path and states the recorded-input-version path rule; the scenario fails against the pre-fix rendering.

## Acceptance

- A `ledger_run.sh` scenario runs `brief <label> --obligation PATH` and asserts the rendered brief carries the obligation path verbatim, states that an examined path must resolve to a recorded input version, and states that every path passed to `brief --obligation` must appear in `examined`; the scenario fails against the pre-fix code.
- A brief with no obligations states the recorded-input-version rule and names no obligation paths.
- `references/role-prompts.md` `## Closing block` carries both rules and `references/run-protocol.md` matches.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
