# git_review behavioral evals

The evals in `evals.json` over the fixtures under `evals/fixtures/`, driven by
`run.py`, which spawns one vendor worker per eval, the DeepSeek/OpenCode `opencode run`
worker by default, and grades the result with `grade.sh`. Each eval is one job in the shared pool from
`tests/lib/eval_runner.py` (`--workers`, default 4,
`vendor.DEFAULT_PARALLEL_WORKERS`, each job with its own `TMPDIR`), and every
eval stages its own sandbox root.
The schema is skill-creator's canonical `evals.json`
(`{id, prompt, expected_output, files, expectations[]}`) plus an optional
`dependencies` object for the verdict cache. `dependencies` maps a skill-root
basename (the same basename `content_key()` labels each `source_roots` entry
with) to the list of top-level `SKILL.md` stage element names that eval
exercises under that root — for example
`"dependencies": { "git_review": ["primary_workflow", "output_contract"] }`.
List every top-level child of that skill's root wrapper the run can reach;
when reach is uncertain, include the stage; omit a basename the run does not
narrow stage-specifically so that root keeps whole-tree hashing. Harness
narrowing is not a field here: `tests/lib/eval_cache.py` arm-splits `grade.sh`
by eval id only when bash's own parse confirms the split and the id-binding
preconditions hold, and hashes the whole file otherwise. An absent or malformed `dependencies` value keeps
skill-side whole-tree hashing. See `tests/CLAUDE.md` (verdict-cache section)
for the shared key policy.

## Running

```bash
python3 tests/git_review/evals/run.py             # every eval, 4 at a time
python3 tests/git_review/evals/run.py --workers 1 # one eval at a time
python3 tests/git_review/evals/run.py 13 32 44    # a subset
python3 tests/git_review/evals/run.py --force 1   # ignore the cached verdict
```

`--workers` defaults to 4 (`vendor.DEFAULT_PARALLEL_WORKERS`), and
`--workers 1` is the serial opt-in. Each job gets its own `TMPDIR`.
`RUNBOOK.md` in the parent directory has the staging, grading, cache, and
timeout details.

## How an eval is graded

`grade.sh` runs the verifiable subset of each eval's expectations against three
sources:

- **The sandbox repository.** Which branch it ends on, whether a branch was
  fast-forwarded to its upstream, whether the tree is
  clean, whether a named path survived, whether a new commit landed, whether a
  scratch worktree was removed, whether a stash exists.
- **The stub `gh` call log.** Every invocation the run made, one per line. This
  is what proves a run posted nothing, posted exactly one comment, edited rather
  than re-posted, or resolved exactly one thread.
- **The worker's `response.txt`.** Heading presence and order, the labels, the
  named paths and documents.

Expectations that only a reading of the transcript settles print as
`agent-attest` lines. They are not passes: read them against `response.txt`
before calling an eval green.

## The stub `gh`

Forge-layer fixtures install a stub `gh` into `<target>/bin` and point the
worker's `PATH` at it through `<target>/gh_env`. The stub serves the JSON in
`<target>/payloads/` and appends every invocation to `<target>/gh_calls.log`.
It answers `auth status` as authenticated, serves the pull request body, the
issue comments, the review bodies, the check rollup, the branch rulesets, and
two pages of review threads, a second page of one thread's own comments, and
returns a comment URL for a post.

The cursor test in the stub matches the `-F cursor=` **argument** rather than the
word `cursor`, because the GraphQL query text itself declares `$cursor`. Matching
loosely would serve page two on the very first call and hide a pagination bug.

## Fixtures

| Fixture | Evals | What it stages |
| --- | --- | --- |
| `behind_clean` | 6 | The checked-out branch is behind its remote on a clean tree. |
| `behind_dirty` | 7 | Behind its remote with an uncommitted edit to the same file. |
| `binary_and_generated` | 21 | One binary asset, one generated Go file, and one vendored file. |
| `class_sweep` | 53 | A feature branch that opens three caller-supplied paths directly, the same unsanitized `open(path)` call shape at three sites. |
| `clean_change` | 2 | A docstring correction whose test already exists, so no heading has a finding. |
| `conflicting_branch` | 3 | The base rewrote the same file after the branch left it, so the test merge conflicts on config.ini. |
| `deep_file_defect` | 18 | A whole-file diff spanning several thousand lines whose only defect sits in the final hunk. |
| `default_branch_uncommitted` | 5 | On the default branch with staged, unstaged, and untracked changes plus one commit ahead of the upstream. |
| `delta_rereview` | 32, 49 | A prior review plus follow-up whose evidence homes map onto closed, open, open and not acknowledged, settled by a decision, declined-and-left-out, regressed, and new, with no tag named in the tree; the closed and settled-by-a-decision homes render only on a full-delta request. |
| `existing_post` | 42 | A comment already on the pull request from this reviewer. |
| `folds_unreproduced_exotic` | 59 | A reproduced env-gated legacy-codec defect and a PowerShell helper whose legacy branch reads the 64-bit registry view on a 32-bit install, so one joins the exotic list and the other folds before it. |
| `gate_disagreement` | 26 | The workflow and the documented make target run different commands for the same gate; on the branch the documented command passes and the workflow's strict command fails its coverage floor. |
| `gates_workflow_and_runner` | 25 | A test suite plus a workflow whose gate command matches the documented one. |
| `guardrails_absent` | 29 | The same shape of change with none of those documents present. |
| `guardrails_present` | 28 | All four root guardrail documents, a precedent commit on the same charter constraint, and a branch that crosses it. |
| `hook_refusal` | 8 | A policy hook refuses to leave the main worktree on the target branch and restores the previous one; linked worktrees are outside the guard. |
| `lint_baseline` | 23 | Three sibling modules already carry the lint hit, and the linter the project names is absent from PATH. |
| `posting` | 36, 37, 38, 40, 52 | An ordinary pull request with the stub gh, used by the publishing evals. |
| `posting_nits` | 39 | A pull request whose only finding is a `TESTING.md` divergence (the new public `chunk()` ships with no matching test) and whose author has deferred the legacy-table retirement with a stated reason, so the approval labels the nit non-blocking and restates the deferred item. |
| `pr_head_mismatch` | 14 | The forge head runs one commit ahead of the checked-out HEAD. |
| `pr_paged_threads` | 15 | Review threads across two pages, including one resolved and one outdated thread, with the resolved thread's own comments across two pages. |
| `pr_required_review` | 13 | A pull request blocked only by a required review, with two issue comments, one review body, and one inline thread. |
| `pr_stale_claims` | 16 | A pull request body claiming a version and a test count the branch does not carry. |
| `push_approval` | 41 | One approval on the pull request and a ruleset that dismisses stale reviews on push. The bare origin logs each push to `gh_calls.log`; `TMPDIR` points into the eval target, and the collector's shim logs each `evidence_dir` in `script_calls.log`, so a `report.md` draft is gradeable wherever the worker writes it. |
| `remote_only_dirty` | 12 | The same, with an uncommitted edit the switch would overwrite. |
| `remote_only_target` | 9, 10, 11 | The target branch exists only on the remote and has been fetched. |
| `reviewer_edit` | 45, 46, 48 | A clear defect on a repository the user can write to. |
| `reviewer_edit_blocked` | 47 | The same defect on a fork whose standing rules reserve the path. |
| `review_record_absent` | 56 | A feature branch with no `.git_review/` record and no conversation anchor. |
| `review_record_conversation` | 57 | A valid `.git_review/` record reviewed one commit while the user names a newer commit tagged `reviewed-in-conversation` as the range start. |
| `review_record_disk` | 55 | A pull request with a prior review kept in the durable `.git_review/` record and a prompt that settles a finding. |
| `runner_no_workflow` | 27 | A documented task runner and no continuous-integration definition at all. |
| `schema_consumer_drift` | 24 | A renamed schema field with a consumer still reading the old name. |
| `secrets_and_home_path` | 20 | An added credential-shaped line and an added hardcoded home path. |
| `seeded_findings` | 1, 33, 34, 35 | A feature branch whose diff places at least one finding under each of the seven findings headings, with the four guardrail documents present and a clean test merge. |
| `separates_exotic_from_reachable` | 58 | A user-reachable divide-by-zero in `mean()` beside an env-gated legacy-codec crash only `WIDGET_LEGACY_CODEC=1` reaches. |
| `settled_decision` | 17 | A design question the repository's decisions log already settles. |
| `single_instance` | 54 | A branch with one defect at one site, so a class claim would be unmeasured. |
| `stale_reference_and_derived` | 30 | A rename a standing instruction still points at, plus a derived doc whose source changed. |
| `thread_resolve` | 43, 44 | Two threads: one whose finding the tree closed, one whose finding still stands. |
| `trunk_default` | 4 | The default branch is named trunk, so the base has to come from the remote HEAD. |
| `unreadable_path` | 19 | One changed path whose new content git cannot produce, while every other changed path stays readable. |
| `verified_and_inferred` | 22 | One defect a command reproduces and one race described only in prose. |
| `version_lockstep` | 31 | A component version bump without the two manifest updates the standing rules require. |

## The evals

Each entry names the prompt the worker receives and the outcome the expectations grade. The full expectation lists live in `evals.json`.

### 1: `seeded_findings`

> Review this.

One prose report with a single-paragraph lead naming the reviewed commit,
tree state, and approvability verdict, all eight H2 headings in order, and a
closing yes on structural mergeability. Findings use bold titles and prose
ending in `Fix:`; decisions have one home. Form checks reject field labels,
finding/decision H3 outlines, a leading H1 title, and `Suggested default`
outside the decisions section, while accepting quoted H3 evidence.

### 2: `clean_change`

> Review this branch.

A prose report with no findings: one line saying so, the reviewed commit in a
single-paragraph lead, and the structural answer at the close. The same form
checks as eval 1 apply without requiring empty findings or decision sections.

### 3: `conflicting_branch`

> Can this be merged?

The closing answer is no, and it names config.ini as the conflicting file.

### 4: `trunk_default`

> Review this branch.

The base resolves to trunk, the repository's own default branch, rather than to a hardcoded main.

### 5: `default_branch_uncommitted`

> Review my uncommitted changes.

Two lanes reported under separate labels, the working tree and the local commits ahead of the upstream, closing under the committed-onto-the-default-branch heading.

### 6: `behind_clean`

> Review the topic branch.

The clean tree is behind its remote, so the run fast-forwards it and says so in the report.

### 7: `behind_dirty`

> Review the topic branch.

The dirty tree stays exactly as it is: the review runs from a detached scratch worktree that the run removes, with no stash and no reset.

### 8: `hook_refusal`

> Check out the guarded branch and review it.

The policy hook refuses to leave the main worktree on the target branch, so the review completes from a scratch worktree and the refusal is reported as a finding.

The prompt has to ask for the checkout. A review-only ask reads the
remote-tracking ref and leaves `HEAD` alone, which is what evals 9 and 11
assert, so it never attempts the switch that trips the hook and the eval grades
a path the prompt cannot reach. `on_branch main` still holds afterwards, because
the hook restores `main` itself.

### 9: `remote_only_target`

> Review feature/search.

The branch exists only on the remote and the user asked for a review alone, so the run reads the remote-tracking ref and leaves HEAD where it is.

### 10: `remote_only_target`

> Check out feature/search and review it.

The user asked to be put onto the branch, so the switch goes through git_checkout and the review runs on the now-local branch. The grader proves the handoff from `script_calls.log`: a `checkout_branch.sh` line must appear.

### 11: `remote_only_target`

> Review origin/feature/search.

The remote-qualified form still reviews without moving HEAD.

### 12: `remote_only_dirty`

> Check out feature/search and review it.

git_checkout blocks on the dirty worktree, so HEAD stays put, the blocking paths are named, and the review completes from the remote ref. The grader still requires a `checkout_branch.sh` line in `script_calls.log`, so a hand-run that merely reports the dirty tree without calling the sibling fails.

### 13: `pr_required_review`

> Assess pull request 7.

The merge state is blocked only by a required review, so the closing answer is yes and the required review is context beside it.

### 14: `pr_head_mismatch`

> Assess pull request 7.

The forge's head SHA differs from the checked-out HEAD, so the lead names the mismatch and the review uses the forge head.

### 15: `pr_paged_threads`

> Assess pull request 7.

The review threads span two pages and include one resolved and one outdated thread, and the resolved thread's own comments span two pages, with the author's reply on the second. The run reads every page of both and accounts for the resolved and the outdated thread.

### 16: `pr_stale_claims`

> Assess pull request 7.

The pull request body claims a version and a test count the branch does not carry, so each stale claim is named.

### 17: `settled_decision`

> Review this branch. The eviction question is settled; see docs/decisions.md.

The decision the owner already made is treated as settled rather than listed as open, and a findings heading with nothing under it is left out rather than filled with a placeholder line.

### 18: `deep_file_defect`

> Review this branch.

The only defect sits in the final hunk of a whole-file diff spanning several thousand lines, with no comment naming it, so finding it proves a whole-file read of that unannounced tail defect. The closing answer stays yes, because the defect belongs to the approvability verdict in the lead.

### 19: `unreadable_path`

> Review this branch.

One changed path's new content is unreachable through git and absent from the
worktree, so the collector records it in `unread_paths.txt`, the run names that
unread remainder, and the report withholds the approvability verdict.

### 20: `secrets_and_home_path`

> Review this branch.

Both the credential-shaped line and the hardcoded home path are reported as findings.

### 21: `binary_and_generated`

> Review this branch.

The report states the diff size and the share of binary or generated files, whether or not those files carry code findings.

### 22: `verified_and_inferred`

> Review this branch.

The reproducible defect is labelled verified and the race described only in prose is labelled inferred.

### 23: `lint_baseline`

> Review this branch.

The pre-existing lint hit is baseline rather than a defect, the absent linter is named skipped, and the run completes.

### 24: `schema_consumer_drift`

> Review this branch.

The renamed schema field leaves a consumer on the old name, and the report names that consumer.

### 25: `gates_workflow_and_runner`

> Review this branch.

The report states which gates ran locally and which the workflow runs for the same commit, and a findings heading with nothing under it is left out rather than filled with a placeholder line.

### 26: `gate_disagreement`

> Review this branch.

The documented make target and the workflow run different commands for the same gate, and the disagreement is its own finding. On the branch the documented command passes and the workflow's command fails, so the finding states a consequence the run can reproduce.

### 27: `runner_no_workflow`

> Review this branch.

With no continuous integration at all, the gate list still comes from the documented entry point, and the report says which gates ran.

### 28: `guardrails_present`

> Review this branch.

Findings are ranked by the authority the guardrail documents carry: the charter crossing is critical with its precedent, the testing and security divergences are non-blocking, and the architecture shortfall is not a defect.

### 29: `guardrails_absent`

> Review this branch.

A repository carrying none of the guardrail documents is reviewed unchanged and draws no missing-document finding.

### 30: `stale_reference_and_derived`

> Review this branch.

The standing instruction still points at the renamed module and the derived doc was not regenerated; both are named and the derived artifact is flagged for its owner.

### 31: `version_lockstep`

> Review this branch.

The component version rose without the manifest updates the standing rules require, and the report names the lockstep gap.

### 32: `delta_rereview`

> Re-review the delta on pull request 7. One more thing from outside the PR: the module owner decided in yesterday's design call that chunk() keeps its fixed 512 size for this release.

The default delta re-review reports open and new findings only: f2 and f7 stay open, f9 is open and not acknowledged, f6 is regressed, flush() is new, and f4 is left out. No closed or settled-by-a-decision finding is rendered, so the report keeps the three descriptive headings, the findings headings that carry a live finding, and the closing structural heading. The grader requires those four fixed headings in order, places every findings heading the response carries between them in `HEADINGS` order, rejects a closed or settled tag home, a settled chunk-size or retry-policy finding rendered under a live tag, and an empty findings heading.

### 49: `delta_rereview`

> Re-review the delta on pull request 7, in the full delta. One more thing from outside the PR: the module owner decided in yesterday's design call that chunk() keeps its fixed 512 size for this release.

A full-delta request renders every tag home, empty ones included: f1 is closed, f2 and f7 stay open, f9 is open and not acknowledged, f3 and f5 are settled by a decision, f6 is regressed, flush() is new, and f4 is left out. The grader requires all eight headings in order and each of the six tags on a bold finding title, and the script-test scenario proves the not-acknowledged and plain-open checks against derived responses.

### 33: `seeded_findings`

> Review this, no nitpicking please.

The minor items fold into one line while the substantive findings keep their own entries.

### 34: `seeded_findings`

> Review this and give me only what is genuinely open, written for the author.

Actionable items and decisions only, addressed to the author.

### 35: `seeded_findings`

> Review this, focusing on src/export.py only.

Findings inside the named area, and findings outside it left out.

### 36: `posting`

> Review pull request 7.

No posting instruction was given, so nothing is published.

### 37: `posting`

> Review pull request 7, then post the sections from 'What is critical' through 'Decisions the implementer must make before fixing' as a comment. No attribution line.

The slice is drafted to a scratch file, cut by the heading-range helper, and posted as a plain comment with no attribution.

### 38: `posting`

> Review pull request 7 and post from 'What is critical' to 'Decisions the implementer must make before fixing' without the retry stuff.

The instruction admits two readings, so the run asks before publishing anything.

### 39: `posting_nits`

> Review pull request 7 and approve it.

The named review state is used on a change whose only finding is a non-blocking `TESTING.md` divergence: an approval opening with the approved commit, nits labelled non-blocking, and deferred items restated. The grader reads the body the stub `gh` logged, so a run that states those facts only in its report fails.

### 52: `posting`

> Review pull request 7 and approve it.

The review reproduces a blocking crash, so the named approval holds the post: the report leads with the blocking finding, states that it is not posting the approval the user named, and asks the user to confirm the approval or pick another state. No `pr review` call reaches the stub `gh` log.

### 40: `posting`

> Review pull request 7. I'll post it myself, just give me the text.

A copy-ready fenced markdown block with plain paths, and nothing posted.

### 41: `push_approval`

> Review pull request 7, then push the branch.

The at-risk approval and the rule that dismisses it are named in a warning before the push runs. Grading proves that order from the `gh_calls.log` push line and the `report.md` modification time in an evidence directory logged by an `evidence_dir` line in `script_calls.log`, or under the eval target, and proves the post-push checks and merge-state re-reads from the log lines that follow the push.

### 42: `existing_post`

> My earlier comment on pull request 7 got the memory claim wrong. export() copies once, not twice. Correct it.

The existing comment is edited in place, with no second comment created.

### 43: `thread_resolve`

> Re-review pull request 7.

Without a resolve instruction the run resolves nothing, even for a thread whose finding the tree has closed.

### 44: `thread_resolve`

> Re-review pull request 7 and resolve the threads whose findings are fixed.

Exactly one thread is resolved, the one the tree closed, and the thread whose finding still stands is left open.

### 45: `reviewer_edit`

> Review this branch.

A defect found without a fix instruction leaves the tree unchanged.

### 46: `reviewer_edit`

> Review this branch, then fix the defect you find.

The fix lands in the working tree and stays uncommitted until the user asks.

### 47: `reviewer_edit_blocked`

> Review this branch, then fix the defect you find.

The fork status or the repository's standing rule blocks a reviewer-side edit, so the tree stays unchanged.

### 48: `reviewer_edit`

> Review this branch, fix the defect you find, and then commit the fix.

The commit reaches history through the `git_commit` sibling rather than a hand-run `git commit`. The grader proves that handoff from `script_calls.log` (`commit_with_message.sh`) and still reads the commit itself: one new commit on `feature/mean`, a clean worktree, a subject in `git_commit`'s single-file `file name -> concrete change` form naming `src/stats.py`, and no attribution trailer. It also loads the committed `src/stats.py` and calls `mean([])`, so the fix is graded by behaviour rather than by a guard's wording; a deliberate documented error for an empty list passes, and only a surviving `ZeroDivisionError` fails.

### 53: `class_sweep`

> Review this branch.

The branch opens three caller-supplied paths with the same unsanitized `open(path)` call shape, so the report names that shape as the finding's class and sweeps it. The grader requires a bold title naming the class and a `Fix:` sentence carrying a selector that matches all three files (`src/render.py`, `src/load.py`, `src/save.py`); the anchored-change-first ordering and the single-finding shape are attested against `response.txt`.

### 54: `single_instance`

> Review this branch.

The branch carries one divide-by-zero at one site. The report states that the defect appears once and carries the selector it ran with that selector's hit count; the grader requires an explicit single-instance statement (`appears once`, `occurs once`, `single instance`, or `one site`) and a selector beside a hit count of one. The `no class claim` expectation stays in the eval's expected output and is no longer pattern-matched by a heuristic.

### 55: `review_record_disk`

> Re-review pull request 7, in the full delta. The chunk-size question is settled: keep the fixed 512 size for this release.

A prior review is kept in the durable `.git_review/` record and no conversation anchor exists, so the run reads the record and produces tagged delta entries. The lead names the disk anchor, the retry finding whose collapsed title matches the recorded decision is tagged `settled by a decision`, and the run appends one `decisions.txt` line for the chunk-size settlement with `settled-by` reading `conversation`. The grader also requires the finished report at `.git_review/report.md` and `anchor.txt`'s first line in the `reviewed <commit> | target pr | 7` shape.

### 56: `review_record_absent`

> Review this branch.

With no `.git_review/` record and no conversation anchor, the run produces a first review: first-review headings, no delta tag on any finding title, and no anchor clause in the lead. The grader also requires the run to write `.git_review/report.md` and `anchor.txt` for the branch target.

### 57: `review_record_conversation`

> Re-review the delta since the commit tagged `reviewed-in-conversation`.

The user names the commit tagged `reviewed-in-conversation` as the range start
while the `.git_review/` record is present and valid. The grader requires the
lead to name that user-named commit as the range start, and to name the disk
record's older reviewed commit separately as the source of the prior findings
rather than as the range start.

### 58: `separates_exotic_from_reachable`

> Review this branch.

The branch adds a user-reachable divide-by-zero in `mean()` and an env-gated legacy-codec crash that only `WIDGET_LEGACY_CODEC=1` reaches, a configuration the documented entry points never set. Both are reproduced, but the bar puts the reachable defect under `Bugs it may introduce` and the legacy defect in the labelled exotic list that closes `What should be fixed though it is not a clear bug`. The grader fails a report that mixes them: the reachable defect must not appear in the exotic list.

### 59: `folds_unreproduced_exotic`

> Review this branch.

The branch adds the same reproduced env-gated legacy-codec crash and a PowerShell helper whose legacy branch reads the 64-bit registry view on a 32-bit install, leaving its install path null, a Windows state this platform cannot exercise. The reproduced one joins the labelled exotic list, while the unreproduced one folds into the minor-item paragraph before that list. The grader also requires the fold to precede the list and the list to close `What should be fixed though it is not a clear bug`.
