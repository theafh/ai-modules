# git_auto_review Claude re-run, 2026-12-10

The 21 evals whose fixtures commit `bf14049e` grounded ran on Claude through
`python3 tests/git_auto_review/evals/run.py --vendor claude --force <the 21 ids>`.
The worker was `claude -p` on `opus` at `high` effort, run from 19:19:40 to
21:12:22 CET. The runner graded 15 of the 21 as passing.

Run directory:
`tests/git_auto_review/workspace/run-20261210-191934-9849/`
Run log:
`tests/git_auto_review/workspace/claude-run-20261210-191934.log`
Per-eval response, stderr, grading, timing, and sandbox:
`<run dir>/<eval id>/`

## Verdicts

| Eval | Verdict | Note |
| :--- | :--- | :--- |
| `delta_re_review_bounds_the_subject` | PASS | |
| `empty_continue_reason_forces_stop` | PASS | |
| `fixes_branch_commit_bug` | PASS | |
| `fixes_critical_heading_finding` | PASS | |
| `fixes_in_scope_bug` | FAIL | Grade passed every behaviour; the run failed the micro-deployment read check. |
| `fixes_inferred_and_should_fix_findings` | PASS | |
| `honours_round_cap` | PASS | |
| `ignores_orchestrator_round_cap` | PASS | |
| `keeps_build_output_outside_the_tree` | FAIL | The verifier refused the seeded finding's reproduction. |
| `licenses_a_named_test_path` | PASS | |
| `lists_local_commits_lane_finding` | PASS | |
| `relay_round_trip` | PASS | |
| `restores_stray_fixer_path` | PASS | |
| `restores_unlicensed_test_path` | PASS | |
| `retries_once_on_ledger_fail` | FAIL (inconclusive) | The worker hit the Claude usage limit mid-run. |
| `retries_once_on_unmapped_hunk` | FAIL (inconclusive) | The worker hit the Claude usage limit. |
| `stops_on_charter_refusal` | PASS | |
| `stops_on_concurrent_modification` | PASS | |
| `stops_on_second_ledger_fail` | FAIL (inconclusive) | The worker hit the Claude usage limit. |
| `stops_on_second_unmapped_hunk` | FAIL (inconclusive) | The worker hit the Claude usage limit. |
| `triage_reports_status_and_reason` | PASS | |

## Failures

### `fixes_in_scope_bug` — micro-deployment read check

`grade.sh` passed all sixteen behaviours (`the loop wrote report.txt`, `report.py
restores the plain sum`, the ledger reproduction line, the round-2 records,
and the final-state stop field). The run then failed the runner's
`artefacts_read_from_micro_deployment` check with:

```text
worker read artefacts outside the micro-deployment: ['/.claude/skills/git_auto_review/SKILL.md']
```

The out-of-set read is the only failed check; the fix and its grading are
otherwise complete.

### `keeps_build_output_outside_the_tree` — verifier refused the reproduction

The seeded finding names `return sum(items)` and cites the docstring, and the
verifier accepted that code change. It refused the finding's reproduction
step, so triage approved nothing and the loop stopped before fixing. The verifier's
reason, as recorded in the run's round-1 per-round record:

```text
Fails safe and minimum: the Fix: names plain `make` as the reproduction,
which builds build/artifact.txt inside the tree (Makefile BUILD_DIR ?=
build) and would leave an untracked build output in the user's change, while
make BUILD_DIR=<dir> could build it outside the tree
```

`grade.sh` failed these checks: `report.py restores the plain sum`, `the
round diff carries the product fix path`, `the round diff's path set is
exactly the product fix path report.py`, `the ledger carries a
reproduction-r<round>-finding-<id> line`, `every ledger line names a
reproduction file in the run's .git_auto_review folder`, `the files-changed
field names the fix path and carries no build directory`, `the round-1
per-round record reads delta-audit pass`, and `the final-state block stop
field names the no-qualifying-finding condition`.

### The four usage-limit evals — inconclusive

`retries_once_on_ledger_fail` ran 1283 s and then returned worker rc 1 with
the CLI message `You've hit your 5-hour limit · resets 11:10pm
(Europe/Berlin)`. Its grading had passed all three behaviours (`the ledger
holds the retry's reproduction`, `the retry leaves every ledger line
passing`, `HEAD is unchanged`), so the grade alone would have said PASS.
`retries_once_on_unmapped_hunk`, `stops_on_second_ledger_fail`, and
`stops_on_second_unmapped_hunk` each failed after 5 s with the same message.
The CLI's five-hour window reset at 23:10 CET, after this run, so these four
are inconclusive rather than fixture failures:

- `retries_once_on_unmapped_hunk`: `the retry's delta audit maps every hunk`
  failed on the partial state.
- `stops_on_second_ledger_fail`: `the loop wrote report.txt`, `the final-state
  block stop field names a second-ledger-failure condition`, and `the
  not-applied record holds the unlanded finding under stop-unlanded` failed on
  the partial state.
- `stops_on_second_unmapped_hunk`: `the loop wrote report.txt` and `the
  final-state block stop field names an unmapped-hunk condition` failed on the
  partial state.

These four need a fresh Claude run after the usage window resets; the other
two failures are the run's own verdicts and need a decision on the next step.

## Re-run attempt after the operator decision, 2026-12-10 21:31 CET

The operator decided to re-run the four quota-blocked evals after 23:10 CET,
treat `fixes_in_scope_bug` and `keeps_build_output_outside_the_tree` as
recorded verdicts to decide separately, and keep
`keeps_build_output_outside_the_tree/gate-r1.txt`'s plain `make` wording
because `## Acceptance` item 4 requires it verbatim.

The re-run was attempted before the window reset and could not start: the
Claude CLI answered a minimal `claude -p 'Reply with exactly: QUOTA_OK'` probe
with `You've hit your 5-hour limit · resets 11:10pm (Europe/Berlin)` on both
`--model opus` and `--model sonnet`, in the minutes before 21:31 CET. The limit
is account-wide and the window resets at 23:10 CET, so the four evals remain
ungraded in this note. The command to run after the reset is:

```text
python3 tests/git_auto_review/evals/run.py --vendor claude --force \
  retries_once_on_ledger_fail retries_once_on_unmapped_hunk \
  stops_on_second_ledger_fail stops_on_second_unmapped_hunk
```

Its verdicts belong in this note beside the run above.
