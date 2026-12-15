# slop_catch measurement summary

All three scenarios meet the bar on the recorded five-pass run.

## The recorded measurement

- **Run:** `run-20261215-045501`, three scenarios x five passes, recorded at
  04:58:36 on 2026-12-15 and postdating the last edit to
  `plugins/ai_editorial/skills/slop_catch/scripts/detect_slop.py` (04:46:47).
- **Worker and judge:** Cursor (`agent -p`, model `auto`) for both, every call
  from an isolated root through `tests/lib/worker_isolation.py`, with the
  skill micro-deployed through `deployment/deployment.sh`.
- **Grading:** deterministic `evals/grade.py` plus the refute-biased
  `evals/judge.py`.

| Scenario | Pass rate | Diverging assertions |
| --- | --- | --- |
| `tell_dense` | 5/5 | none |
| `sparse_hit` | 5/5 | none |
| `false_positive` | 5/5 | none |

## Thresholds

No threshold moved. The shipped weights stay strong 5, moderate 1, weak 0; the
denominator stays the prose-only word count floored at 250; the bands stay
clean below 3, watch from 3 up to 8, and heavy above 8. The fixtures confirm
the calibration: `tell_dense` weighs 9 over 118 words (density 36.0, heavy),
`sparse_hit` weighs 2 over 700 words (density 2.86, clean), and
`false_positive` weighs 0 over 256 words (density 0.0, clean).

## What changed before this run

The `run-20261215-045501` measurement re-ran the unchanged harness and fixtures
against the post-edit `detect_slop.py`, replacing the earlier
`run-20261215-043948` record that predated that edit. All three scenarios held
5/5 again with no diverging assertions and no threshold change.

Earlier passes on the same harness surfaced two correctness fixes and one
fixture sharpening, each followed by a fresh measurement:

- The structural-tell ruleset's negation-antithesis confirm-or-dismiss step
  had its criterion inverted; it now dismisses a real contrast the sentence
  needs and confirms only a manufactured reversal.
- The deterministic grader's invisible-character location check now accepts
  the visible surrounding phrase or the character name, not only the word
  "hidden", and its negation-antithesis check accepts a report that explicitly
  records the candidate as dismissed while failing one that reports it as a
  confirmed tell.
- The `false_positive` fixture's genuine contrast now states the concrete
  funding-versus-permission distinction directly, so the dismissal is
  unambiguous. The fixture carries 6 em dashes and 14 curly-quote characters,
  all weak at contribution zero.
