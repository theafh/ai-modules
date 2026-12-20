# Materiality placement eval runs (DeepSeek/OpenCode)

- Date: 2026-12-20
- Worker vendor: `deepseek` (default, no `--vendor` flag)
- Worker command: `opencode run --standalone --auto`, worker model
  `deepseek/deepseek-v41-flash-high`, effort none
- Run command: `python3 tests/git_review/evals/run.py --force --workers 1 59`
- Eval id: 59 (`folds_unreproduced_exotic`)

The fixture and grader were not changed; `git diff -- tests/git_review/evals/grade.sh
tests/git_review/evals/evals.json tests/git_review/evals/fixtures/folds_unreproduced_exotic`
is empty.

## Runs

| Eval | Id | Date | Worker model | Runs | Result |
| --- | --- | --- | --- | --- | --- |
| `folds_unreproduced_exotic` | 59 | 2026-12-20 | `deepseek/deepseek-v41-flash-high` | 3 | PASS in all three |

| Run | Run directory | Eval 59 |
| --- | --- | --- |
| Run 1 | `tests/git_review/workspace/run-20261220-212216` | PASS |
| Run 2 | `tests/git_review/workspace/run-20261220-212550` | PASS |
| Run 3 | `tests/git_review/workspace/run-20261220-212840` | PASS |

Each recorded run graded `1/1 evals passed` with eval 59 PASS and worker rc 0.

An earlier draft of the `<finding_shape>` wording was run once in
`tests/git_review/workspace/run-20261220-211407` and graded FAIL: the worker
placed the unreproduced PowerShell finding under `Bugs it may introduce`. The
wording was strengthened to exclude that heading and any separate finding block,
and the three runs above are the recorded runs of the final wording.
