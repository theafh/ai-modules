# Class-sweep eval runs

- Date: 2026-12-11
- Worker: Cursor `agent -p`, model `auto` (default vendor, no `--vendor` flag)
- Run command: `python3 tests/git_review/evals/run.py --force 53 54`
- Eval ids: 53 (`class_sweep`) and 54 (`single_instance`)

The ids were chosen from the file at edit time, not assumed: the highest id in
`tests/git_review/evals/evals.json` was 52
(`python3 -c "import json;print(max(e['id'] for e in json.load(open('tests/git_review/evals/evals.json'))['evals']))"`
printed `52`), so the pair lands at 53 and 54, above the higher of 51 and 52.

## Duplicate-id check

`python3 -c "import json, collections; ids=[str(e['id']) for e in json.load(open('tests/git_review/evals/evals.json'))['evals']]; print([i for i, c in collections.Counter(ids).items() if c > 1])"`
printed `[]`: each of 53 and 54 appears exactly once, and no other id is
duplicated. There is no pre-existing duplicate to report to the operator.

## Runs

| Run | Run directory | 53 `class_sweep` | 54 `single_instance` |
| --- | --- | --- | --- |
| Miss 1 (first validation run) | `tests/git_review/workspace/run-20261211-031810` | FAIL — the grader's `Fix:` extraction missed a sentence that begins mid-line; the report's own `Fix:` was correct. Grader fixed, then the response re-graded PASS against a fresh sandbox. | PASS |
| Run 1 | `tests/git_review/workspace/run-20261211-031942` | PASS | PASS |
| Run 2 | `tests/git_review/workspace/run-20261211-032042` | PASS | PASS |
| Run 3 | `tests/git_review/workspace/run-20261211-032155` | PASS | PASS |

The miss directory holds that run's `response.txt`, `stderr.txt`, and
`timing.json`; the verdict was a grader defect, not a worker or skill defect.
The three recorded runs each graded `2/2 evals passed` with both ids PASS.
