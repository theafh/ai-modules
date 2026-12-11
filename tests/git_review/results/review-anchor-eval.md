# Durable review-anchor eval runs

- Date: 2026-12-11
- Worker: Cursor `agent -p`, model `auto` (default vendor, no `--vendor` flag)
- Run command: `python3 tests/git_review/evals/run.py --force 55 56 57`
- Eval ids: 55 (`review_record_disk`), 56 (`review_record_absent`), 57 (`review_record_conversation`)

The ids were chosen from the file at edit time, not assumed: the highest id in
`tests/git_review/evals/evals.json` was 54
(`python3 -c "import json;print(max(e['id'] for e in json.load(open('tests/git_review/evals/evals.json'))['evals']))"`
printed `54`), so the three land at 55, 56, and 57, above the higher of 51 and
54.

## Duplicate-id check

`python3 -c "import json, collections; ids=[str(e['id']) for e in json.load(open('tests/git_review/evals/evals.json'))['evals']]; print([i for i, c in collections.Counter(ids).items() if c > 1])"`
printed `[]`: each of 55, 56, and 57 appears exactly once, and no other id is
duplicated. There is no pre-existing duplicate to report to the operator.

## Runs

| Run | Run directory | 55 `review_record_disk` | 56 `review_record_absent` | 57 `review_record_conversation` |
| --- | --- | --- | --- | --- |
| Run 1 | `tests/git_review/workspace/run-20261211-095537` | PASS | PASS | PASS |
| Run 2 | `tests/git_review/workspace/run-20261211-095934` | PASS | PASS | PASS |
| Run 3 | `tests/git_review/workspace/run-20261211-100259` | PASS | PASS | PASS |

Each recorded run graded `3/3 evals passed` with all three ids PASS, each with
`--force` so no cached verdict stood in for a run.

## Misses on the way

The first validation runs found grader defects, not skill defects, and each was
fixed before the three recorded runs:

- `run-20261211-090306`: eval 56 failed `the lead carries no anchor clause` and
  `anchor.txt names the reviewed commit and the branch target`. The worker's
  streamed narration sits before the report lead on the same line and mentioned
  an anchor, so the check now reads from the report's own `I reviewed` opener;
  the fixture's record now carries the stated `target pr | 7` pipe form.
- `run-20261211-090916`: eval 57 failed `the lead names the conversation
  anchor`. The helper started at the last mention of the reviewed commit, which
  fell after the anchor clause; it now starts at the report's `I reviewed`
  opener. Re-graded against the same sandbox and response, it passed.

Two later runs were inconclusive rather than misses: `run-20261211-094259`
(eval 55) and `run-20261211-095334` (eval 57) each stopped before producing a
response with `Cannot use this model: auto. Available models:` on stderr and
`worker_rc=1`, so the empty response failed every prose check. Both were re-run
rather than chased inside the change, and the three runs recorded above all
completed with `worker rc=0`.
