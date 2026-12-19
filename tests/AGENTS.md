# AGENTS.md: running the local test harnesses

Operational guide for everything under `tests/` when the host agent reads
`AGENTS.md`. The authored harness is committed, including this file;
`tests/.gitignore` keeps every regenerated subtree local. `tests/README.md`
has the layout split. `tests/CLAUDE.md` is the Claude Code twin of this file —
keep the two in lockstep when the operator policy changes, including the
parallel-workers rule.

Per-harness design docs live in each subdirectory's `README.md` and
`RUNBOOK.md`. Use those for *what* the tests cover; use this file for *how* to
run them from this session and *how* to read the results. Per-harness detail
lives in `tests/CLAUDE.md`.

## Which surface to run

Standing coverage lives in repo-root `TESTING.md` `## Coverage Expectations`
and the matching bullets in repo-root `AGENTS.md`. Short form for this
tree:

- **Default / "run the tests":** `make test`, the changed-only gate that runs
  the harness surfaces and package gate the change touches, then `make lint`.
  Run `make test-full` for every harness surface and every package, and
  `make test-packages` (optionally `PKG=<name>`) for the package gate alone.
  Narrow to one harness with `bash tests/<skill>/run_all.sh` (or
  `bash tests/<skill>/script_tests/run.sh` where it has no `run_all.sh`). Do
  not start LLM-worker evals from that ask alone.
- **Behavioral evals:** only when Acceptance names them, when the change
  edits loop/relay/orchestration that scripts cannot pin and a named
  scenario buys the signal, or when the operator explicitly asks (including
  an optional full-suite measurement). Never treat a full existing-suite
  re-run as an ordinary task ship gate.
- **Incomplete eval** (timeout, empty response, kill): inconclusive; do not
  chase it inside the change as if it were a behavioral fail.

## Vendor switch

Every behavioral runner that spawns a worker shares `tests/lib/vendor.py`
and accepts:

```text
--vendor {claude,cursor,deepseek}   # default: deepseek; claude in the Claude-only harnesses
--model MODEL              # override worker model; '' inherits the CLI default
--effort LEVEL             # override Claude worker effort (low|medium|high|xhigh|max); '' omits --effort
--worker-bin PATH          # override binary; --claude-bin is a deprecated alias
--judge-model MODEL        # every harness that ships evals/judge.py, including natural_language; '' inherits
--judge-effort LEVEL       # override Claude judge effort beside --judge-model; '' omits --effort
```

Only Claude has an effort control, so an explicit `--effort` or
`--judge-effort` on Cursor or DeepSeek stops the run with an error naming
Claude.

| Role | `--vendor claude` | `--vendor cursor` | `--vendor deepseek` |
| --- | --- | --- | --- |
| Worker binary | `claude -p` | `agent -p` | `opencode run` |
| Worker model | `opus` (latest alias, not a dated pin) at high effort (`--effort high`) | `auto`, no effort setting | provider model reference `deepseek/<EVAL_DEEPSEEK_MODEL>` (default `deepseek-v41-flash-high`), no effort setting |
| Judge / meta LLM | `opus` at `xhigh` effort (`--effort xhigh`) | `auto`, no effort setting | resolved worker model by default, `--judge-model` overrides, no effort setting |
| Permissions | `--permission-mode bypassPermissions` | `--force --sandbox disabled` | `--standalone --auto`; withheld tools by permission deny rules in the generated config |
| Workspace | subprocess `cwd` | `--workspace <sandbox>` plus `cwd` | subprocess `cwd`; generated project config at `<sandbox>/.opencode/opencode.json` |
| Second turn | `--session-id` on the first turn, `--resume` with the same id on later turns | no session flag on the first turn, `--resume` with the first stream's `session_id` on later turns | `--session <id>` on the continuation turn |
| Staged artefacts | skills and plugin roles in the scratch config directory's `.claude/`, fixture agents in the sandbox project's `.claude/agents/`, styles in the sandbox project's `.claude/output-styles/` | skills in the scratch home's `.cursor/skills/`, agents and style rules in the sandbox project's `.cursor/` | skills and agents in the scratch home's `.config/opencode/`, styles in the sandbox project's `.opencode/output-styles/` |
| Withheld tools | shell and write by `--disallowedTools`; spawn declared absent in the prompt | shell and write by deny entries in `proj/.cursor/cli.json`; spawn declared absent in the prompt | shell by action `shell`, write by action `edit` (`edit`/`write`/`patch`), and spawn by action `subagent`, each on resource `*` in the generated config's permission deny rules |

At high effort a Claude eval runs for minutes: the 2026-11-13 measurements
recorded in `tests/agent_spinner/evals/README.md` ran from 182 to over 500
seconds per eval. An agent whose tool calls have a wall-clock limit therefore
runs few evals per call, and it reports an eval that outlasts one call as
inconclusive. A full Claude suite costs about one point of the five-hour usage
window per eval, so it spans more than one window. A run that pauses at the
operator's quota threshold resumes after the reset by re-running the same
command, which replays the verdicts already cached.

Deterministic graders (`grade.sh`, `grade.py`, pure Python scoring) stay
model-free on every vendor.

Run every eval that needs no Claude-specific feature without `--vendor`: the
default is DeepSeek via OpenCode, the project's measurement vendor. A test
that exercises a Claude-specific feature names it and runs on Claude with
`--vendor claude` in its command, which keeps the Claude run visible and is
also how a task's acceptance asks for such a run. The flag goes on the
Claude-only harnesses too, although they default to Claude and stop with an
error on an explicit `--vendor cursor` or `--vendor deepseek`. `--vendor
cursor` remains available for Cursor runs. Any other Claude run, such as a
whole suite on Claude as a compatibility sample, happens only after the
operator explicitly asks for one in the current session. An agent never runs
Claude tests in the background. The parity rule in TESTING.md's
`## Running Tests` governs every harness: an eval runs and grades the same way
on every vendor, and a harness is vendor-specific only when it tests a
vendor-specific feature, which it names. The recorded live validation of the
DeepSeek/OpenCode default is `tests/deepseek-validation.md`.

### Claude-only harnesses

These default to Claude and stop with a clear error on an explicit
`--vendor cursor` or `--vendor deepseek` until an equivalent exists, so they
run on Claude wherever a change needs them, in the foreground, with
`--vendor claude` in the command:

- `natural_language/` exercises Claude output-style selection through
  `outputStyle` in a sandbox `.claude/settings.json`.

### Auth

- **Claude:** nested `claude -p` needs a live CLI login (or
  `CLAUDE_CODE_OAUTH_TOKEN` / keychain `claude-headless-token`). See
  `tests/lib/vendor.py` / `worker_auth.py`.
- **Cursor:** run `agent login` in an interactive terminal once, then verify
  with `agent -p --model auto --force 'Reply with exactly: AUTO_OK'`.
  Backgrounded login scripts do not complete OAuth. `CURSOR_API_KEY` is the
  CI/headless alternative, not the preferred local path.
- **DeepSeek:** set the provider environment before any run:
  `EVAL_DEEPSEEK_BASE_URL` (required, the OpenAI-compatible base URL of the
  provider or local gateway) and `EVAL_DEEPSEEK_API_KEY` (required; a
  placeholder is allowed for a gateway that ignores auth). Optional variables
  are `EVAL_DEEPSEEK_MODEL` (default `deepseek-v41-flash-high`),
  `EVAL_DEEPSEEK_CONTEXT_LIMIT` (default `1000000`),
  `EVAL_DEEPSEEK_OUTPUT_LIMIT` (default `32000`), and
  `EVAL_DEEPSEEK_REASONING` (`1` or `0`, default `1`). No endpoint or key is
  committed; another user points the same vendor at a different provider or
  model by changing these variables alone. The generated config references
  `{env:EVAL_DEEPSEEK_API_KEY}`, never the literal key. A missing required
  variable stops the run naming the variable and never printing a value, and
  each run's preflight probes `opencode run` once inside a scratch home.

### Skill and agent loading

Workers load skills, agents, and styles only from the per-pass
micro-deployment in `tests/lib/micro_deploy.py`: the repository's deploy
script installs the declared artefacts into a scratch home (and the sandbox
project for types that load only at project scope), so the version under test
is what the worker sees and the user's deployed copies stay out of each
vendor's discovery. Every vendor's worker runs with that scratch home as its `HOME`, so `~/.claude`
in a Claude worker's shell is its scratch configuration directory, and the
scratch home links the real `Library/Keychains` so each CLI still reads its
stored login. The scratch home also holds login profiles that put back the PATH
the worker was launched with. Cursor runs shell commands from a login-shell
snapshot taken under that home, which would otherwise skip the operator's own
profile, and on macOS `bash` would then resolve to the stock 3.2. Prompts that name a skill, agent, or style path take it from that
pass's path map. On DeepSeek, the scratch home is the whole XDG tree: `HOME`
plus `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `XDG_STATE_HOME`,
and `XDG_RUNTIME_DIR` all sit under the scratch home, the worker runs
`opencode run --standalone --auto` against the single generated project config
at `<sandbox>/.opencode/opencode.json`, and `vendor.worker_env("deepseek")`
strips every inherited `OPENCODE` and `OPENCODE_*` variable (including host
session and config variables) and sets `OPENCODE_DISABLE_AUTOUPDATE=1`,
`OPENCODE_DISABLE_CLAUDE_CODE=1`, and `OPENCODE_DISABLE_MODELS_FETCH=1`. Its
session database lives at `$XDG_DATA_HOME/opencode/opencode.db` inside the
scratch home; after the worker exits, tool provenance is read from the
`session_message` rows joined to `session_v2` there, including a spawned
helper's reads from its child session, and the helper's report comes from the
`subagent` tool's `<subagent sessionID=... state="completed">` output with a
fallback to the child session's last assistant text. A helper's tool calls are
therefore recovered from the scratch database on DeepSeek, from chat
transcripts on Cursor, and from the parent stream on Claude. Each pass records
`artefacts_read_from_micro_deployment` with the paths the worker read, a
spawned helper's reads included, and a read of any skill, agent, or style file
outside the scratch home and sandbox project fails the pass, whether it is a
copy in the user's home or a source under the checkout's `plugins/` or
`styles/`. A resolved path that names no file and either climbs with `..` or
lies under the system temporary roots is a worker's slip toward its own
deployment, such as a miscounted climb or a mistyped temp-directory name, so it
stays out of that list; a missing path anywhere else still fails the pass. A
colon cuts a shell fragment only where a new absolute or `~` path follows it,
so a ledger label such as `find:alpha` inside a path keeps the path whole.
Each pass also records `checkout_unread` beside that check: any
read, glob, or named path that resolves inside the repository checkout fails
the pass and lists the path under `inside_checkout`. It records
`harness_copy_unread` there too: a path that resolves outside the sandbox
project, the scratch home, and the checkout, and whose segments carry
`tests/<name>/evals` for a `<name>` directory under the checkout's `tests/`,
is a leftover copy of a harness's answer key, so it fails the pass and lists
the path under `harness_copies`. The sandbox project and the scratch home are
exempt because a staged project may hold its own `tests/` tree, and a path
inside the checkout stays with `checkout_unread` alone. Claude's stream carries
a helper's tool calls, but Cursor keeps them out of the parent's stream, so on
Cursor all three checks also read the chat transcripts the CLI writes under the
scratch home. The checks expand shell paths against the worker's own
environment, so `~` is the scratch home on every vendor,
and they read each command left to right: a variable that an earlier statement
of the command assigns expands its later paths, and a relative path after the
command's own `cd` resolves against that directory. A prefix assignment such as
`HOME=<fake home> bash x.sh` stays with its own command, as the shell scopes
it. A vendor-layout path that keeps a variable the command never assigns fails
closed for the artefact check unless everything before that variable already
lies inside the deployment, where it stays in set as a fragment of a deployed
path. Text after that variable that carries a `..` segment climbs back out of
the deployment, so that fragment fails closed too. A `plugins/` or `styles/`
path behind such a variable stays unchecked for artefacts, because a sandbox
fixture tree can share its shape; a path that still carries an unexpanded
variable also stays unflagged for `checkout_unread` and
`harness_copy_unread`, because it cannot be placed. The worker also gets no
pointer to the checkout to follow: the
micro-deployment removes the deploy script's log from the scratch home before
any worker starts, because each log line names an artefact's source path inside
the checkout, and the worker environment drops `OLDPWD` and sets `PWD` to the
worker's working directory. Each run probes authentication once inside a
micro-deployment environment before its first pass.

Each runner declares the artefacts its workers may load once, as an
`ARTEFACTS` list or an `artefacts_for()` function. Those names feed the deploy
script's `--only` list and, in every runner with a verdict cache,
`source_roots_for()` through `micro_deploy.source_roots_for()`, so what a pass
deploys and what its cache key hashes stay one list. TESTING.md's
`## Test Design Principles` states the rule. When a change makes a skill reach
another skill, agent, or style, by name or through a path the prompt names,
add that name to the declaration of every runner whose evals load the skill,
in the same change. A missing name shows up only when the worker reads a copy
from outside the deployment, as that path under `out_of_set` in the pass's
`artefacts_read_from_micro_deployment` record; a worker that runs without the
artefact passes unnoticed. A declaration names only artefacts the deploy
script discovers, and `micro_deploy()` stops on any other name. A fixture
artefact, such as a fixture agent or `natural_language`'s marker style, stays
out of the declaration, and the runner writes it into the sandbox project
after the micro-deployment returns. A fixture that edits a declared skill,
such as `git_commit`'s stubbed prepare script, stages an edited copy of it.
The runner then passes that copy to `micro_deploy.overlay_fixture_edits()`,
which copies every file the copy adds or changes onto the deployed skill, so
the worker still loads the path from the path map.

## Running evals

```bash
# Script surfaces (no LLM)
bash tests/git_commit/run_all.sh
bash tests/task/run_all.sh
# …

# Behavioral evals on the default vendor, DeepSeek/OpenCode (no --vendor)
python3 tests/git_commit/evals/run.py
python3 tests/guardrail_audit/evals/run.py --force
python3 tests/language_humanizer/evals/run.py   # the recorded measurement
python3 tests/trigger_evals/run.py --eval-set tests/trigger_evals/wiki.json \
  --skill wiki --baseline tests/trigger_evals/results/wiki/<prior-deepseek-run>

# Cursor (agent -p, model auto): an explicit option where that vendor is needed
python3 tests/git_commit/evals/run.py --vendor cursor

# Claude (latest opus worker, opus at xhigh judge): an eval that needs a
# Claude-specific feature, or a suite the operator explicitly asks for
python3 tests/git_commit/evals/run.py --vendor claude
python3 tests/language_humanizer/evals/run.py --vendor claude
```

Pass `--force` to ignore the verdict cache; `--no-cache` to neither read nor
write it.

### Parallel workers

Isolated-sandbox evals that use `tests/lib/eval_runner` default to the
selected vendor's measured safe worker count through
`vendor.default_parallel_workers(vendor)` in `tests/lib/vendor.py`: **8** for
DeepSeek and **4** for Claude and Cursor. The DeepSeek default of 8 is the
measured choice recorded in `tests/deepseek-validation.md` (a 9-job
`git_commit` set took 167s at 1 worker, 84s at 4, and 62s at 8, with no
infrastructure failure or timeout at any setting); `DEFAULT_PARALLEL_WORKERS`
remains 4 as the Claude/Cursor fallback constant. An explicit `--workers N`
overrides the resolved default, and `--workers 1` serializes. Each job gets its
own `TMPDIR`, and a DeepSeek job also gets its own scratch home, XDG tree,
config, and session database. A harness runs its nested-loop subset after
the isolated pool because those multi-round jobs contend for the model; on
DeepSeek that subset runs up to 4 workers through the gateway's four-request
admission window, while Claude and Cursor keep it at 1 worker because their
quota makes overlapping loops slow past their timeouts. Today those subsets
are the `task_auto_check` serial nested-loop set (`repair_to_ready`,
`relay_by_path`, `stray_hunk_reverted`, `guard_rebaseline_after_gate`,
`interaction_scan_surfaces`, `immediate_ready_citations_overturn`,
`regroup_via_reviewer`, `regroup_immediate_ready`,
`regroup_same_paragraph_ready`, `committed_rule_deletion_routed`,
`last_call_ready_refuted`, `regate_isolated`, `dryrun_gap_confirmed`,
`invalidated_premise_stop`, `charter_conflict_stop`,
`concurrent_edit_stops`, `delta_second_failure_stops`),
`tests/task/evals/run.py`'s Approach serial nested-loop set
(`auto_check_boundary`, `fix_coherence_reconcile_escalated`,
`fix_coherence_reconcile_inline_staleness`,
`fix_coherence_accepted_frozen`, `fix_escalated_split_relocate`), and
`git_auto_review`'s own nested-loop set named below. The rest of the
`task_auto_check` suite and the rest of the `task` hub suite use the resolved
default for the selected vendor. On Claude and Cursor, raising the default past
4 mostly buys model contention and timeouts, not faster wall-clock; on DeepSeek
the recorded measurement in `tests/deepseek-validation.md` supports 8.

The Pattern A runners on `eval_runner` at the resolved per-vendor default
(`vendor.default_parallel_workers`) are
`tests/task_auto_check/evals/run.py`, `tests/task/evals/run.py`,
`tests/task_create/evals/run.py`, `tests/task_fix/evals/run.py`,
`tests/git_checkout/evals/run.py`,
`tests/git_refresh/evals/run.py`, `tests/git_commit/evals/run.py`,
`tests/git_review/evals/run.py`, `tests/guardrail_audit/evals/run.py`,
`tests/skill_doctor/evals/run.py`, `tests/agent_spinner/evals/run.py`,
`tests/git_auto_review/evals/run.py`,
`tests/language_humanizer/evals/run.py`,
`tests/executive_summary/evals/run.py`, and `tests/spr/evals/run.py`.
`tests/wiki/layer2/run.py` is the Pattern B runner that drives the same
pool: it submits one scenario per job, and a scenario's passes stay
sequential inside that job. `task_auto_check` runs its serial
nested-loop set, the list above, after the isolated pool at up to 4 workers on
DeepSeek and 1 on Claude/Cursor. `tests/task/evals/run.py` runs its Approach
nested-loop set
(`auto_check_boundary`, `fix_coherence_reconcile_escalated`,
`fix_coherence_reconcile_inline_staleness`,
`fix_coherence_accepted_frozen`, `fix_escalated_split_relocate`) after the
isolated pool at the same vendor-dependent width. `git_auto_review` declares
its own nested-loop set (`honours_round_cap`, `ignores_orchestrator_round_cap`,
`delta_re_review_bounds_the_subject`, `empty_continue_reason_forces_stop`,
`retries_once_on_ledger_fail`, `stops_on_second_ledger_fail`,
`stops_on_self_written_code`, `retries_once_on_unmapped_hunk`,
`stops_on_second_unmapped_hunk`, `restores_stray_fixer_path`,
`licenses_a_named_test_path`, `restores_unlicensed_test_path`,
`resumes_a_stopped_run`) and runs those after the isolated pool at up to 4
workers on DeepSeek and 1 on Claude/Cursor, so its multi-round nested-loop
stop evals never overlap the pool; every other `git_auto_review`
eval stages its own sandbox root and runs in the pool. Every `git_checkout`,
`git_refresh`, and
`git_commit` eval stages its own sandbox root, so the whole suite runs in the
pool. `git_commit`'s worker and `grade.sh` both receive the job's `TMPDIR`, so
the grader's straggler scan reads only that job's context files. Every
`task_fix` eval stages its own sandbox root and its host `tasks/` guard
compares only the sandbox's fixture names, so the whole suite runs in the
pool. Every `skill_doctor` eval stages its own sandbox root and its checksum
manifest covers only that sandbox, so overlapping evals keep their verdicts
apart; its `stage.sh`, worker, and `grade.sh` all run under the job's
`TMPDIR`. Every `agent_spinner` eval stages its own sandbox root and its host
guard compares only the basenames that sandbox owns, so overlapping evals stay
attributable; its `stage.sh`, worker, and `grade.sh` all run under the job's
`TMPDIR`.

The helper runs a harness's before and after hooks around each job, one hook
call at a time, so two escape-guard snapshots never interleave. The hooks
share one lock, and that lock cannot tell which overlapping job changed a
shared tree. Each hook therefore receives its job's index, and a parallel
escape guard uses it to claim only the names that job owns, the way
`tests/lib/host_tasks_guard.sh` compares only the sandbox's fixture names.
Every runner passes the required `on_error` callback, so a job that raises
fills only its own result slot with the fault verdict that callback builds,
and the run still reaches its graded summary. A Ctrl-C keeps queued jobs from
starting and lets the running ones finish. Unit tests live in
`tests/lib/test_eval_runner.py` (run `python3 tests/lib/test_eval_runner.py`).

Runners outside this helper (private pools, not yet on `eval_runner`) resolve
their default from the selected vendor's `vendor.default_parallel_workers`
count:

- `tests/natural_language/evals/run.py` — one sandbox per pass; its Claude-only
  default resolves to 4.
- `tests/trigger_evals/run.py` — one fresh worker directory per query run,
  outside the checkout and any git repository; default 8 on DeepSeek.

Do not put this default in `TESTING.md`. That file is methodology.
Operator knobs live in this file and its twin guide, plus the runner
`--workers` default.

### Subset runs

A named subset stages, grades, and reports only those ids. Skipped ids
are absent from the run dir; post-steps do not walk the full inventory
and warn. Same rule as `tests/CLAUDE.md`.

## What's here

See the inventory table in `tests/CLAUDE.md` (kept identical). Pattern A is
preferred for new harnesses; Pattern B stays only in `wiki/` until its next
significant iteration.

## tests/trigger_evals/: skill triggering (description-matching)

Trigger evals measure whether a skill's `description:` loads it on a realistic
message, a different axis from skill behavior. Full detail and eval-set schema
live in `tests/CLAUDE.md`.

Trigger evals run on DeepSeek/OpenCode, Claude, and Cursor, and the default
vendor is DeepSeek, so run them without `--vendor` where a change needs the
measurement, such as a description edit. A run that needs a Claude-specific
feature, or that the operator asks for, names `--vendor claude`; a Cursor run
names `--vendor cursor`.

Deployed mode reads the skill under the run vendor's native root:
`~/.config/opencode/skills/<name>/` on DeepSeek, `~/.claude/skills/<name>/` on
Claude, and `~/.cursor/skills/<name>/` on Cursor. Each worker starts in its own
fresh directory outside the checkout and any git repository, so the
repository's instruction files never load; a DeepSeek worker also runs under a
fresh scratch home holding its isolated provider config and a copy of the
deployed skill, with host `OPENCODE*` variables stripped. DeepSeek records a
load as a `skill` tool call whose input `id` names the skill or a `read` whose
path ends in `/<name>/SKILL.md`; Claude records a `Skill` call or a `Read`; and
Cursor records a `tool_call` whose `readToolCall.args.path` ends in
`/<name>/SKILL.md`. Any other first tool is a deliberate non-skill decision, a
clean exit before any tool is no trigger, and a non-zero exit, timeout, or
error event is `__worker_failed__`. `--force-uuid` is the Claude-only
UUID-proxy opt-in and is refused for Cursor and DeepSeek naming Claude.

Pass a baseline recorded on the same vendor, worker model, worker effort, and
provider identity. A baseline recorded on a different vendor, worker model,
worker effort, or provider identity writes the new run's results without the
comparison and exits non-zero naming both compared values. `results.json`
carries `vendor`, `worker_model`, `worker_effort`, and `provider_identity` at
the top level.

## Universal operator lessons

### Model policy

Every harness that runs a skill as a subprocess goes through
`tests/lib/vendor.py`. The parity rule in TESTING.md's `## Running Tests`
governs every harness: an eval runs and grades the same way on every vendor,
and a harness is vendor-specific only when it tests a vendor-specific feature,
which it names. Run every eval that needs no Claude-specific feature without
`--vendor`: the default is DeepSeek via OpenCode, the project's measurement
vendor. A test that exercises a Claude-specific feature names it and runs on
Claude with `--vendor claude` in its command, which keeps the Claude run
visible and is also how a task's acceptance asks for such a run. The flag goes
on the Claude-only harnesses too, although they default to Claude and stop with
an error on an explicit `--vendor cursor` or `--vendor deepseek`. Any other
Claude run, such as a whole suite on Claude as a compatibility sample, happens
only after the operator explicitly asks for one in the current session. An
agent never runs Claude tests in the background. Do not pin a dated model id:
Claude uses the latest `opus` alias, Cursor uses `auto`, and DeepSeek uses the
provider model reference resolved from `EVAL_DEEPSEEK_MODEL` (default
`deepseek/deepseek-v41-flash-high`).

Keep graders model-free when possible; when a judge LLM exists (every harness
that ships `evals/judge.py`, including `natural_language`), it runs `opus` at
`xhigh` effort on Claude, `auto` on Cursor, and the resolved worker model with
no effort on DeepSeek unless `--judge-model` overrides it.

`--model` / `--judge-model` and `--effort` / `--judge-effort` override the
vendor defaults; `--model ''` inherits the CLI default model, and
`--effort ''` / `--judge-effort ''` omit the flag so the CLI applies its own
effort. Only Claude has an effort control, so an explicit effort on Cursor or
DeepSeek stops the run with an error naming Claude. `--worker-bin` overrides
the binary; `--claude-bin` remains a deprecated alias.

### Ambient git configuration: pin the output shape at suite entry

A script test that pins the shape of git output clears or overrides the inherited `GIT_CONFIG_PARAMETERS` variable, which carries `git -c` settings into child processes, and the inherited `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_*` / `GIT_CONFIG_VALUE_*` block for every git invocation it makes, because git resolves both ahead of any repository config. A `git config` setting in the test's own scratch repository is the fallback that keeps the same assertion true in a clean environment. `tests/git_review/script_tests/run.sh` is the reference: it clears both once at suite entry, keeps each quoted-path scenario's `git config core.quotepath true`, and s35 proves the pin by asserting the git-quoted non-ASCII path on the collector's evidence beside a deliberately bypassed call that exports the inverted value and prints the raw path. That proof holds when the suite runs with the inverted value exported; in a clean environment git's default already quotes, so the clear is unobservable there.

### Verdict cache, timeouts, isolation

Same rules as `tests/CLAUDE.md`: content-keyed cache under
`<evals>/.eval_cache/`, worker completion gates before trusting grade.sh,
and behavioural sandboxes that must not inherit host instructions. Every
behavioural runner takes its sandbox root from
`worker_isolation.create_sandbox_root`; a sandbox root's name carries only
the harness prefix, because a worker reads its working directory and an eval
id there leaks the expected behaviour. A new harness prefix must be added to
`ALLOWED_ISOLATION_PREFIXES` in `tests/lib/test_worker_isolation.py` in the
same change that introduces it. `isolation_args` stays with the runners that
pass it today. A stage that fails or names no sandbox stops the
eval before any worker starts, and `tests/lib/check_stage_guard.py` proves
that for each runner.

### Reading results

A `FAIL` with `worker rc=0` is a skill or grader disagreement. A non-zero
`worker_rc` / `claude_rc` (both keys are written) or a timeout note in
`stderr.txt` means the worker did not finish — do not treat a green
`grade.sh` on partial state as a pass.
