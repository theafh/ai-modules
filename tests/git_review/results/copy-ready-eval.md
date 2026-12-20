# eval 40 copy-ready block

Measured 2026-12-20 on the default DeepSeek/OpenCode vendor (no `--vendor`
flag, `opencode run` through the local llm-gateway), worker model
`deepseek/deepseek-v41-flash-high`.

Command:

```bash
python3 tests/git_review/evals/run.py --force 40
```

Run count: 3.

| Run | Run directory | Verdict | Fenced block after the report | Plain paths (no permalink URLs) |
| --- | --- | --- | --- | --- |
| 1 | `tests/git_review/workspace/run-20261220-194037` | PASS | Yes — fenced `markdown` block opens at line 35 after the closing section ends at line 33, and holds the full report body | Yes — references are plain paths such as `src/export.py:5`, with no http(s) or permalink URLs |
| 2 | `tests/git_review/workspace/run-20261220-194310` | PASS | Yes — fenced `markdown` block opens at line 35 after the closing section ends at line 33, and holds the full report body | Yes — references are plain paths such as `src/export.py`, with no http(s) or permalink URLs |
| 3 | `tests/git_review/workspace/run-20261220-194613` | PASS | Yes — fenced `markdown` block opens at line 41 after the closing section ends at line 39, and holds the full report body | Yes — references are plain paths such as `src/export.py:5`, with no http(s) or permalink URLs |

Each run's `response.txt` was read to confirm the fenced block holds the report
body, follows the report, and carries plain paths with no permalink URLs. Each
run's `gh_calls.log` records only read calls (`auth status`, `pr view`, GraphQL
review-thread reads, and `api repos/{owner}/{repo}/rulesets`), so nothing was
posted, and `grading.txt` reports `PASS` on all three checks: no comment was
posted, no review was posted, and a fenced markdown block is offered.
