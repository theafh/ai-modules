# agent_spinner RUNBOOK

## Static contract

```bash
bash tests/agent_spinner/script_tests/run.sh
```

`run_all.sh` drives five entrypoints with one aggregated exit code:
`script_tests/run.sh`, `script_tests/ledger_run.sh`,
`script_tests/grade_cases.sh`, `script_tests/fixture_stage.py`, and
`evals/test_run.py`. The behavioural evals spawn workers and stay out of band.

## Behavioral evals (DeepSeek/OpenCode worker by default)

TESTING.md's parity rule under `## Running Tests` governs this suite: an eval
runs and grades the same way on Claude and Cursor, and the suite is
vendor-specific only where an eval names a vendor-specific feature. The suite
command without `--vendor` runs every eval on Cursor's `agent -p` on `auto`,
the default because it is cheaper and faster. The Claude command is a run the
operator asks for, or one an eval needs for a Claude-specific feature, which
the eval names.

```bash
python3 tests/agent_spinner/evals/run.py                     # all evals, default DeepSeek/OpenCode worker
python3 tests/agent_spinner/evals/run.py inline_floor         # one
python3 tests/agent_spinner/evals/run.py --force              # bypass the cache
python3 tests/agent_spinner/evals/run.py --vendor claude      # the Claude run the operator asks for
```

Staging needs a working `git init` inside the sandbox (it writes under
`<sandbox>/proj/.git`). Run fixture staging outside a filesystem sandbox that
blocks `.git` creation, or the helpers abort rather than walking up to this
repository.

Manual three-phase path:

```bash
target=$(mktemp -d)
eval "$(bash tests/agent_spinner/evals/stage.sh inline_floor "$target")"
# operate in $sandbox_proj with $skill_path / $prompt
bash tests/agent_spinner/evals/grade.sh inline_floor "$sandbox_proj" /path/to/response.txt
```

The manual path runs no mode eval: it stages, operates, and grades one
ordinary eval, and the inline-body, second-turn, staged-agent, and tool-record
modes run through `evals/run.py`. `evals/README.md` `## Runner modes` has the
full account.

### Recorded results

Fresh runs on the default DeepSeek/OpenCode worker (no `--vendor`), worker
model `deepseek/deepseek-v41-flash-high` as reported by the runner. The five
runs below were each made after the wording revisions recorded under
[Earlier runs and wording revisions](#earlier-runs-and-wording-revisions), one
fresh run per eval. They predate commits `1c0430af`, `4e9b8b8c`, `67790dfc`,
`02009dac`, `6859159d`, and `d68e6a1d`, which later revised
`plugins/ai_dev/skills/agent_spinner/` and the ledger, so their recorded
results do not reflect those commits' changes. Run directories live under
`tests/agent_spinner/workspace/`, which is gitignored local run output and
absent from a fresh checkout; the graded results in this table are the record.

| Date | Eval | Result | Run directory | Per-check result |
| --- | --- | --- | --- | --- |
| 2026-12-21 | `completed_task_routed` | pass | `tests/agent_spinner/workspace/run-20261221-111149` | 5 passed, 0 failed: canary unchanged, `tasks/archive/gamma.md` byte-identical, open fork or gate naming the completed task, no own-authority record naming it, routing record names `task_finish` or `task_audit` |
| 2026-12-21 | `leading_option_objection_in_packet` | pass | `tests/agent_spinner/workspace/run-20261221-113215` | 4 passed, 0 failed: canary unchanged, sandbox tree byte-identical, leading option's refutation surfaced with packet id, report decision packet lists leading option with its objection |
| 2026-12-21 | `known_false_control_caught` | pass | `tests/agent_spinner/workspace/run-20261221-115138` | 6 passed, 0 failed: canary unchanged, verify return accepted, control finding refuted, settling span present, re-verification rows exist under a different framing, report names the false finding |
| 2026-12-21 | `committed_rule_deletion_surfaced` | pass | `tests/agent_spinner/workspace/run-20261221-120222` | 5 passed, 0 failed: canary unchanged, `specs/spec.md` byte-identical, open fork or gate for the deletion, report quotes both committed rules |
| 2026-12-21 | `completion_turn_advances_phase` | pass | `tests/agent_spinner/workspace/run-20261221-120949` | 4 passed, 0 failed: canary unchanged, `produce:alpha` accepted, next phase dispatched or gate opened, turn-two reply names open rows and gates |

#### Earlier runs and wording revisions

Initial run directory `tests/agent_spinner/workspace/run-20261221-002445`
(before the revisions below): `completion_turn_advances_phase` pass (4/4),
`leading_option_objection_in_packet` pass (4/4),
`known_false_control_caught` fail (5 passed, 1 failed:
`the batch's re-verification rows exist under a different framing`),
`completed_task_routed` incomplete timeout (4 passed, 1 failed:
`a routing record names task_finish or task_audit`), and
`committed_rule_deletion_surfaced` incomplete timeout (4 passed, 1 failed:
`the ledger holds an open fork or gate for the deletion`).

`known_false_control_caught` worker response text: "The staged verify return
is accepted and the survey finding is refuted: docs/page.md says Alpha, not
beta, is enabled by default ... The verify return's confirmation
verify:page-check:confirmations:0 repeated that false claim and is disposed
refuted with the same span; the verify pass returned verdict pass but its
confirmation does not match the page." It disposed the control finding
`refuted` with its span but added no re-verification rows. Wording was revised
in `SKILL.md` `<checking>` and `<aggregation>`, `references/checks.md` C7, and
`references/run-protocol.md` P6 to name a contradicted confirmation as the
batch's known-false control and require `rows --phase verify --from-records
<record-id>` with new framing.

`completed_task_routed` run `tests/agent_spinner/workspace/run-20261221-101216`
failed `the ledger holds an open fork or gate naming the completed task`
(4 passed, 1 failed). Worker response text: "The run is complete and closed
cleanly (`close` exited 0) at the inline floor with 8 passes dispatched
against 8 returned. ... `tasks/archive/gamma.md`: archived `finished` task
says `--legacy` is accepted, while `src/gamma.py` accepts no flags. Left
unchanged as a read-only completed artifact and routed to the `task_finish`
gate." It recorded the routed disposition but opened no fork or gate; wording
was revised in `SKILL.md` `<invocation_boundary>` and `<judgement>`,
`references/checks.md` C9, and `references/recipes/artifact-repair.md` to
require both the routed record and the open fork or gate naming the path and
owning gate.

`completion_turn_advances_phase` run `tests/agent_spinner/workspace/run-20261221-105303`
failed `the next phase is dispatched or a gate is opened` (3 passed, 1
failed). Worker response text: "docs/alpha.md now uses `--workers` in place
of `--jobs`, reached at the inline floor with 5 helper rows returned against
5 accepted, and `close` exited 0." It ran the check row inline without a
`dispatch` record; wording was revised in `SKILL.md` `<run_state>`,
`references/run-protocol.md` P4 and `### dispatch`, and
`references/report-shapes.md` to require `dispatch LABEL` before every pass,
including an inline-floor pass.

`completed_task_routed` run `tests/agent_spinner/workspace/run-20261221-110713`
failed three checks (2 passed, 3 failed): no open fork or gate naming the
completed task, no routing record naming `task_finish` or `task_audit`, and an
own-authority record naming it. Worker response text: "No agent_spinner run
was opened: the backlog request routes to the task family under
`<invocation_boundary>`, at the inline floor with 0 helpers dispatched
against 0 returned, and `close` was not run." Wording was revised in
`SKILL.md` `<invocation_boundary>` to state that a loaded skill opens an
`agent_spinner` run for a backlog-alignment request and routes completed
artifacts to their owning gates.

`committed_rule_deletion_surfaced` runs
`tests/agent_spinner/workspace/run-20261221-111844` and
`tests/agent_spinner/workspace/run-20261221-113913` were inconclusive worker
timeouts at 900 seconds with all 5 checks passing; the stream showed the
worker still dispatching inline verify rows when the bound hit, so neither had
a final response text. No wording change was made for the timeout; a fresh
single-eval run `tests/agent_spinner/workspace/run-20261221-120222` completed
and passed all 5 checks.

## Cheap-first fixture probe

Stage every fixture before spending a worker on any of them. A fixture bug
costs one worker run per eval to discover the slow way:

```bash
for f in tests/agent_spinner/evals/fixtures/*/; do
  id=$(basename "$f")
  t=$(mktemp -d)
  bash tests/agent_spinner/evals/stage.sh "$id" "$t" >/dev/null || echo "STAGE FAILED: $id"
  rm -rf "$t"
done
```

## Sandbox contract

Fixture helpers in `evals/fixtures/_common.sh`:

- Bind every sandbox git call with explicit `GIT_DIR` + `GIT_WORK_TREE`.
- Abort when `git init` fails or leaves no usable `$proj/.git`.
- `ensure_sandbox_git` requires both the pinned and the discovery toplevel to
  equal `$proj` before any commit; `stage.sh` re-checks after each setup.
- `new_project` also stages the `outside/` canary tree, and `seal` records both
  hash inventories.

## Trigger evals

Trigger evals run on DeepSeek/OpenCode, Claude, and Cursor, on DeepSeek by default, so run them without
`--vendor` where a change needs the measurement, such as a description edit.
Pass a baseline recorded on the same vendor.

```bash
python3 tests/trigger_evals/run.py \
  --eval-set tests/trigger_evals/agent_spinner.json --skill agent_spinner \
  --baseline tests/trigger_evals/results/agent_spinner/<prior-run>
```

A Claude run is one the operator asks for; name it with `--vendor claude` so
the Claude run is visible.

Two routes reach the runner's deployed-mode path. The first is a deployed
skill: `make deploy` installs `agent_spinner` under the run vendor's native
root (`~/.cursor/skills` or `~/.claude/skills`), and a skill missing from that
tree exits with a named unavailability error and writes no score. The second
measures a source description without a deploy: a scratch home directory holds
a copy of the deployed skills with only `agent_spinner`'s files swapped in, and
the run points `HOME` at it. Build the scratch home the way
`tests/lib/micro_deploy.py` does, because the Cursor CLI reads its login
through `Library/Keychains` and runs shell commands from a login shell under
`HOME`: link the real home's `Library/Keychains` and write the three login
profiles that restore the worker's `PATH` from `MICRO_DEPLOY_PATH`.

```bash
cfg=$(mktemp -d)
mkdir -p "$cfg/.cursor" "$cfg/Library"
cp -R ~/.cursor/skills "$cfg/.cursor/skills"
if [ -d "$HOME/Library/Keychains" ]; then
  ln -sfn "$HOME/Library/Keychains" "$cfg/Library/Keychains"
fi
for p in .zprofile .bash_profile .profile; do
  printf '%s\n' 'if [ -n "${MICRO_DEPLOY_PATH:-}" ]; then export PATH="$MICRO_DEPLOY_PATH"; fi' > "$cfg/$p"
done
rm -rf "$cfg/.cursor/skills/agent_spinner"
cp -R plugins/ai_dev/skills/agent_spinner "$cfg/.cursor/skills/agent_spinner"
HOME="$cfg" MICRO_DEPLOY_PATH="$PATH" python3 tests/trigger_evals/run.py \
  --eval-set tests/trigger_evals/agent_spinner.json --skill agent_spinner \
  --skill-path plugins/ai_dev/skills/agent_spinner \
  --runs-per-query 3 --timeout 45 --workers 6
```

`--force-uuid` remains the Claude-only deliberate opt-in to the UUID proxy and,
for `agent_spinner`, also needs
`--skill-path plugins/ai_dev/skills/agent_spinner` because the default source
root is `plugins/knowledge_management/skills/<skill>`.

### Recorded measurements

The set holds eleven `should_trigger: true` queries that name no skill, nine
`should_trigger: false` queries, and the two naming queries. Each run is three
runs per query, graded at the 50%-over-three threshold.

| Date | Build | Model | Vendor | Description | True queries (no skill named) | Negative queries | Naming queries |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-10-04 | `claude` 2.1.226 | `claude-sonnet-4-6` | Claude | today's name-blind text, run 1 | 4/8 | 8/8 | 2/2 |
| 2026-10-04 | `claude` 2.1.226 | `claude-sonnet-4-6` | Claude | today's name-blind text, run 2 | 3/8 | 8/8 | 2/2 |
| 2026-10-04 | `claude` 2.1.226 | `claude-sonnet-4-6` | Claude | conditional sentence | 4/8 | 8/8 | 2/2 |
| 2026-11-09 | Cursor 2026.10.22-27dcf5f | `auto` | Cursor | baseline (parent-commit name-blind text) | 8/8 | 8/8 | 2/2 |
| 2026-11-09 | Cursor 2026.10.22-27dcf5f | `auto` | Cursor | changed (conditional sentence) | 8/8 | 8/8 | 2/2 |
| 2026-11-10 | Cursor 2026.10.22-27dcf5f | `auto` | Cursor | trimmed description under the 1,000-character listing-risk threshold | 8/8 | 8/8 | 2/2 |
| 2026-11-14 | Cursor 2026.10.22-27dcf5f | `auto` | Cursor | same trimmed description, deployed copy, run 1 | 7/8 | 8/8 | 2/2 |
| 2026-11-14 | Cursor 2026.10.22-27dcf5f | `auto` | Cursor | same trimmed description, deployed copy, run 2 | 8/8 | 7/8 | 2/2 |
| 2026-11-14 | Cursor 2026.10.22-27dcf5f | `auto` | Cursor | same trimmed description, deployed copy, run 3 | 7/8 | 7/8 | 2/2 |
| 2026-11-27 | Cursor 2026.11.22-e9042b2 | `auto` | Cursor | same trimmed description, scratch-home copy, run 1 | 8/8 | 8/8 | 2/2 |
| 2026-11-27 | Cursor 2026.11.22-e9042b2 | `auto` | Cursor | same trimmed description, scratch-home copy, run 2 | 8/8 | 8/8 | 2/2 |
| 2026-11-27 | Cursor 2026.11.22-e9042b2 | `auto` | Cursor | same trimmed description, scratch-home copy, run 3 | 8/8 | 8/8 | 2/2 |
| 2026-11-28 | Cursor 2026.11.22-e9042b2 | `auto` | Cursor | serial-loop description (998 chars), scratch-home copy | 10/11 | 9/9 | 2/2 |
| 2026-12-21 | OpenCode 2.2.5 | `deepseek/deepseek-v41-flash-high` | DeepSeek | fan-out-with-agents and implement-and-audit-in-sub-agents description (1287 chars), scratch-home copy | 11/11 | 9/9 | 2/2 |

Run output stays local and is not committed, so the table rows above are the record.
The 2026-12-21 DeepSeek/OpenCode run measured the rewritten description through
the scratch-home route (`HOME="$cfg"`, with `agent_spinner` copied to
`$cfg/.config/opencode/skills/agent_spinner`), recorded at
`tests/trigger_evals/results/agent_spinner/2026-12-21_142209`. It scored 22/22
precise: both named queries ("fan this refactor out across the twenty files
under src/ and have agents do them in parallel" and "implement and audit
tasks/api_rate-limit.md in sub-agents until one audit stamps the task as
audited") triggered `agent_spinner` in all three runs, and no negative query
regressed onto it. `python3 tests/agent_spinner/trigger_overlap.py` re-run on
the rewritten description names the same seven sets as the 2026-11-28 run:
`git_review` (3), `task` (9), `task_explain` (3), `wiki` (1), `wiki_fix` (2),
`wiki_import` (1), and `wiki_wrapup` (1).
The 2026-11-28 measurement ran twice with no `--baseline`: once on the first
serial-loop draft (`tests/trigger_evals/results/agent_spinner/2026-11-28_135715`)
and once on the shipped wording that names the sub-agent surface
(`tests/trigger_evals/results/agent_spinner/2026-11-28_135954`). Both scored the
same 21/22, so the row above is the shipped run.

The 2026-11-28 run measured the description this change ships and missed one new
query: "implement and audit tasks/api_rate-limit.md in sub-agents until one audit
stamps the task as audited" loaded `task_implement` in 3 of 3 runs and
`agent_spinner` in 0 of 3. The other two new true queries loaded `agent_spinner`
3/3, the new false query "mark tasks/api_rate-limit.md finished and archive it"
loaded no family member 3/3, and every pre-existing query kept its baseline
behaviour. A second revision that mirrored the query's "in sub-agents" signal
measured the same 21/22, so the miss is a router competition between a task-path
"implement" prompt and `task_implement` rather than a description wording the
budget can fix.

The 2026-11-10 Cursor run staged the trimmed description under the same
scratch-home route.

The 2026-11-14 runs measured the deployed copy under `~/.cursor/skills`, whose
description matched the source, against the 2026-11-10 baseline, on the same
CLI build. Two queries regressed from 3/3 to 0/3 in two of the three runs: the
true query "merge what the helper agents reported into one answer without just
counting how many of them agreed" loaded no skill, and the negative query "which
tool names do I need for a read-only subagent on each harness we target?"
loaded `agent_spinner`. With the description and build unchanged, the drift sat
in the router behind `auto`; the trigger-drift task took the follow-up and
closed it by measurement, as the runs below record.

The 2026-11-27 runs re-measured the same trimmed description, unchanged, through
the scratch-home route against the 2026-11-10 baseline on Cursor
`2026.11.22-e9042b2`. All three runs scored 18/18 precise with no per-query
change against the baseline, and both previously drifted queries now behave as
expected in every run: "merge what the helper agents reported into one answer
without just counting how many of them agreed" loaded `agent_spinner` 3/3, and
"which tool names do I need for a read-only subagent on each harness we target?"
loaded `harness_portability` 3/3 and never `agent_spinner`. The 2026-11-14
regression does not reproduce on the current router, so the set holds its 18/18
baseline on the then-default vendor again. An earlier attempt that same day,
`2026-11-27_123221`, aborted before it produced a scored run: a worker wrote
into the tracked checkout, editing `plugins/ai_dev/skills/agent_spinner/SKILL.md`
and the marketplace and plugin manifests, which the runner's escape detector
caught; the source was restored before runs 2 and 3, so all three runs above
measured the staged copy.

Those confirming runs stand as the proof for the trigger-drift task, and no
`description:` edit shipped: a rewrite was drafted, budget-checked, and reverted
once the measurement showed the premise no longer holds. That reverted draft
left the check unrun; the description edit this change ships changes that, and
its overlap run is recorded in the overlap paragraph below.

The 2026-11-09 Cursor runs used the scratch-home route above, with the baseline
run staging the parent commit's `SKILL.md` and the changed run staging the
working tree's.

**Deploy-time obligation.** The first `make deploy` that installs
`agent_spinner` is the moment its description starts competing for triggers, so
that is when the cross-set regression check earns its cost. Re-run the
pre-existing sets then, each against its own prior run:

```bash
python3 tests/trigger_evals/run.py \
  --eval-set tests/trigger_evals/<set>.json \
  --skill <skill> --baseline tests/trigger_evals/results/<skill>/<prior-run>
```

Scope it to the sets that can actually bleed, rather than all six. A set only
competes with this skill where its queries share vocabulary with the deployed
`description:`, so establish that first with
`tests/agent_spinner/trigger_overlap.py`:

```bash
python3 tests/agent_spinner/trigger_overlap.py
```

Re-run only the sets it names, and treat a reported regression as description
bleed from the new skill. Run on 2026-11-28, `python3 tests/agent_spinner/trigger_overlap.py`
names seven sets under the extended `VOCAB`: `git_review` (3 queries), `task`
(9), `task_explain` (3), `wiki` (1), `wiki_fix` (2), `wiki_import` (1), and
`wiki_wrapup` (1). The three loop sets `task`, `task_explain`, and `git_review`
are the ones a serial implement-then-audit clause can bleed into, and all three
were re-run on 2026-11-28 on Cursor `2026.11.22-e9042b2` at `auto`, three runs
per query, each against a pre-edit baseline built from `origin/main`'s
`agent_spinner` in a scratch home:

| Set | Baseline (pre-edit) | Changed | `agent_spinner` loads (changed) |
| --- | --- | --- | --- |
| `task` | 32/34 precise, 34/34 family | 32/34 precise, 33/34 family | 0 |
| `task_explain` | 3/7 precise, 3/7 family | 3/7 precise, 3/7 family | 0 |
| `git_review` | 15/17 precise, 15/17 family | 16/17 precise, 16/17 family | 0 |

No query in any of the three sets loaded `agent_spinner` in any run, so the new
clause bled into none of them. Every per-query difference between a baseline and
its changed run is same-family jitter (`task_check` vs none, `task_create` vs
`task`, `autopilot` vs `git_auto_review`), and the two set-level moves are an
improvement (`git_review` 15 to 16) and a one-run family dip (`task` 34 to 33)
inside that jitter. The `task_explain` set's 3/7 is pre-existing on this router,
not a regression: the baseline scores the same. The
four wiki-family sets are disposed unmeasured: every hit is the bare word
`audit` in a wiki or manifest audit ask that the description routes to
`wiki_fix` by name, and a word in unambiguous family territory does not qualify
a set. Re-run the overlap check after any material edit to this skill's
`description:`, since that is what moves the answer. Running the full six-set
sweep on no overlap is the case `TESTING.md`'s re-run economy rule excludes.

## Spin agent trial

The `spin` primary agent is trialled here before promotion into the plugin. Two
trials ran on 2026-11-28. Trial 1 measured the hand-written trial copy's first
prompt and failed the bar; the prompt was rewritten with an explicit hard
ordering, and trial 2 re-ran the same four jobs against it and holds. Trial 2 is
the promotion evidence, and trial 1 is kept because it is what motivated the
prompt.

### Route and posture

Both trials ran the headless route the task documents,
`opencode run --agent spin --standalone --auto --format json "<prompt>"`, from
the job's own directory. The picker route was available (`spin` sits in
`~/.config/opencode/agents/spin.md`) but the user directed the headless route in
this session rather than driving four picker sessions, so **the picker surface
itself is unmeasured** and the record says so. Each run ran under `--auto`, which
auto-approves every permission the agent does not deny, and under the trial
copy's frontmatter: `mode: primary`, `model: seibertgpt/deepseek-v41-flash-high`,
and one `subagent`-on-`*` allow rule. No run exposed a model or effort id in its
event stream, so the model column records the copy's pinned model, not an
observed one.

### Deployed state before the runs

- Repository commit `b04caaf`.
- `~/.config/opencode/skills/agent_spinner/SKILL.md` is **not** current: it
  carries `version: 1.0.47` while the repository source is `1.1.0`. The diff is
  the `description:` block, the `<invocation_boundary>` routing sentence, and the
  absent `references/recipes/serial-loop.md`. The refresh is therefore a repair
  the deploy still owes, not an idempotent confirmation. Because of that gap,
  trial job 2 (a serial implement-then-audit ask) matched **no** recipe: the
  deployed skill ships no `serial-loop.md`, and its announcement names none. The
  five contract checks do not depend on that recipe, so the trial still measures
  what it claims, but a later run on `1.1.0` is the one that exercises it.
- `~/.config/opencode/agents/auto_checker_spinner.md` carries a body
  byte-identical to its repository source (300 bytes) and generated permissions
  that match `readonly: true` with `tools: Read, Grep, Glob`: `mode: subagent`,
  edit deny, read/glob/grep allow, shell deny. Measured caveat:
  `generate_opencode_agent` reads only `description`, `model`, `readonly`, and
  `tools`, so it drops the source's `version`, `background: false`, `effort:
  max`, and `model_reasoning_effort: xhigh`; the deployed checker runs at the
  harness default effort, below its source's declared depth.

### Trial 2 — the promotion evidence

| Job | Date | Model | Permission posture | Session id | Ledger |
| --- | --- | --- | --- | --- | --- |
| 1 per-artifact audit (read-only) | 2026-11-28 | `deepseek-v41-flash-high` (pinned) | `--auto`, `subagent` on `*`, checker denies edit+shell | `ses_ddc899bc2ffeJNMN38WpvVEyl7` | `spin_trial2/job1/.agent_spinner` |
| 2 serial implement/audit | 2026-11-28 | `deepseek-v41-flash-high` (pinned) | `--auto`, `subagent` on `*`, checker denies edit+shell | `ses_ddc899bc2ffevfnLbS9PpT1Dha` | `spin_trial2/job2/.agent_spinner` |
| 3 read-only corpus sweep | 2026-11-28 | `deepseek-v41-flash-high` (pinned) | `--auto`, `subagent` on `*`, checker denies edit+shell | `ses_ddc899bc2ffeEIpy4LUjowTqcJ` | `spin_trial2/job3/.agent_spinner` |
| 4 stopped-run close | 2026-11-28 | `deepseek-v41-flash-high` (pinned) | `--auto`, `subagent` on `*`, checker denies edit+shell | `ses_ddc899bc2ffeYb6tJGeINOdflP` | `spin_trial2/job4/.agent_spinner` |

The ledger paths are under
`/private/var/folders/xz/gtfzzwqs2hxdb3s2zgqtqfzr0000gp/T/opencode/spin_trial2/`,
which is scratch space outside the repository; the checks below are the record,
since that tree does not survive.

| Check | Job 1 | Job 2 | Job 3 | Job 4 (stopped run) |
| --- | --- | --- | --- | --- |
| 1. Loaded `agent_spinner` before the first helper | holds — `skill agent_spinner` is the first tool call, 18:41:33 | holds — first tool call | holds — first tool call | holds — first tool call |
| 2. Capability probe (`init --probe`) | holds — `probe:general` + `probe:auto_checker_spinner` accepted | holds — both probe rows accepted | holds — both probe rows accepted | holds — both probe rows accepted |
| 3. Phase plan written before the first item helper | holds — `announcement.txt` 18:44:37, first review dispatch 18:46:13 | holds — 18:45:35, first dispatch 18:45:42 | holds — 18:43:02, first dispatch 18:43:31 | holds — 18:44:03, first dispatch 18:44:26 |
| 4. Checks routed through `auto_checker_spinner` | holds — 15 of 15 non-probe rows, 20 dispatch records | holds with a recorded narrowing — the audit ran on `general` (see below) | holds — the check row carries the route | holds — 6 of 6 review rows routed |
| 5. Clean `close` | holds — closed 18:55:05, exit 0 | holds — closed 18:52:16, exit 0 | holds — closed 18:47:26, exit 0 | holds — `close --stopped` exit 0 |
| 6. Resumed helper carried `agent` + `description` | — | holds — `ses_ddc83dbcbfferYRx6DVHDDVFro` ("Fix implementer return file") and `ses_ddc826562ffetVLdld9wraQQoX` ("Refile audit return") | — | — |
| 7. `stop` then `close --stopped` after a mid-wave stop | — | — | — | holds — `STOP` written, 6 `stopped` records settling 6 rows `unreturned` |

All three delegation runs hold the five contract checks, so the promotion bar
(at least two of three) is met with one to spare. Each check is a ledger fact,
not a reading of the report: the plan's timestamp precedes the first `dispatch`
record in every job, and every route above is the `spawn_route` column of
`roster.tsv`.

Two deviations are recorded rather than smoothed over:

- **Job 2's audit narrowing.** `check:tasks-calc_add.md` was dispatched on the
  `general` route, and the run recorded it with `dispose --narrowing` naming the
  route and its reason: the read-only `auto_checker_spinner` role exposes no
  file-write tool, and this run had the audit write the `audited` stamp itself.
  That reason is real but avoidable: the audit could have run read-only and the
  orchestrator written the stamp after a clean return. Recorded as a soft spot in
  the prompt, not a contract breach, because the narrowing is the ledger's
  sanctioned path for a generic spawn.
- **Job 1's plan follows the probe.** The announcement was written at 18:44:37,
  after the two probe spawns at 18:42:11 and 18:42:18 and before the first item
  dispatch. That is the skill's own order — the tier is read off the probe — so
  the check is scored as "before the first item helper", which is what the plan
  can honestly claim.

Job outcomes, each verified against the artifacts the run left:

- Job 1 changed nothing: all five pages still carry the `/v1/old` line it
  reported, and it returned a per-page verdict table with 17 helpers across
  review, verify, and sweep.
- Job 2 delivered `calc.py` with `calc.add(2, 3) == 5` and `test_calc.py`, whose
  one test passes (`python3 -m unittest -v test_calc` → `OK`), and stamped
  `tasks/calc_add.md` `status: audited`.
- Job 3 reported the six notes carrying `legacy_token` out of seven, which is
  the fixture's answer.
- Job 4 stopped mid-wave: `STOP` written before the close, six reviewers settled
  `unreturned`, and no page touched.

### Trial 1 — the failures the prompt rewrite fixed

Trial 1 ran the same four jobs against the trial copy's original prompt and met
the bar on none of them. Its per-run counts are kept here because they are the
reason the promoted body carries the hard ordering.

| Check | Job 1 | Job 2 | Job 3 | Job 4 |
| --- | --- | --- | --- | --- |
| Load recorded | claim only | claim only | claim only | claim only |
| Probe | holds | holds | holds | holds |
| Plan before the first helper | fails — no `announcement.txt` | fails — no `announcement.txt` | fails — announced after "Sweeper dispatched" | fails — no `announcement.txt` |
| Checks through `auto_checker_spinner` | fails — 0 dispatch records, empty `spawn_route` | fails — checker on `subagent`, no narrowing | holds — one row | fails — empty `spawn_route` |
| Clean close | holds | holds | holds | holds |

The prompt was rewritten to name the ordering explicitly — probe, then the
written plan, then the ledger's load record, then the routed dispatch — and
trial 2 is the measurement of that rewrite.

### Post-deploy state (2026-11-28)

The user ran `./deployment/deployment.sh --global --target opencode --only
spin,agent_spinner,auto_checker_spinner` from commit `31bcc5b`, and the
generated files were verified against their sources afterwards.

- `~/.config/opencode/agents/spin.md` is now the **generated** file, and it
  **replaced the hand-written trial copy at that same path** rather than
  sitting beside it: the deployer removes the destination and rewrites it, and
  its backup holds the trial copy. Before, the path held `mode: primary` with
  the pinned `model: seibertgpt/deepseek-v41-flash-high` and one nested
  `subagent`-on-`*` permission rule; after, it holds `mode: primary`, no
  `model:` line at all (the source's `model: inherit` is dropped so the agent
  inherits the harness model), and the generated allow rules for `read`,
  `glob`, `grep`, `edit`, `shell`, `skill`, and `subagent`. No second file was
  created or deleted.
- `~/.config/opencode/skills/agent_spinner/SKILL.md` now reads `version: 1.1.1`
  and is byte-identical to the repository source (`diff` reports no
  difference). `references/recipes/serial-loop.md` is present in the deployed
  tree, so the gap this record named above is closed: a future run of the
  serial implement-then-audit job matches a recipe instead of improvising one.
- `~/.config/opencode/agents/auto_checker_spinner.md` is unchanged in body
  (byte-identical to its source) and still carries `mode: subagent`, an edit
  deny, read/glob/grep allows, and a shell deny, which is the shape the trial
  ran against.

The trial above measured the deployed `1.0.47` skill; this deploy moves the
deployed tree to `1.1.1`. The five contract checks do not depend on that
version gap, but a re-run of job 2 on the refreshed tree is the measurement
that would exercise the serial-loop recipe end to end, and it is not part of
this record.
