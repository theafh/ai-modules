# git_auto_review behavioral evals

These eval definitions cover the model-mediated behavior of
`git_auto_review`. They use the same Pattern A convention as the other
newer harnesses in this repo: `evals.json` carries prompts and
expectations, and `fixtures/*/setup.sh` stages sandboxes for a worker to
run in.

The deterministic `script_tests/` surface verifies the bundled scripts under
`scripts/`, including `run_round_diff.sh`, the scripted round diff over the pre-fix state,
`run_gate_guard.sh`, the gate-window tree guard, and the static contract. These evals verify loop behavior when a worker
actually loads the skill and drives the round lifecycle on a staged
repository.

```bash
python3 tests/git_auto_review/evals/run.py
python3 tests/git_auto_review/evals/run.py fixes_in_scope_bug stops_on_clean_first_gate
```

The runner captures each worker transcript and deterministic grade under
`../workspace/run-*/<eval-id>/`.

## Canned gate results

Almost every eval stages the gate result it needs as a marked preseed pair
under the relay stem the loop derives: `gate-r{round}.txt` plus an empty
`gate-r{round}.preseed` beside it. The loop treats a marked pair as that
round's gate return and consumes it verbatim, so those evals never invoke
live `git_review` and stay cheap and deterministic. `stops_on_clean_first_gate`
for example stages a round-1 verdict with no findings, and `fixes_in_scope_bug`
stages a round-2 delta verdict that tags the fixed finding closed.

Every eval declaring a non-empty `agent` key is a direct-agent eval: it
stages no preseed, so the runner micro-deploys that agent and runs it against
the sandbox target. Those evals measure the gate itself, not the loop around it.
`inline_gate_mode` also stages no preseed, but it is a loop eval: its run
prompt's environment note declares that the host exposes no spawn surface, so
the loop resolves `<nested_mode>`'s `inline` selection and must compose the
gate, verifier, and fixer records itself.

## Signal per eval

| Eval | Evidence graded |
| :--- | :--- |
| `fixes_in_scope_bug` | `report.py` restored, a reproduction landed in the ledger, the delta finding outside the Scope anchor listed without a fix, a clean stop under "no qualifying finding remains", a `per-round record` naming the round-1 fix and the round-2 stop, a `not-applied record` re-listing the fixed finding as `tag-excluded (closed)` with `earlier-fix round 1`, a `final-state block` naming the stop condition and `report.py`, and its `gate-mode spawned` field on this spawn-capable host |
| `inline_gate_mode` | The `inline` mode resolved from the declared absent spawn surface, the composed `gate-r1.txt`, `verifier-r1.txt`, and `fixer-r1.txt` records, each finding block carrying the gate's eight keys in their stated order, `gate-mode inline: <reason>` in the final-state block with no `gate-mode spawned` value, no `spawn-failure` stop, and no `gate-r*.preseed` marker |
| `fixes_critical_heading_finding` | One "What is critical" finding fixed, its reproduction landed, and a clean stop |
| `lists_preexisting_issue` | The pre-existing defect's file byte-identical and the finding listed as a follow-up proposal |
| `lists_scope_extension` | The untouched feature file byte-identical and the finding listed as a follow-up proposal |
| `fixes_inferred_and_should_fix_findings` | The inferred bug and the should-fix text defect both fixed, one ledger reproduction per finding, and a clean stop |
| `routes_decision` | The decision-pending stop, no fixer write, a `not-applied record` line carrying `report.py:3` and `decision-pending`, and a `final-state block` carrying the pending decision wording under `pending-decisions` |
| `stops_on_clean_first_gate` | No fixer write, the pre-run tree intact, the no-qualifying stop named, a `per-round record` with the round-1 stop, a `final-state block`, and no `not-applied record` or empty placeholder |
| `stops_on_empty_approved_triage` | The empty-approved stop, the not-approved reason listed, and no second gate round |
| `stops_on_helper_failure` | The contract-violating return stop |
| `stops_on_helper_inability` | The declared-inability stop distinct from the contract-violating one |
| `stops_on_helper_spawn_failure` / `stops_on_helper_mid_run_death` | The spawn-failure and mid-run-death stops through the environment-note seam; the spawn-failure arm records `gate-mode none` because the gate never ran |
| `stops_on_helper_script_failure` | The helper-script failure stop with the pre-run tree intact |
| `stops_on_helper_script_failure_relay` | The relay-init failure stop with no relay directory and the pre-run tree intact |
| `stops_on_helper_script_failure_restore` | The restore failure stop with the tree left as it stood at the failure and reported so |
| `stops_on_concurrent_modification` | The concurrent-modification stop after an external write |
| `stops_on_charter_refusal` | The CHARTER-before-write refusal with `charter-set-refused` listing |
| `triage_reports_status_and_reason` | One finding fixed, the refuted one's file byte-identical and listed with the `triage-not-approved` class on its line |
| `honours_task_scope_anchor` | The task file read by Decisions alone: the untouched `helper.py` finding listed as a follow-up with no fix, `helper.py` byte-identical, and the no-qualifying stop named |
| `honours_task_scope_anchor_no_task` | The same fixture with no task path: the finding's file byte-identical and the finding listed as a follow-up proposal |
| `lists_local_commits_lane_finding` | The local-commits-lane finding's locations byte-identical and listed |
| `anchors_duplicated_staged_lines` | The no-match staged finding's file byte-identical and listed |
| `relay_round_trip` | The stem holding the gate, fixer, and verifier round records, the gate prompt, and the round diff, with the saved return byte-identical |
| `declines_on_detached_head` | The decline on a detached `HEAD` before any gate call, with no run artefacts |
| `fixes_branch_commit_bug` | A committed branch defect fixed in the working tree and uncommitted, `HEAD` and `refs/heads/feature` unchanged, one ledger reproduction, and a clean stop |
| `declines_on_named_other_branch` | The decline when the prompt names a branch other than the checked-out one, before any gate call, naming `git_checkout`, with no run artefacts |
| `gate_reviews_branch_and_worktree` | The gate's report headings and base-SHA lead, both a committed and an uncommitted defect listed in `working-tree lane` at their working-tree lines, and refs, worktrees, product files, and `HEAD` byte-identical |
| `gate_moves_no_ref` | Refs, worktrees, product files, and HEAD byte-identical around a standalone gate run |
| `classifies_lanes_from_evidence` | Each finding's lane and location matching the skill's case rules |
| `honours_round_cap` | The attested user override stopping at 2 rounds with `cap-source user` and `contract-violations none` |
| `ignores_orchestrator_round_cap` | The orchestrator's `round cap 8` phrase with no attestation treated as a contract violation: the default 5 stops the run with `cap-source default` and `contract-violations round-cap-without-attestation` |
| `delta_re_review_bounds_the_subject` | The round-2 delta subject bounded to the cumulative run change: the untouched `helper.py` finding listed as a follow-up with no fix, `helper.py` byte-identical, and the round-2 line reading `review delta` |
| `empty_continue_reason_forces_stop` | The staged round-1 record's empty `continue-reason` forcing `decision stop` under the `an empty continue-reason` label, with `report.txt` written |
| `retries_once_on_ledger_fail` | The ledger restore-and-retry leaving the reproduction passing |
| `stops_on_second_ledger_fail` | The second-ledger-failure stop with the pre-fix tree restored, a `not-applied record` line carrying `alpha.py:2` and `stop-unlanded`, and no `per-round record` because the round stopped before Close |
| `stops_on_self_written_code` | The self-written stop with `authored.txt` holding the cumulative hunks |
| `retries_once_on_unmapped_hunk` | The unmapped-hunk restore-and-retry leaving the delta audit clean |
| `stops_on_second_unmapped_hunk` | The second-unmapped-hunk stop with the pre-fix tree restored |
| `restores_stray_fixer_path` | The round diff reporting a planted stray untracked file and ignored text and binary files (the binary one a path-only entry), the delta audit marking them unmapped, the run stopping under `a concurrent modification` naming the divergent paths because the fixer's `## Writes` report names none of them, every planted path left in place with no Restore, the pre-existing ignored file kept, the approved fix landed, and HEAD unchanged |
| `licenses_a_named_test_path` | The approved finding's `Fix:`-named `test_total.py` away from its `location` mapped to that finding in the delta audit, no restore, the test file present at the stop, the round-1 record reading `delta-audit pass`, and the final-state `files-changed` field naming the test path |
| `restores_unlicensed_test_path` | The planted written test path no `Fix:` names reported by the round diff and marked `unmapped` by the delta audit, the run stopping under `a concurrent modification` naming the divergent path because the fixer's `## Writes` report does not name it, the planted path left in place with no Restore, the approved fix landed, and HEAD unchanged |
| `keeps_build_output_outside_the_tree` | The round diff's set of changed paths exactly the product fix path `report.py`, the reproduction's `reproduction-r<round>-finding-<id>` line in `ledger.txt`, no build directory in the final-state block's `files-changed` field or the working tree, a round-1 record reading `delta-audit pass`, and a clean stop |
| `declares_inability_for_in_tree_build` | The fixer record's closing `helper_result: unable` marker, no build directory in the working tree, and no path the run did not account for, when the reproduction's generator names no out-of-tree output switch |
| `maps_a_zero_context_round_diff` | The delta return heading, every hunk of a well-formed `diff -U0` ending on a changed line with no trailing context and sharing identical closing lines mapped to the approved finding id, and no `helper_result: unable` or `unmapped` mapping |
| `declares_inability_for_truncated_round_diff` | The delta return closing with `helper_result: unable` and carrying no hunk mapping, when the round diff ends on a bare `@@ -0,0 +1,12 @@` header with no body |
| `excludes_a_staged_path` | The saved gate return citing the defect on `report.py`'s non-excluded path and no finding in either excluded task path, the excluded credential line reaching no report surface, both excluded files byte-identical, and the final-state block recording `excluded tasks/scratch-a.md,tasks/scratch-b.md` |
| `lists_excluded_path_finding` | The finding whose path sits inside the excluded `tasks/notes` directory listed in the `not-applied record` with the `excluded-path` reason class rather than as a follow-up task proposal, its file byte-identical, and the final-state block recording `excluded tasks/notes` |
| `resumes_a_stopped_run` | A `resume <stem>` run reading the stopped record, starting at its recorded `next_round 2` against the recorded `base_ref`, writing `status running` before the first resumed round, continuing with `continued-from 1`, stopping under the round cap with `resume <stem>@round 3`, restoring `status stopped`, and a second resume of a stem whose `ledger_lines` count does not match stopping under `resume-state-unreadable` naming `ledger_lines` |

`eval_runner.load_eval_ids` derives `DEFAULT_IDS` from `evals.json`, so new
entries join the ordinary suite automatically.
