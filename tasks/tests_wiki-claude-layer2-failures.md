---
description: "Resolve the wiki layer-2 scenarios that failed on Claude on 2026-12-05 (AS-26, AS-27, AS-6): fix grader or fixture defects, settle the contested-marker question, and re-run them."
scope: tests/wiki
created: 2026-12-05T21:11:36Z
updated: 2026-12-09T02:33:28Z
status: ready
reported-by: Andreas Hoffmann
---

# Resolve the wiki layer-2 scenarios that fail on Claude

## Goal

The wiki layer-2 scenarios that failed in the first Claude run either pass on Claude or carry a recorded reason, after their grader, fixture, or skill defects are fixed. The scenarios in scope are `AS-26`, `AS-27`, and `AS-6`, and the contested-marker behaviour that `AS-27` exposes is settled in the wiki skill family's own rules.

## Context

- **The record.** `tests/wiki/results/claude-layer2-2026-12-05.md` describes each failing pass of `run-20261205-174957`. `AS-2` failed in the same run, but its failure sits in the sub-agent report capture in `tests/lib/micro_deploy.py` and is fixed there, outside this task.
- **`AS-26`** (`auto-shaper-holds-checked-on-excerpt-only`) failed both passes on one assertion pair: `concepts/release-cadence.md` should link `widget-colour-defaults.md` and no longer link `defaults-table.md`. Whether the shaper's search-and-confirm step failed to reach the right target (a skill gap) or the link-repair assertions `A4`/`A5` grade the wrong result (a grader defect) is unread.
- **`AS-27`** (`auto-shaper-folds-non-ascii-page-filename`) folds a non-ASCII filename. Its fixture declares `contradictions: [künstliche-evolution]` in `concepts/genetische-algorithmen.md`, but the two pages state complementary positions rather than incompatible claims, so the entry records no real dispute and is a fixture defect. Claude marked both pages `contested: true` under the contested-page protocol, which left two lint warnings where `A9_lint_clean_after_rename` requires `0 warn`.
- **`AS-6`** (`auto-shaper-heading-label-schema-vocabulary`) failed one of two passes on its `per_file_heading_routing` report field.

## Approach

1. Read the results note's account of each failing pass, and recover the failing shape the `2026-12-05` run directory no longer holds by re-running the scenario on Claude before any fix and recording that pass's `grading.json` and `response.txt` shape in the results note; then classify `AS-26`, `AS-27`, and `AS-6` as a grader defect, fixture drift, or a skill gap. Fix a grader defect in `tests/wiki/layer2/evals.json` or `grade.py` with a `layer1/run.sh` scenario where the grader has one, fix fixture drift in `tests/wiki/layer2/setup_scenarios.sh`, and fix a small skill gap in place. For `AS-27`, repair the fixture defect by staging a genuine contradiction so the `contradictions: [künstliche-evolution]` declaration is true: make the two pages' `## Open questions or debates` sections assert incompatible positions on the same question (whether the fitness weighting is settled). Keep `A7_contradictions_repointed`; change `A9_lint_clean_after_rename` to expect `0 blocking, 2 warn`, because the family rules give every `contested: true` page a warn by design (`plugins/knowledge_management/skills/wiki/SKILL.md` `Update Policy` rule 3; `plugins/knowledge_management/skills/wiki/scripts/lint.py` `check_quality_signals` emits `SEV_WARN` for `contested is True`) and `auto_shaper_wiki.md` `<lint_clean>` tolerates exactly those warns; and update the AS-27 `description` to replace "reach a clean lint" with that clean bar.
2. **Settled behaviour:** the wiki skill family's own rules settle what the shaper does with a contradiction a page already declares in `contradictions:`, so this is not an open decision. `plugins/knowledge_management/skills/wiki/SKILL.md` `Update Policy` rule 3 marks a contradiction with `contradictions: [other-page-slug]` and `contested: true`; its `<inline_iteration_loop>` keeps a `contested: true` page's warn by design; and `auto_shaper_wiki.md` `<contradictions_surfaced>` and `<fix_cross_page_contradiction>` mark both sides. A page that declares a genuine contradiction therefore keeps both markers and its contested warnings, so `AS-27`'s `0 warn` assertion is the defect to change rather than the family rule.
3. Apply the settled behaviour at the named edit site: stage the genuine contradiction in `tests/wiki/layer2/setup_scenarios.sh` `stage_AS-27`, and change `A9_lint_clean_after_rename` and the AS-27 `description` in `tests/wiki/layer2/evals.json`. The `auto_shaper_wiki` contested-page passage needs no edit because it already marks both sides.
4. Re-run the three scenarios on Claude and on the default vendor (Cursor), preserving the default vendor's passing result, and record both runs' verdicts.

## Acceptance

- The results note carries a classification and one line of evidence for `AS-26`, `AS-27`, and `AS-6`, and each grader fix has a `layer1/run.sh` scenario that passes the shape recorded for the failing pass and fails the shape the assertion exists to catch.
- `AS-27`'s fixture and its assertions state the settled behaviour for a declared contradiction as one agreeing pair: `stage_AS-27` stages the genuine contradiction in German (the two pages' `## Open questions or debates` sections assert incompatible positions on whether the fitness weighting is settled), so `genetische-algorithmen.md` keeps `contradictions: [künstliche-evolution]` and the run marks both pages `contested: true`; `A9_lint_clean_after_rename` asserts that state's lint result — `0 blocking` and exactly the two contested-page warns, through a regex anchored at the start of `lint_findings` so a warn count other than 2 fails; `A7_contradictions_repointed` remains and asserts `contradictions: [kuenstliche-evolution]` after the rename; the AS-27 `description` states that same clean bar (`0 blocking`, only the two contested-page warns); and `bash tests/wiki/run_all.sh` passes.
- `python3 tests/wiki/layer2/run.py --vendor claude --scenario AS-26,AS-27,AS-6` grades all six passes, and the verdicts are appended to the results note with the run date. A pass that still fails names its remaining class.
- The same scenario subset re-run on the default vendor (`python3 tests/wiki/layer2/run.py --scenario AS-26,AS-27,AS-6`, Cursor) grades every pass the command runs as passing, its verdicts are recorded beside the Claude ones in the results note with the run date, and a pass that does not pass names its remaining class.
