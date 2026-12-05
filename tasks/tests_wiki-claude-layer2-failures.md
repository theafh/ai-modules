---
description: "Resolve the wiki layer-2 scenarios that failed on Claude on 2026-12-05 (AS-26, AS-27, AS-6): fix grader or fixture defects, settle the contested-marker question, and re-run them."
scope: tests/wiki
created: 2026-12-05T21:11:36Z
updated: 2026-12-05T21:11:36Z
status: open
reported-by: Andreas Hoffmann
---

# Resolve the wiki layer-2 scenarios that fail on Claude

## Goal

The wiki layer-2 scenarios that failed in the first Claude run either pass on Claude or carry a recorded reason, after their grader, fixture, or skill defects are fixed. The scenarios in scope are `AS-26`, `AS-27`, and `AS-6`, and the contested-marker behaviour that `AS-27` exposes is settled in the wiki skill family's own rules.

## Context

- **The record.** `tests/wiki/results/claude-layer2-2026-12-05.md` describes each failing pass of `run-20261205-174957`. `AS-2` failed in the same run, but its failure sits in the sub-agent report capture in `tests/lib/micro_deploy.py` and is fixed there, outside this task.
- **`AS-26`** (`auto-shaper-holds-checked-on-excerpt-only`) failed both passes on one assertion pair: `concepts/release-cadence.md` should link `widget-colour-defaults.md` and no longer link `defaults-table.md`. Whether the scenario expects a rename's inbound links to be re-pointed, or whether its fixture's excerpt-only premise keeps the shaper from reaching that page, is unread.
- **`AS-27`** (`auto-shaper-folds-non-ascii-page-filename`) folds a non-ASCII filename. Its fixture already declares `contradictions: [künstliche-evolution]` in `concepts/genetische-algorithmen.md`, and Claude marked both pages `contested: true` under the contested-page protocol, which left two lint warnings where `A9_lint_clean_after_rename` requires `0 warn`.
- **`AS-6`** (`auto-shaper-heading-label-schema-vocabulary`) failed one of two passes on its `per_file_heading_routing` report field.

## Approach

1. Read each failing pass's `grading.json`, `response.txt`, and sandbox snapshot in the run directory, and classify `AS-26` and `AS-6` as a grader defect, fixture drift, or a skill gap. Fix a grader defect in `tests/wiki/layer2/evals.json` or `grade.py` with a `layer1/run.sh` scenario where the grader has one, fix fixture drift in `tests/wiki/layer2/setup_scenarios.sh`, and fix a small skill gap in place.
2. **Open decision:** what the shaper does with a contradiction a page already declares in `contradictions:`. (a) Leave such a pair unmarked, because the declaration already records it, and keep `AS-27`'s `0 warn` assertion. (b) Mark both pages `contested: true` as the contested-page protocol does for a contradiction it finds, and change `AS-27` to accept the two contested warnings. Suggested default: (a), because the declaration is itself the record the protocol would otherwise create. Why open: the wiki skill family states the protocol for contradictions the shaper discovers and says nothing about a declared one, so no evidence tier settles it.
3. Apply the chosen behaviour in the `auto_shaper_wiki` contested-page passage or in `AS-27`'s assertion, through the `wiki` skill family's rules for its own artefacts.
4. Re-run the three scenarios on Claude and record the result.

## Acceptance

- The results note carries a classification and one line of evidence for `AS-26` and `AS-6`, and each grader fix has a `layer1/run.sh` scenario that passes the recorded Claude shape and fails the shape the assertion exists to catch.
- The contested-page passage or `AS-27`'s assertion states the chosen behaviour for a declared contradiction, and `bash tests/wiki/run_all.sh` passes.
- `python3 tests/wiki/layer2/run.py --vendor claude --scenario AS-26,AS-27,AS-6` grades all six passes, and the verdicts are appended to the results note with the run date. A pass that still fails names its remaining class.
