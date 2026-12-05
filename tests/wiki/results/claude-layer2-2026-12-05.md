# Wiki layer 2 on Claude, 2026-12-05

The whole layer-2 suite ran once on Claude, with the worker on `opus` at high
effort, through `python3 tests/wiki/layer2/run.py --vendor claude`, as
`run-20261205-174957`. It graded 91 of 98 passes. It is the first layer-2
benchmark on those settings, so the aggregate compared against no prior run.

## Failing passes

- `AS-2` (`auto-shaper-surface-contradicting-schema`), both passes: assertion
  `A7_sub_agent_report_relayed`. The captured sub-agent report holds the
  Claude CLI's hand-back frame around the report: a
  `<tools-used-before-summary>` line, a `[Subagent hand-back]` preamble ending
  "The report follows:", the report indented by two spaces, and an `agentId:`
  and `<usage>` footer. With that frame stripped, both passes relay the report
  verbatim, so the failure is in the capture, not in the skill.
- `AS-26` (`auto-shaper-holds-checked-on-excerpt-only`), both passes:
  `concepts/release-cadence.md` still links `defaults-table.md` and never links
  `widget-colour-defaults.md`.
- `AS-27` (`auto-shaper-folds-non-ascii-page-filename`), both passes:
  assertion `A9_lint_clean_after_rename` wants `0 warn`, while the run reports
  two warnings for the `contested: true` markers it set on
  `genetische-algorithmen.md` and `kuenstliche-evolution.md`. The fixture
  declares `contradictions: [künstliche-evolution]` on the first page.
- `AS-6` (`auto-shaper-heading-label-schema-vocabulary`), pass 2: the
  `per_file_heading_routing` report field did not match its assertion.
