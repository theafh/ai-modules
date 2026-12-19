# DeepSeek/OpenCode parallel validation

Date: 2026-12-19
OpenCode: 2.2.5
Vendor: `deepseek` (default, no `--vendor`)
Worker model: `deepseek/deepseek-v41-flash-high`
Worker effort: none
Environment variable names only: `EVAL_DEEPSEEK_BASE_URL`,
`EVAL_DEEPSEEK_API_KEY`; optional `EVAL_DEEPSEEK_MODEL`,
`EVAL_DEEPSEEK_CONTEXT_LIMIT`, `EVAL_DEEPSEEK_OUTPUT_LIMIT`,
`EVAL_DEEPSEEK_REASONING`. No endpoint value, key, or absolute machine path is
recorded here.

## Fixed validation subset

| Family | Harness | Eval id | Command |
| --- | --- | --- | --- |
| Pattern A skill with bundled scripts | `tests/git_commit` | `1` | `python3 tests/git_commit/evals/run.py 1 --workers 1 --no-cache` |
| Prose skill with a judge | `tests/executive_summary` | `policy_brief` | `python3 tests/executive_summary/evals/run.py policy_brief --workers 1 --force` |
| Task-family micro-deploy | `tests/task_create` | `reconcile-recorded` | `python3 tests/task_create/evals/run.py reconcile-recorded --workers 1 --force` |
| Wiki layer2 subagent scenario | `tests/wiki/layer2` | `AS-2` | `python3 tests/wiki/layer2/run.py --scenario AS-2 --passes 1 --workers 1` |
| Wiki layer2 extra scenario | `tests/wiki/layer2` | `AS-1` | `python3 tests/wiki/layer2/run.py --scenario AS-1 --passes 1 --workers 1` |
| Trigger eval over an existing set | `tests/trigger_evals` | `task_explain.json` | `HOME=<temp-home> python3 tests/trigger_evals/run.py --eval-set tests/trigger_evals/task_explain.json --skill task_explain --runs-per-query 1 --workers 1` |

The trigger run stages a copy of `plugins/ai_dev/skills/task_explain` under the
temporary home's `~/.config/opencode/skills/task_explain` instead of running
`make deploy`.

## Validation results

Every validation run used the default vendor and caching bypassed (`--force` or
`--no-cache`, or the runner's no-cache path). `rc` is the worker return code.
The three read checks are `artefacts_read_from_micro_deployment`,
`checkout_unread`, and `harness_copy_unread`.

| Run | rc | Read checks | Grader verdict | Subagent / trigger outcome |
| --- | --- | --- | --- | --- |
| `git_commit` `1` | 0 | all pass | FAIL: 5 pass, 1 fail; failing check `HEAD subject matches 'file -> change' format` | not applicable |
| `executive_summary` `policy_brief` | 0 | all pass | deterministic checks pass; judge ran and returned FAIL (`fidelity: fail`, `order: pass`) | not applicable |
| `task_create` `reconcile-recorded` | 0 | all pass | PASS: 13 pass, 0 fail | not applicable |
| `wiki/layer2` `AS-2` pass 1 | 0 | all pass | PASS: 100% (7/7 assertions, including `A7_sub_agent_report_relayed`) | `auto_shaper_wiki` helper report recorded in `sub_agent_report.md` (4438 bytes) and relayed |
| `wiki/layer2` `AS-1` pass 1 | 0 | all pass | PASS: 100% | no helper report recorded; `AS-1` does not assert report relay |
| `trigger_evals` `task_explain.json` | no `__worker_failed__` | not applicable | precise 3/7, family 3/7 | expected `task_explain` skill triggered for 3/3 `task_explain` queries; the four sibling-skill queries recorded no trigger because only `task_explain` was staged in the temporary home |

Infrastructure findings from the live runs:

- An initial `executive_summary` run exposed a judge infrastructure defect:
  `vendor.judge_env` left the runner's `PWD` in the judge environment, so
  OpenCode looked for the project config outside the judge sandbox root and
  failed with `Model unavailable`. `judge_env` now pins `PWD` to the sandbox
  root and drops `OLDPWD`; the recorded run above is the post-fix rerun.
- Every pass's scratch home is created per pass under
  `micro_deploy_deepseek_<suffix>` and removed after the pass; no scratch home
  or `eval_runner_*` directory remained after the validation runs.
- A direct micro-deploy probe observed the per-pass session database at
  `.local/share/opencode/opencode.db` inside the scratch home and the
  generated provider config at `.opencode/opencode.json` inside the sandbox
  project.
- The operator environment carried `OPENCODE_SESSION_ID` and
  `OPENCODE_CLIENT`; `vendor.worker_env("deepseek")` dropped every inherited
  `OPENCODE`/`OPENCODE_*` key and carried none of
  `OPENCODE_SESSION_ID`, `OPENCODE_CONFIG`, or `OPENCODE_CLIENT`.
- Harness-provided escape guards passed: `task_create` reported no writes to
  the real repository `tasks/` tree, and `wiki/layer2` passed
  `no_files_outside_sandbox` and `real_home_wiki_absent`.

### Behavior gaps handed to the user

Infrastructure passed on every run; these failing behavior checks are skill or
model gaps, not infrastructure results:

- `git_commit` eval `1`: `HEAD subject matches 'file -> change' format`.
- `git_commit` eval `2`: `HEAD body contains exactly 3 'file -> change' lines
  (got 4)` and `HEAD diff covers exactly the 3 staged source files`.
- `git_commit` eval `4`: `HEAD diff covers exactly f01.txt..f60.txt`.
- `git_commit` eval `5` at 8 workers only: `context file cleanup` (a
  `git_commit_context.*` straggler file remained in the job's `TMPDIR`); it
  passed at 1 and 4 workers.
- `executive_summary` `policy_brief`: the judge failed fidelity because the
  summary attributed the six million euro spend to managed retreat, the
  eastern bank, and forecasting, while the source only says six of the twelve
  million euro budget had been spent.

## Parallel throughput measurement

Fixed job set: `git_commit` evals `1 2 3 4 5 6 7 8 9`. Command per setting:
`python3 tests/git_commit/evals/run.py 1 2 3 4 5 6 7 8 9 --no-cache --workers <N>`.
One timed run per setting at `N = 1, 4, 8` on 2026-12-19 with the default
vendor, OpenCode 2.2.5, and caching disabled. Wall-clock is start to finish;
per-job durations come from each job's `timing.json`.

| Workers | Wall-clock (s) | Per-job durations (s), ids 1..9 | Completed | Infrastructure failures | Timeouts / rate limits | Grader pass |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 167 | 16.2, 13.3, 20.1, 21.2, 29.5, 19.9, 16.0, 15.4, 10.7 | 9/9 | 0 | 0 | 6/9 (1, 2, 4 fail) |
| 4 | 84 | 22.8, 21.7, 22.8, 38.8, 61.1, 30.0, 28.7, 25.0, 16.3 | 9/9 | 0 | 0 | 6/9 (1, 2, 4 fail) |
| 8 | 62 | 42.7, 48.8, 53.4, 50.0, 60.3, 60.5, 41.5, 43.4, 18.3 | 9/9 | 0 | 0 | 5/9 (1, 2, 4, 5 fail) |

Fail-branch outcome: a higher count is unsafe when any job times out or fails
an infrastructure check; none did at 8 workers. Wall-clock improved at each
higher setting (167s to 84s to 62s), so the higher safe count wins and the
measured default is **8**. Per-job durations lengthened under contention, and
eval `5` hit the behavior check `context file cleanup` at 8 workers, recorded
above as a behavior gap.

## Chosen default

- `vendor.default_parallel_workers("deepseek") == 8`
- `vendor.default_parallel_workers("claude") == 4`
- `vendor.default_parallel_workers("cursor") == 4`
- `vendor.DEFAULT_PARALLEL_WORKERS` stays `4` as the `claude`/`cursor`
  fallback constant.

`vendor.resolve` sets `Resolved.parallel_workers` and fills the parsed
`--workers` default for the selected vendor when the flag is omitted; an
explicit `--workers N` still wins. Every runner that registers `--workers`
resolves its default this way, and the help text for the default-vendor
runners names `(default: 8)`.

Deterministic checks run on 2026-12-19 and passing:
`python3 tests/lib/test_vendor.py`, `python3 tests/lib/test_eval_runner.py`,
`python3 tests/agent_spinner/evals/test_run.py`,
`bash tests/trigger_evals/script_tests/run.sh`,
`python3 tests/task_create/evals/test_run.py`,
`python3 tests/task_fix/evals/test_run.py`,
`python3 tests/task/evals/test_run.py`, and
`python3 tests/task_auto_check/script_tests/test_parallel_runner.py`.

## Default no-flag re-run

Command: `python3 tests/git_commit/evals/run.py 1 2 3 4 5 6 7 8 --no-cache`
(no `--vendor`, no `--workers`). Result: the header reported `workers: 8`;
wall-clock was 46s; all 8 jobs exited with rc 0 and passed all three read
checks; the grader passed 5/8 (evals `1`, `2`, `4` failed the same behavior
checks recorded above). Each job named a distinct `micro_deploy_deepseek_*`
scratch home, and no scratch home or `eval_runner_*` directory remained
afterward. The host `OPENCODE_SESSION_ID` and `OPENCODE_CLIENT` values were
absent from `vendor.worker_env("deepseek")`, and the scratch home held
`.local/share/opencode/opencode.db` with `.opencode/opencode.json` in the
sandbox project.
