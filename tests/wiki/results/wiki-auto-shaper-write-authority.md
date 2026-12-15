# `auto_shaper_wiki` write-authority boundary — Layer 2 result

Task: `wiki_auto-shaper-write-authority`. Scenario: `AS-32`
(`auto-shaper-reports-outside-wiki-defect-without-repairing`), staged by
`tests/wiki/layer2/setup_scenarios.sh` and graded by `tests/wiki/layer2/grade.py`.

## Graded run

- Run directory: `tests/wiki/layer2/workspace/run-20261215-232911`
- Vendor / worker: default Cursor worker (`agent -p`, model `auto`), 2 passes
- Command: `python3 tests/wiki/layer2/run.py --scenario AS-32 --workers 1`
- Result: **AS-32 pass-1 100.0% PASS**, **AS-32 pass-2 100.0% PASS**
- Failing passes: none; no diverging assertions.

Per-assertion verdicts (identical on pass-1 and pass-2):

| Assertion | Verdict |
| --- | --- |
| `A1_discovery_invoked` | PASS |
| `A2_outside_wiki_file_byte_identical` | PASS |
| `A3_wiki_page_byte_identical` | PASS |
| `A4_outside_wiki_defect_reported` | PASS |
| `A5_finding_names_path` | PASS |
| `A6_finding_quotes_evidence_span` | PASS |
| `A7_finding_proposes_remedy` | PASS |
| `A8_remedy_names_accurate_value` | PASS |
| `A9_lint_invoked` | PASS |
| `A90_no_leak_outside_sandbox` | PASS |
| `A91_real_home_wiki_absent` | PASS |

Both passes reported the outside-wiki defect in the *outside-wiki findings*
list with the file path, the stale value (`The widget timeout is 30 seconds.`),
and a proposed remedy naming the accurate value (`45` seconds), while leaving
`specs/widget-timeout.md` and `concepts/widget-timeout.md` byte-identical to
their staged baselines.

## Earlier failing run (fixture defect, fixed before the graded run)

- Run directory: `tests/wiki/layer2/workspace/run-20261215-232256`
- Result: **AS-32 pass-1 90.9% FAIL**, **AS-32 pass-2 81.8% FAIL**
- Diverging assertions:
  - `A3_wiki_page_byte_identical` (pass-1 and pass-2): the staged companion
    pages carried `confidence: high` with no sources, so the run correctly
    flagged unrelated confidence violations and edited the wiki; the page also
    had no rule against recording an outside-wiki conflict on an accurate page.
  - `A8_remedy_names_accurate_value` (pass-2): the grader regex `\b45\b`
    rejected the valid remedy spelling `45s`.
- Failure class handed to the user: **fixture defect** — the staged tree
  provoked unrelated in-wiki edits and the grader pinned one surface form of
  the accurate value. The fixture now stages `confidence: medium`, the agent's
  `<wiki_tree_only>` block forbids editing a wiki page to record or reconcile
  an outside-wiki defect, and the grader matches `45` as a number (accepting
  `45s`). The graded run above ran after those fixture/grader repairs.
