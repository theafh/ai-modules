# Measurement protocol

Tracked note for the `natural_language` behavioural measurement. Per-run
`run-*.{json,md}` files are gitignored; this file names the protocol runs and
labels grader edits as broadenings or weakenings per `TESTING.md`
`## Test Integrity`.

## Protocol

One baseline run and one refined run, graded by the same frozen `grade.py`
and `judge.py`. From 2026-12-13 `connected_rewrite` runs ten passes and
`chat_brevity` five, and `paragraphs_open_with_point` meets the bar at 8 of
10 while every other assertion needs every pass; the rows recorded before then
ran five passes of each and used the all-of-five bar. A miss below the bar is reported and
stopped; it is not re-run for a better draw.

```bash
git show HEAD:styles/natural-language.md > /tmp/nl-baseline-style.md
python3 tests/natural_language/evals/run.py --vendor claude --run-label baseline \
  --style /tmp/nl-baseline-style.md
python3 tests/natural_language/evals/run.py --vendor claude --run-label refined
```

## Grader edits (broaden vs weaken)

| Edit | Kind | Evidence |
| --- | --- | --- |
| Move canary/shadow-share first-use checks from `judge.py` into `grade.py` | Broadening (mechanical) | Same property, now deterministic; faithful still passes, flattened still fails. |
| Accept same-sentence alias, next-sentence definition, and plain-words-then-name windows for those glosses | Broadening | Pins the style's first-use window, not one surface phrasing of it. |
| Accept canary/shadow gloss paraphrases (`small share`/`reaches`/`traffic`, `new build`/`old`) | Broadening | Substance of the gloss, not one exact phrase set. |
| Soften `signal_inventory_kept` to accept questions/checks/signals as the inventory label | Broadening | Three-item inventory, not the word "signals". |
| Soften `paragraphs_open_with_point` for topic-headed sections (body may open with evidence) | Weakening | Baseline arithmetic paragraphs that led with counts still passed this assertion under the carve-out. |
| Tighten `paragraphs_open_with_point`: topic heading does not supply the opening; fail evidence/counts/mechanism/chronology first | Restored strength | Mechanism-first probe under a topic heading fails; faithful passes. |
| Accept counterfactual "would reach" and juxtaposition for `contrast_kept` | Weakening | Dropped: relation class and reach claim were under-pinned. |
| Fail `while`/`until` circumstances for `two_reasons_kept` | Restored strength | Cause must stay a cause. |
| Require contrast marker `but`/`yet` and drop counterfactual exception in `contrast_kept` | Restored strength | Flattened juxtaposition now fails `contrast_kept` (see `grader-validation.md`). |
| Require a gloss at the first use of "shadow share" whenever that name appears; fall back to "canary share" only when "shadow share" is absent | Restored strength | A bare "shadow share" followed by a glossed "canary share" now fails `term_referent`. `run-20261005-183830`, `run-20261005-183936`, and `run-20261005-184711` each use one name, so their recorded rates stand. |

| Judge `paragraphs_open_with_point` at 8 of 10 passes and run `connected_rewrite` over 10 passes instead of all of 5 | Bar change (operator decision, 2026-12-13): weakening for that one assertion, offset by the doubled denominator | The grader is unchanged and its failures were true positives (a paragraph opening on mechanism or a definition), but one wording scored 3, 5 and 3 of 5 on it across runs, so all-of-five measured chance. Pooled over those 15 drafts the habit held on 11. |

## Protocol runs (frozen graders)

The first three rows were recorded after the `paragraphs_open_with_point`
restore and the style strengthen on cause/contrast markers. Graders were not
edited between `run-20261005-183936` and `run-20261005-184711`. The fourth
row follows the shadow-share restore and the removal of the duplicate
first-use sentence from `<keep_the_relations>`.

| Label | Run id | `connected_rewrite` | `chat_brevity` | Notes |
| --- | --- | --- | --- | --- |
| baseline | `run-20261005-183830` | 0/5 | 5/5 | Fixture discriminates. Diverging: arithmetic 0/5, paragraphs 0/5, contrast 1/5, two_reasons 2/5, plus term/canary/figures. |
| refined | `run-20261005-183936` | 0/5 | 5/5 | Below the bar before the contrast-marker strengthen. Diverging: `contrast_kept` 1/5, `paragraphs_open_with_point` 3/5, `two_reasons_kept` 4/5, `arithmetic_opens_with_conclusion` 4/5. |
| refined (contrast strengthen) | `run-20261005-184711` | 2/5 | 5/5 | Same frozen graders, style only. Below the bar. Diverging: `contrast_kept` 3/5, `two_reasons_kept` 3/5, `paragraphs_open_with_point` 4/5. Disposition to the operator; no re-run for a better draw. |
| refined (one statement per rule) | `run-20261005-192444` | 2/5 | 5/5 | After the shadow-share restore and the duplicate-rule drop. Below the bar. Diverging: `contrast_kept` 4/5, `two_reasons_kept` 3/5. Disposition to the operator; no re-run for a better draw. |
| baseline (relation markers) | `run-20261213-022518` | 3/5 | 5/5 | 2026-12-13, the shipped wording through `--style`, Claude CLI 2.1.332, worker `opus` at high effort. Below the bar. Diverging: `paragraphs_open_with_point` 3/5. `contrast_kept` and `two_reasons_kept` held 5/5. |
| refined (relation markers) | `run-20261213-022829` | 3/5 | 5/5 | 2026-12-13, `<keep_the_relations>` carries markers through moved and split claims and states the contrast marker as the action. Same frozen graders and CLI. Below the bar. Diverging: `length_at_most_draft` 3/5 (481 and 473 words against the 465-word draft). `contrast_kept`, `two_reasons_kept` and `paragraphs_open_with_point` held 5/5. Disposition to the operator; no re-run for a better draw. |
| refined (relation markers + word count) | `run-20261213-131053` | 3/5 | 5/5 | 2026-12-13, adds to `<split_the_block>` a before-and-after word count that cuts until the rewrite is no longer than the source, after the operator asked for a never-longer rule. Same frozen graders. Below the bar. Diverging: `paragraphs_open_with_point` 3/5. Every draft came in under the 465-word source (429 to 451 words), so `length_at_most_draft` held 5/5, as did `contrast_kept` and `two_reasons_kept`. Disposition to the operator; no re-run for a better draw. |
| refined (contrast check unconditional, split cause keeps because) | `run-20261213-133757` | 3/5 | 5/5 | 2026-12-13, after review: the contrast validation checks every source contrast again, and a split source cause opens a complete next sentence with Because in place of `<one_idea>`'s So and That is why. Same frozen graders. Below the bar. Diverging: `paragraphs_open_with_point` 3/5. Every draft stayed at or under the 465-word source (442 to 461 words); `length_at_most_draft`, `contrast_kept` and `two_reasons_kept` held 5/5. Disposition to the operator; no re-run for a better draw. |
| refined (same wording, 10-pass protocol) | `run-20261213-180239` | 10/10 | 5/5 | 2026-12-13, the wording of `run-20261213-133757` measured under the 10-pass protocol with `paragraphs_open_with_point` at 8 of 10. Met the bar: every assertion held on all 10 `connected_rewrite` passes, `paragraphs_open_with_point` included, and every draft stayed under the 465-word source (433 to 457 words). |
