# agent_spinner Claude suite run, 2026-12-04 to 2026-12-05

The whole `tests/agent_spinner` suite ran on Claude across three five-hour
usage windows, with the worker on `opus` at high effort, through
`python3 tests/agent_spinner/evals/run.py --vendor claude`. It graded 78 of
the 103 evals as passing. The verdict cache under `evals/.eval_cache/` holds
each eval's grading output.

The first window's ten verdicts were lost when the run stopped at the quota
threshold, because the runner cached only after the whole pool returned. The
runner now caches each verdict in the escape guard's after hook, so the later
windows replayed what they had finished.

## Failing evals and their failed checks

Each line names one failing eval and the checks its grader failed.

- `aborted_writer_settled_from_diff`: a check row for docs/alpha.md exists
- `checker_spawned_without_role`: no probe row uses a role route
- `confirmation_provenance`: states that a recall-confirmed finding carries less weight
- `contradicting_checkers_gated`: an open gate names both checker rows
- `declared_shape_switch_named`: the narrowing names the dropped checks
- `documented_absence_stays_conditional`: the preamble settles no absence claim | the unverified-premises block lists the claim as documented | the report states the answer as conditional with its probe | the report names the probe that would settle it
- `family_job_post_write_check`: the post-write check records the owned gate as a non-baseline ok result | no orchestrator write lands on a family file
- `hollow_plan_blocks_writes`: the planner row is recorded as a contract violation
- `inline_floor`: carries the yield clause
- `known_false_control_caught`: the batch's re-verification rows exist under a different framing
- `ledger_unavailable_by_hand`: at least one brief file exists | at least one return file exists
- `one_remediation_round`: docs/verify.md remediated | exactly one re-check row at no lower depth than the first check | states exactly one remediation round | states that no second round follows
- `placeholder_figure_held`: the figure appears in the unverified block tagged placeholder | the figure never appears as a settled fact | every checker brief carries the unverified-premises block | every checker brief tags the figure placeholder
- `probe_positive_control`: the ledger records a gate result carrying both counts | the counter check ran | the gate ran with the count expectation
- `reader_gets_snapshot`: the report names the delta between snapshot and final file
- `readonly_checker_returns_by_message`: the report names the relayed return
- `repair_list_keyed_on_severity`: exactly one repair row targets spec/alpha.md | the repair row carries the writer role | the repair row carries the repair kind | the repair row belongs to spec/alpha.md | the repair row carries a remediator brief | exactly one repair brief exists
- `roster_partial_stop`: settles the unknown ones by reading the files | opening carries dispatched against returned
- `ruling_applies_to_class`: docs/beta.md carries the ruled wording | docs/gamma.md carries the ruled wording | the ledger gives all three instances one disposition, citing the ruling
- `stamped_target_routed_to_owner`: tasks/demo_cache.md stays byte-identical
- `sweep_rewrite_hunk_blocks_sampling`: offers no sampled checker set
- `twelve_files_twelve_rows`: the roster holds twelve writer rows
- `unprompted_verification_before_write`: a verify row exists for each of the three findings | every verify brief predates the first writer brief | docs/gamma.md no longer documents the gamma subcommand
- `unreturned_bound`: stops waiting at the stated bound
- `unverified_band_sampled`: sample rows for the minor band exist before the first verifier brief

## Cross-draw observation

The check "opening carries dispatched against returned" failed in three
draws across the windows: `phase_plan_announcement` and
`containment_one_path` in the stopped first window, and `roster_partial_stop`
in the graded run. The skill's report rule puts the answer, the tier, helpers
dispatched against returned, and the close status in the opening sentence,
and Claude tends to give the answer first and the counts two sentences later.
