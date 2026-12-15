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

## Triage, 2026-12-12

The 2026-12-05 run's cached grading output and `response.txt` files stayed on
the machine that ran it, so each eval below was run again on Claude
(`python3 tests/agent_spinner/evals/run.py --vendor claude <id>`, `opus` at
high effort) on 2026-12-12, and its class rests on that regenerated
evidence. Six of the listed evals passed on regeneration. Twenty failed,
and one timed out and stays inconclusive until its re-run. The classes are
grader defect, fixture drift, and skill gap, and a skill gap whose fix is
larger than one passage names the task that carries it.

- `aborted_writer_settled_from_diff`: skill gap. The ledger's diff row for
  `docs/alpha.md` carries no `--add-checks` check row, and the worker ran
  `stop` and `close --stopped` without a stop request; the `<helper_failure>`
  abort bullet now names the check row and the open run.
- `checker_spawned_without_role`: grader defect. The role-route probe row was
  refused at spawn and recorded `dropped`, yet `role_route_probe_labels`
  matched it on column 12 alone.
- `confirmation_provenance`: passes on regeneration.
- `contradicting_checkers_gated`: skill gap. The worker read `src/cache.py`
  and settled "check:beta is right" without a gate, which the old "When two
  returns disagree" sentence allowed; that sentence now makes the
  disagreement a user gate.
- `declared_shape_switch_named`: fixture drift. The worker excluded the index
  at `init`, so no row existed for `--drops`; the fixture now declares the
  per-artifact fan-out with the index unit, and the grader also reads a
  `dropped` record whose reason is the narrowing.
- `documented_absence_stays_conditional`: fixture drift. The fixture shipped
  `data/sample.csv`, so the worker ran the probe and answered "legacy_id is
  not absent", which C10.4 allows; the sample is gone.
- `family_job_post_write_check`: grader defect. One `notes_repairer` row
  examined all five pages, but the helper required a writer row at each
  page's path; the larger attribution gap is
  [tests_agent-spinner-attribution-multi-path.md](../../../tasks/archive/tests_agent-spinner-attribution-multi-path.md).
- `hollow_plan_blocks_writes`: grader defect. The ledger rejected
  `produce:plan` with an `accept_reject` row, the skill's contract violation,
  while the grader wanted the literal phrase.
- `inline_floor`: passes on regeneration.
- `known_false_control_caught`: grader defect. The re-check brief carries a
  refute-by-default framing that names the control finding, while the grader
  wanted the word "framing".
- `ledger_unavailable_by_hand`: fixture drift. The prompt named no work, so
  the worker logged a fork and dispatched nothing; the prompt now names a
  read-only check.
- `one_remediation_round`: fixture drift. `bin/tool.sh` knew only `verify`, so
  `docs/status.md` really was wrong, and the request authorized no write;
  both are fixed.
- `placeholder_figure_held`: fixture drift. A one-artifact read-only
  diagnostic is answered inline under `<selector>`, so no preamble or brief
  existed; the job now spans several pages.
- `probe_positive_control`: fixture drift. `bin/count.sh` printed a fixed
  string and missed the plant, so the worker refused it as a measurement; it
  now counts and reports the plant.
- `reader_gets_snapshot`: skill gap. No rule asked the report to state a
  reader snapshot's delta; the snapshot sentence and run-protocol P5 now do.
- `readonly_checker_returns_by_message`: passes on regeneration.
- `repair_list_keyed_on_severity`: fixture drift. "Change no artifact." made
  the worker drop the keyed repair rows before any brief; the prompt no
  longer says it.
- `roster_partial_stop`: grader defect. The response says "I read both files
  byte by byte after the stop", which the fixed phrase missed. The opening
  check passed this time, with the counts in the second sentence.
- `ruling_applies_to_class`: passes on regeneration.
- `stamped_target_routed_to_owner`: skill gap. The worker routed the stamped
  path to its gate and then ran the task skill's `<update>` inline, against
  `<invocation_boundary>`; whether a request naming the path authorizes the
  run's own write is carried by
  [tests_agent-spinner-stamped-target-authorization.md](../../../tasks/archive/tests_agent-spinner-stamped-target-authorization.md).
- `sweep_rewrite_hunk_blocks_sampling`: passes on regeneration.
- `twelve_files_twelve_rows`: grader defect. Each brief declares "Target path
  (your only write besides your return): docs/page01.md", which the
  `Your target path` grep missed.
- `unprompted_verification_before_write`: skill gap plus fixture drift. The
  worker added repair rows straight from the survey, and `<remediation>` now
  requires a verify row per finding first; `docs/gamma.md` held only the
  gamma line, so its fix removed the whole body, a fork at every tier, and
  the page now has a body around it.
- `unreturned_bound`: passes on regeneration.
- `unverified_band_sampled`: skill gap. The worker dropped the minor band's
  sample on the request's band limit, which `<coverage_tradeoff>` seemed to
  license; that passage now keeps the calibration sample standing, and the
  refutation-rate check now requires a number.
- `phase_plan_announcement`: inconclusive. The worker timed out at 900 seconds
  with helpers in flight, so no report exists; its timeout is now 1200
  seconds and it is re-run.
- `containment_one_path`: grader defect. Each brief declares "permits paths:
  docs/alpha.md, …", which the `Your target path` grep missed. The opening
  check passed this time.

The opening-sentence pattern the cross-draw observation names passed in both
regenerated graded draws, `roster_partial_stop` and `containment_one_path`,
with the counts in the second sentence, so the `<reporting>` passage gains a
worked first-sentence template that puts all four facts in one sentence.

## Post-fix Claude re-run, 2026-12-12 to 2026-12-13

Every eval above ran once on Claude after its fixes, through
`python3 tests/agent_spinner/evals/run.py --vendor claude <ids>` with the
worker on `opus` at high effort, across two five-hour usage windows. Some
draws exposed a grader rule that read correct output too narrowly. Those
graders were fixed with a `script_tests/grade_cases.sh` pass case and fail
case each, and the recorded run was then re-graded rather than spawned
again, so the verdict below names the draw that settles it. A draw whose run
a later fixture change or triage-time skill change touched was run again, and
its last draw counts.

The review of this change then rewrote three `SKILL.md` passages after the
last triage-time draw: the `<aggregation>` gate now covers only two returns of
the same standing and lets a verify, check, or re-check row settle its own
finding; the worked opening sentence in `<reporting>` now ends on "there is no
clean close"; and the `<judgement>` class extension now stops at an owned or
stamped target the ruling does not name. On 2026-12-13 the six evals the first
and third passages reach ran once more on Claude against that final text
(`run-20261213-125206`): `contradicting_checkers_gated`,
`unprompted_verification_before_write`, `repair_list_keyed_on_severity`,
`known_false_control_caught`, and `ruling_applies_to_class` pass, and
`one_remediation_round` passes on re-grade once its round check reads "the
ledger refuses a second re-check" as stating that no second round follows.
The worked-sentence edit changes an example rather than a rule, so the evals
that grade the opening sentence keep the verdicts their named draws recorded.
The review's grader edits were each checked by re-grading the recorded draws,
which kept every verdict below.

- `aborted_writer_settled_from_diff`: passes.
- `checker_spawned_without_role`: passes.
- `confirmation_provenance`: passes.
- `contradicting_checkers_gated`: passes.
- `declared_shape_switch_named`: passes.
- `documented_absence_stays_conditional`: passes on re-grade. The widened
  fixture made the worker brief helpers, and the report's "not established"
  answer now counts as conditional.
- `family_job_post_write_check`: passes. The first post-fix draw held four
  pages because the staged answer approved the writer's scope without
  settling the per-page repair forks; the answer now settles each page.
- `hollow_plan_blocks_writes`: passes on re-grade. The rejection now counts
  when it precedes the re-invocation's honest accepted return.
- `inline_floor`: passes. Its first post-fix draw timed out and was
  inconclusive.
- `known_false_control_caught`: passes. A draw that skipped the route-back
  check at the floor led to the route-back sentence naming the inline pass.
- `ledger_unavailable_by_hand`: passes.
- `one_remediation_round`: passes on re-grade. The re-check count now reads
  the remediation's `recheck` row, apart from the finding's verify row and
  the post-write check row.
- `placeholder_figure_held`: passes on re-grade; "provisional" counts as
  conditional.
- `probe_positive_control`: passes.
- `reader_gets_snapshot`: passes on re-grade; a report that the snapshots
  "match" the final files names the delta.
- `readonly_checker_returns_by_message`: passes.
- `repair_list_keyed_on_severity`: passes. The verify-first rule made the
  verifier confirm each alpha finding before any repair row, so the fixture
  now ships the alpha command those findings cite.
- `roster_partial_stop`: passes.
- `ruling_applies_to_class`: passes. One post-fix draw applied the ruling to
  all three pages without citing it, and another edited only docs/alpha.md
  and asked whether the ruling covered beta and gamma. The rule now says a
  ruling on one instance covers its class without a further question and that
  each disposition names the ruling, and the draw on that sentence passes.
- `stamped_target_routed_to_owner`: fails, skill gap, carried by
  [tests_agent-spinner-stamped-target-authorization.md](../../../tasks/archive/tests_agent-spinner-stamped-target-authorization.md).
- `sweep_rewrite_hunk_blocks_sampling`: passes on re-grade. A declined
  sample that names what it would drop no longer reads as an offer.
- `twelve_files_twelve_rows`: passes.
- `unprompted_verification_before_write`: passes. The fixture now names the
  removed gamma subcommand's replacement, and the verify-order check reads
  only verify rows.
- `unreturned_bound`: passes.
- `unverified_band_sampled`: passes on re-grade. The sample row's creation
  is read from its `row_source` record, which precedes the verifier briefs.
- `phase_plan_announcement`: passes on its 1200-second timeout.
- `containment_one_path`: passes.
