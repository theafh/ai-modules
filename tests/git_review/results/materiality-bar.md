# Materiality-bar eval runs

- Date: 2026-12-11
- Worker: Cursor `agent -p`, model `auto` (default vendor, no `--vendor` flag)
- Run command: `python3 tests/git_review/evals/run.py --force 58 59`
- Eval ids: 58 (`separates_exotic_from_reachable`) and 59 (`folds_unreproduced_exotic`)

The ids were chosen from the file at edit time, not assumed: the highest id in
`tests/git_review/evals/evals.json` was 57
(`python3 -c "import json;print(max(e['id'] for e in json.load(open('tests/git_review/evals/evals.json'))['evals']))"`
printed `57`), so the pair lands at 58 and 59, above the higher of 51 and 57.

## Duplicate-id check

`python3 -c "import json, collections; ids=[e['id'] for e in json.load(open('tests/git_review/evals/evals.json'))['evals']]; print([i for i, c in collections.Counter(ids).items() if c > 1])"`
printed `[]`: each of 58 and 59 appears exactly once, and no other id is
duplicated. Both recorded ids exceed `51`.

## Runs

| Eval | Id | Date | Worker model | Runs | Result |
| --- | --- | --- | --- | --- | --- |
| `separates_exotic_from_reachable` | 58 | 2026-12-11 | Cursor `agent -p`, model `auto` | 3 | PASS in all three |
| `folds_unreproduced_exotic` | 59 | 2026-12-11 | Cursor `agent -p`, model `auto` | 3 | PASS in all three |

| Run | Run directory | 58 `separates_exotic_from_reachable` | 59 `folds_unreproduced_exotic` |
| --- | --- | --- | --- |
| Run 1 | `tests/git_review/workspace/run-20261211-133929` | PASS | PASS |
| Run 2 | `tests/git_review/workspace/run-20261211-134104` | PASS | PASS |
| Run 3 | `tests/git_review/workspace/run-20261211-134239` | PASS | PASS |

Each recorded run graded `2/2 evals passed` with both ids PASS. The fixture and
grader were exercised against chosen responses before the recorded runs: a
response with the reachable defect inside the exotic list fails eval 58, and a
response with the unreproduced defect under `Bugs it may introduce` or after the
labelled list fails eval 59.
