# spr harness — post-edit measurement of the non-overlap bar

Recorded 2026-12-15 on the default vendor (Cursor `agent -p`, worker model
`auto`, no effort flag; judge model `auto`, no effort flag),
`python3 tests/spr/evals/run.py --force`, after the skill's `<verify>` passage
and the judge's `"non_overlap"` rubric were aligned on the topic-sentence,
compound-predicate, and two-sides-of-one-trade dispositions.

Run dir: `tests/spr/workspace/run-20261215-005147` (gitignored).

| Eval | Deterministic grade | Reconstructability | Non-overlap |
| :--- | :--- | :--- | :--- |
| `priming_basics` | pass (10 bullets, 4 paragraphs) | pass | pass |
| `memory_systems` | pass (15 bullets, 4 paragraphs) | fail | pass |

`non_overlap` passes on both evals, so the aligned bar holds on the default
vendor. `priming_basics` passes every check. `memory_systems` passes the
deterministic grade and `non_overlap` but fails `reconstructability`; the
judge's reason is:

> The SPR drops the source's epistemic hedge "appears to" on the
> detail–generalisation trade, so a key qualification is missing even though
> the bullets are otherwise non-overlapping and complete.

That failure is a worker omission of a source hedge, outside the non-overlap
bar this task settles; the user decides whether to repeat the cycle.
