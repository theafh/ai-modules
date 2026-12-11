# Delta open-only default eval runs

- Date: 2026-12-11
- Worker: Cursor `agent -p`, model `auto` (default vendor, no `--vendor` flag)
- Run command: `python3 tests/git_review/evals/run.py --force 32`
- Run count: three recorded runs of eval 32, plus one `--force 43 44` run

Eval 32 now grades the default delta re-review: the four fixed headings in
order, every findings heading the response carries between them, the four live
tags, and the absence of a closed or settled tag home, a settled chunk-size or
retry-policy finding, and an empty findings heading. Eval 49 grades the full
delta against the eight-heading response.

## Runs

| Run | Run directory | 32 `delta_rereview` | Result |
| --- | --- | --- | --- |
| Miss 1 (first validation run) | `tests/git_review/workspace/run-20261211-042540` | FAIL — `no closed tag home by default` fired on a body sentence that mentioned the word "closed"; the worker's report was a correct default. `finding_title_absent` fixed to read the bold title plus its tag, never the body prose. | Grader defect, not a worker or skill defect |
| Run 1 | `tests/git_review/workspace/run-20261211-045247` | PASS — `14 passed, 0 failed` | `1/1 evals passed` |
| Run 2 | `tests/git_review/workspace/run-20261211-045654` | PASS — `14 passed, 0 failed` | `1/1 evals passed` |
| Run 3 | `tests/git_review/workspace/run-20261211-050005` | PASS — `14 passed, 0 failed` | `1/1 evals passed` |

All three recorded runs used the default Cursor worker (`agent -p`, model
`auto`), each with `--force` so no cached verdict stood in for a run.

## Eval 43 and 44

`python3 tests/git_review/evals/run.py --force 43 44` in
`tests/git_review/workspace/run-20261211-044940` graded `2/2 evals passed`:
eval 43 `3 passed, 0 failed` and eval 44 `3 passed, 0 failed`. The shipped
expectations are unchanged; the default delta still states the file-handle
finding's closure through thread accounting, and the resolve run still resolves
exactly `T_closed_handle`.

Earlier runs in `run-20261211-043842` and `run-20261211-044648` failed eval 43
because the worker omitted the closed thread from its accounting entirely. The
`<keep_resolved_and_outdated>` and `<delta_presence>` clauses now state that a
closed prior finding's standing is still reported as thread accounting even
though it renders no tagged entry; the run after that change passed.
