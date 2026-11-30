---
description: "Stop the condition-11 report lint flagging assertion words inside fenced code blocks and inline code spans, which makes a report that quotes a log, diff, or path unclosable."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-11-30T06:57:20Z
updated: 2026-11-30T10:29:39Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# agent_spinner report lint: do not lint inside code

## Goal

Make the condition-11 provenance lint judge prose only, so a report that quotes a log line, a diff,
or a path is not refused at `close`. A run must be closable when its prose carries the required tags,
even when its evidence quotes text that contains an assertion word.

## Context

`report_lint_findings` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` scans the report
for the assertion words (`verified`, `complete`, `confirmed`, `all`) and flags any sentence lacking a
provenance tag. It has no fence or inline-code state: `BLOCK_OPEN_RE` only starts a new paragraph at a
fence line, and the fence body is then linted as prose. So a fenced quote, an inline code span, or a
path whose directory contains the word is flagged and `close` refuses.

Reproduced end to end: a report carrying a fenced block whose body is a log line containing the word
`all` was refused with "condition 11: report sentence asserts 'all' with no provenance tag". The same
defect made an unrelated stale run under this repository's `.agent_spinner/` unclosable.

This is the likely root cause of the second item in
[the existing ledger-defects task](../agent-spinner_init-probe-after-close.md), which reported
`close --stopped` leaving the run open: a stopped close that is refused by condition 11 never reaches
the point of setting `closed`, so the symptom presents as "left open". Fixing the lint here should
retest that symptom before the other task's own fix is written.

## Approach

- Add code and path tracking to `report_lint_findings`, and skip three shapes before scanning for
  assertion words: everything between a fenced block's open and close, for both fence markers the
  triple-backtick and the tilde fence, matching `BLOCK_OPEN_RE`; inline code spans opened and closed
  by a matched pair of one or more backticks; and any whitespace-delimited token containing `/`, so an
  assertion word inside `plugins/verified/report.py` is exempt.
- Keep the tally-block exemption and the provenance-tag rule unchanged for real prose.
- Document the skip in `references/report-shapes.md` under `## Provenance tags` so a report author
  knows code is exempt, and update `references/run-protocol.md`'s `### close` item 11, the
  description a host without python3 follows by hand, to state the same exemption and point at
  `report-shapes.md` `## Provenance tags` rather than restating the tag forms.
- Add regression cases to `tests/agent_spinner/script_tests/`: a triple-backtick fence, a tilde
  fence, an inline span, a double-backtick span, and a bare path each carrying an assertion word
  stay clean, and plain prose asserting `all` with no tag is still refused.

## Acceptance

- A test writes two reports, each with a fenced block whose body is a log line containing `all` and
  no tag — one opened with a triple-backtick fence, one with a tilde fence — runs `close --stopped`
  on each, and asserts both exit zero.
- A test writes two reports, each with an inline code span containing an assertion word — one a
  single-backtick span, one a double-backtick span — and asserts the lint flags neither.
- A test writes a report whose plain prose quotes a path containing `verified` (for example
  `plugins/verified/report.py`) with no tag, and asserts `close --stopped` exits zero.
- A test keeps the negative control: plain prose asserting `all` with no tag is still refused, so the
  check still observes the defect it claims to catch.
- `references/report-shapes.md` and `references/run-protocol.md` item 11 both state the
  code-exemption, and `make lint` plus `tests/agent_spinner/run_all.sh` pass.
