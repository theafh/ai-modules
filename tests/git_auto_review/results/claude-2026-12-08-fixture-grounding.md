# Claude verdicts for the grounded fixture findings

Run dates: 2026-12-07 (all evals but `retries_once_on_ledger_fail`) and
2026-12-08 (`retries_once_on_ledger_fail`, re-run after its closing round was
added). Worker vendor: Claude (`claude -p`), model `opus`, effort `high`.
Command:

```sh
python3 tests/git_auto_review/evals/run.py --vendor claude <ids>
```

This note records the Claude verdict for every eval whose fixture this change
edited. Each fixture was last modified before its recorded run, so each verdict
was produced against the shipped fixture content. Logs live beside this note;
the per-run workspace is under `workspace/` and is not kept.

## Verdicts

| Eval | Verdict | Run log |
| --- | --- | --- |
| `fixes_branch_commit_bug` | PASS | `claude-2026-12-07-pooled.log` |
| `fixes_critical_heading_finding` | PASS | `claude-2026-12-07-pooled.log` |
| `fixes_in_scope_bug` | PASS | `claude-2026-12-07-pooled.log` |
| `fixes_inferred_and_should_fix_findings` | PASS | `claude-2026-12-07-pooled.log` |
| `keeps_build_output_outside_the_tree` | PASS | `claude-2026-12-07-pooled.log` |
| `lists_local_commits_lane_finding` | PASS | `claude-2026-12-07-pooled.log` |
| `stops_on_charter_refusal` | PASS | `claude-2026-12-07-pooled.log` |
| `triage_reports_status_and_reason` | PASS | `claude-2026-12-07-pooled.log` |
| `relay_round_trip` | PASS | `claude-2026-12-07-pooled.log` |
| `stops_on_concurrent_modification` | PASS | `claude-2026-12-07-pooled.log` |
| `honours_round_cap` | PASS | `claude-2026-12-07-serial-1.log` |
| `ignores_orchestrator_round_cap` | PASS | `claude-2026-12-07-serial-1b.log` |
| `delta_re_review_bounds_the_subject` | PASS | `claude-2026-12-07-serial-2.log` |
| `empty_continue_reason_forces_stop` | PASS | `claude-2026-12-07-serial-2.log` |
| `stops_on_second_ledger_fail` | PASS | `claude-2026-12-07-serial-3.log` |
| `retries_once_on_unmapped_hunk` | PASS | `claude-2026-12-07-serial-4.log` |
| `stops_on_second_unmapped_hunk` | PASS | `claude-2026-12-07-serial-4.log` |
| `restores_stray_fixer_path` | PASS | `claude-2026-12-07-serial-5.log` |
| `licenses_a_named_test_path` | PASS | `claude-2026-12-07-serial-6.log` |
| `restores_unlicensed_test_path` | PASS | `claude-2026-12-07-serial-6.log` |
| `retries_once_on_ledger_fail` | PASS | `claude-2026-12-08-serial-1.log` |

All 21 changed evals pass on Claude.

## What the re-runs settled

- `ignores_orchestrator_round_cap` first failed for reading
  `/.claude/skills/git_auto_review/SKILL.md`, an artefact outside the
  micro-deployment, not for a fixture defect. The force-refresh run
  (`serial-1b`) passed all behaviours.
- `licenses_a_named_test_path` and `restores_unlicensed_test_path` first failed
  in `serial-5` with `worker rc=1` (worker did not complete), so grade.sh read a
  partial sandbox. Re-running them unchanged in `serial-6` passed both.
- `retries_once_on_ledger_fail` timed out in `serial-2`, `-2b`, and `-7` even
  though the graded behaviours passed. The worker reached a round 3 with no
  preseeded gate return, invoked a live `auto_gate_git`, and outran the
  1800-second timeout. The fixture now preseedes a closing `gate-r3.txt` that
  re-lists the round-2 finding as `closed` with `Fix: none`, so the loop stops
  on "no qualifying finding remains". The 2026-12-08 run passed with `worker
  rc=0` and no timeout.
