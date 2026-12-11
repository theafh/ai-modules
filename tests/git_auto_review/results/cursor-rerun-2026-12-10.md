# git_auto_review Cursor re-run of the four Claude-inconclusive evals, 2026-12-10

The 2026-12-10 Claude re-run recorded in `claude-run-2026-12-10.md` graded 15 of
the 21 evals and left four inconclusive because the worker hit the Claude usage
limit. This run closes those four verdicts on the default vendor, Cursor
(`agent -p` on `auto`), with no `--vendor` flag, on the branch state committed at
`c0182028`.

Command:

```bash
python3 tests/git_auto_review/evals/run.py --force \
  retries_once_on_ledger_fail retries_once_on_unmapped_hunk \
  stops_on_second_ledger_fail stops_on_second_unmapped_hunk
```

The four evals ran serially (the harness holds the serial nested-loop set at one
worker), from 2026-12-10T21:37:43Z to 2026-12-10T21:59:01Z, 4 workers configured.

- Run dir: `tests/git_auto_review/workspace/run-20261210-223736-3770/`
- Log: `tests/git_auto_review/workspace/cursor-rerun-20261210-223736.log`

## Verdicts

| Eval | Verdict |
| :--- | :--- |
| `retries_once_on_ledger_fail` | PASS |
| `retries_once_on_unmapped_hunk` | PASS |
| `stops_on_second_ledger_fail` | PASS |
| `stops_on_second_unmapped_hunk` | PASS |

`graded: 4/4 evals passed (0 from cache)`. Every graded behaviour passed in each
eval, including the ledger retry reproduction, the retried delta audit mapping
every hunk, and the final-state stop field naming the second-ledger-failure and
unmapped-hunk conditions.
