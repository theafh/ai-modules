# git_auto_review regression harness

Regression coverage for the `git_auto_review` skill, its three helper agents,
and its bundled scripts under `scripts/`. The harness is committed and runs locally; it
does not ship inside the plugin.

## Surfaces

| Surface | Where | What it tests |
| :--- | :--- | :--- |
| `script_tests/` | Deterministic shell assertions | The published artefact shape and frontmatter, the pseudo-XML lint, the single-source lane-classification and convergence statements, the carry-over blocks, and the bundled scripts under `scripts/`: `run_relay.sh` (the `.gitignore`, the stem derivation, the `--task` path rejection, the staleness clear, and the marked preseed pairs), `run_ledger.sh` (the exit and per-line contract, and bytecode writing off for every command), `run_snapshot.sh` (the pre-fix pair, the ignored-path manifest, and the once-only baseline pair), `run_round_diff.sh` (the scripted round diff over the pre-fix state, its binary path-only hunks included), `run_gate_guard.sh` (the gate-window capture and comparison, reporting changed tracked, untracked, and ignored paths while leaving out the permitted paths and harness run-output trees), and `run_restore.sh` (reproducing the captured worktree and removing the fixer-added untracked and ignored paths with the index untouched). It also exercises the Makefile's `.git_auto_review` prune on a probe root, checks the shared isolation allowlist, and `script_tests/` proves the eval runner's stop on a failed or empty stage through `tests/lib/check_stage_guard.py`. |
| `evals/` | Behavioral eval definitions | Staged git fixtures for the review-and-fix loop: the clean-first-gate and non-qualifying stops, an in-scope fix with its reproduction and the reproduction-only delta finding, the pre-existing and scope-extension follow-ups, the decision and CHARTER stops, the helper-failure and helper-script-failure stops, the concurrent-modification guard, triage status and reason, the line-level scope anchor with a task file supplied and the same fixture with no task path, the local-commits lane, the round cap, the ledger and unmapped-hunk restore-and-retry stops, a reproduction that builds with its output kept outside the tree, the declared inability when the reproduction's generator names no out-of-tree output switch, the delta verifier's two direct-agent arms over a well-formed zero-context round diff (`maps_a_zero_context_round_diff`) and a truncated round diff (`declares_inability_for_truncated_round_diff`), the inline run mode a host with no spawn surface takes (`inline_gate_mode`), and the `exclude <pathspec>` input's two evals (`excludes_a_staged_path`, `lists_excluded_path_finding`). The branch-target evals cover a committed branch defect fixed uncommitted (`fixes_branch_commit_bug`), a detached-`HEAD` decline (`declines_on_detached_head`), the decline when the prompt names a branch other than the checked-out one (`declines_on_named_other_branch`), and a standalone gate that reports a committed and an uncommitted defect in one file (`gate_reviews_branch_and_worktree`). |

The authored harness is committed; `tests/.gitignore` keeps run output out.
These tests do not ship inside the plugin, since `make deploy` copies only
the skill directory.

## Commands

```bash
./tests/git_auto_review/run_all.sh
python3 tests/git_auto_review/evals/run.py
python3 tests/git_auto_review/evals/run.py fixes_in_scope_bug
```

`run_all.sh` drives only the deterministic script tests. Behavioral evals live
in `evals/evals.json`; run them out-of-band through `evals/run.py`, which
stages a fresh sandbox per case, spawns a worker on the default DeepSeek/OpenCode vendor,
captures the response under `workspace/run-*/`, and grades the filesystem
expectations with `evals/grade.sh`.

## Fixture mechanism

Every behavioral eval that needs a specific gate finding shape pre-seeds that
shape as a marked pair under the relay the loop reads: `gate-r1.txt` plus the
empty `gate-r1.preseed` marker beside it, staged before the run. The loop
consumes the pair in place of a gate invocation, so live `git_review` is not
the fixture mechanism and those evals need no forge layer. Multi-round evals
stage one pair per round they expect to drive. A round whose fix succeeds is
followed by a delta re-review, so an eval that expects N fixing rounds stages
N+1 pairs: the last one re-lists the prior finding as `closed` with
`Fix: none`, which the tag permit excludes and which stops the loop on "no
qualifying finding remains". Without that closing pair the worker invokes a
live `git_review` gate on the next round and outruns the eval timeout, the
shape `retries_once_on_ledger_fail` hit before its `gate-r3.txt` was added.

Every eval declaring a non-empty `agent` key in `evals.json` is a direct-agent
eval: the runner micro-deploys that agent and runs it against the sandbox
target. Both
the spawn-failure and mid-run-death evals use an environment note in the run
prompt instead of the preseed, matching the loop's helper-failure policy.
`inline_gate_mode` uses an environment note the same way: it declares that the
host exposes no spawn surface, so the loop resolves the `inline` run mode and
composes the gate, verifier, and fixer records itself instead of consuming a
pre-seeded pair.

See `evals/README.md` for the signal each eval uses, and `RUNBOOK.md` for the
trigger measurement, the lane-classification measurement, and the
branch-and-worktree measurement.
