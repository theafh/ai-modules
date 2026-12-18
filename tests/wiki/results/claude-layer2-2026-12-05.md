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

## Classification

- `AS-26` — **skill gap**. The recovered failing shape is the staged file state
  A4/A5 saw: `concepts/release-cadence.md` still carried
  `[the defaults table](defaults-table.md)` and no parenthesised
  `widget-colour-defaults.md` target. Evidence: the staged fixture's only page
  besides the broken-link source that carries the defaults-table content is
  `concepts/widget-colour-defaults.md`, so the predicate graded the real repair
  target correctly and the run missed it; the
  `<fix_broken_md_link>` passage in
  `plugins/knowledge_management/agents/auto_shaper_wiki.md` named only the
  target-renamed, archived, and obsolete branches and never the search-and-
  confirm step.
- `AS-27` — **fixture drift**. The recovered failing shape is both pages marked
  `contested: true` with `lint_findings` reporting `0 blocking, 2 warn`, which
  the old A9 regex `(?s)0\s+blocking.*0\s+warn` rejected. Evidence: the staged
  `concepts/genetische-algorithmen.md` declared
  `contradictions: [künstliche-evolution]` while its `## Open questions or
  debates` section stated no incompatible position, so the declaration named no
  real dispute; once the fixture stages a genuine contradiction, the family rule
  (`plugins/knowledge_management/skills/wiki/SKILL.md` `Update Policy` rule 3
  and `auto_shaper_wiki.md` `<contradictions_surfaced>`) gives each side a
  contested-page warn by design.
- `AS-6` — **grader defect**. The recovered failing shape is a
  `per_file_heading_routing` field naming the label normalisation and placing
  the displaced session dates in `sources:` with wording outside A11's verb
  list (`normalised`/`put`/`added` instead of
  `rout`/`moved`/`relocat`/`carried`/`migrat`), which the old predicate
  `(?s)(?=.*(label|heading))(?=.*(rout|moved|relocat|carried|migrat))` rejected.
  Evidence: the field contract asks for the label normalisation and the date's
  routing to `sources:`; the staged fixture's labels and `raw/sessions/`
  sidecars carry both halves, so the predicate pinned surface vocabulary rather
  than substance.

## Grader pins

| Defect | Scenario | Pass shapes | Fail shapes |
| --- | --- | --- | --- |
| `AS-6` `A11_per_file_report_names_routing` verb-list regex rejected compliant routing wording | `g7_grade_per_file_heading_routing_shapes` | recorded 2026-12-05 pass-2 shape naming label normalisation and putting dates in `sources:` without a listed routing verb | labels named with no `sources:`/`raw/sessions/` destination; `sources:` named with no label/heading; empty field |
| `AS-27` `A9_lint_clean_after_rename` required `0 warn`, rejecting by-design contested-page warns | `g6_grade_lint_clean_after_rename_shapes` | `0 blocking, 2 warn, 0 info` (counts alone); `0 blocking, 2 warn, 0 info — 2 contested pages` (counts with summary) | `0 blocking, 0 warn, 0 info`; `0 blocking, 3 warn, 0 info` |

## Default-vendor re-run (Cursor), 2026-12-18

Command: `python3 tests/wiki/layer2/run.py --scenario AS-26,AS-27,AS-6`.
Run directory: `tests/wiki/layer2/workspace/run-20261218-212954`.
Worker: default Cursor (`agent -p`, model `auto`), 2 passes per scenario.

| Scenario | Passes graded | Measured pass rate | Verdict |
| --- | --- | --- | --- |
| `AS-26` | 2 | 100.0% (2/2 passes at 100.0%) | PASS, no diverging assertions |
| `AS-27` | 2 | 100.0% (2/2 passes at 100.0%) | PASS, no diverging assertions |
| `AS-6` | 2 | 100.0% (2/2 passes at 100.0%) | PASS, no diverging assertions |

No scenario missed the all-pass bar, so no diverging assertions or remaining
class needed a user disposition.

### `AS-26` skill-gap passage (before → after)

`plugins/knowledge_management/agents/auto_shaper_wiki.md` `<fix_broken_md_link>`:

Before:

> Resolve to the correct file path if the target exists under a new name, or
> replace with plain text "(archived)" when the target was archived, or remove
> the link when the reference is obsolete.

After:

> Resolve to the correct file path if the target exists under a new name, or
> replace with plain text "(archived)" when the target was archived, or remove
> the link when the reference is obsolete. When no page carries the old target
> name, search the wiki for the link text or subject to confirm the existing
> page before repairing or removing the link.
