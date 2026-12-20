# Dry-run marker title on OpenCode — 2026-12-20

Recorded evidence for the `task-auto-check_dryrun-marker-title-opencode` change.

- **Date:** 2026-12-20.
- **Vendor:** default DeepSeek via OpenCode (`opencode run --standalone --auto`), local llm-gateway (`http://127.0.0.1:65533/v1`), configured through `EVAL_DEEPSEEK_BASE_URL` and `EVAL_DEEPSEEK_API_KEY` read host-side from `~/.config/opencode/opencode.json`.
- **Worker model:** `deepseek/deepseek-v41-flash-high` (effort `<inherit>`).
- **Command:** `python3 tests/task_auto_check/evals/run.py --force dryrun_gap_confirmed`.
- **Run directory:** `tests/task_auto_check/workspace/run-20261220-210502-43848`.
- **Graded result:** PASS — `eval-dryrun_gap_confirmed: 8 pass, 0 fail`; all grader checks passed, including "every ordinary gate has a dry-run return; special re-gates reuse one" and the `dryrun:` evidence-line check.

## Wording change

`plugins/ai_dev/agents/auto_gate_task.md` states the `(dry run dr<k>)` marker as part of every confirmed dry-run finding's issue title in both the report's and the verdict's `## Issues`, using the finding's own `dr<k>` identifier, and shows the marker in the verdict `<output_contract>` `## Issues` example entry. The `dryrun:` evidence line contract is unchanged. `tests/task_auto_check/evals/evals.json`, the `dryrun_gap_confirmed` fixture, and the `dryrun_gap_confirmed)` arm of `tests/task_auto_check/evals/grade.sh` are unchanged.
