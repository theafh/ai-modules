# CLAUDE.md: running the local test harnesses

Operational guide for everything under `tests/`. The authored harness
is committed, including this file; `tests/.gitignore` keeps every
regenerated subtree local. `tests/README.md` has the split and the
matching `make lint` prunes.

Per-harness design docs live in each subdirectory's `README.md` and
`RUNBOOK.md`. Use those for *what* the tests cover; use this file for
*how* to run them correctly from inside a Claude Code session and
*how* to read the results without misleading yourself. Keep this file in
lockstep with `tests/AGENTS.md` when operator policy changes.

## Which surface to run

Standing coverage lives in repo-root `TESTING.md` `## Coverage Expectations`
and the matching bullets in repo-root `CLAUDE.md`. Short form for this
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

## What's here

Scenario counts come from each harness's
`bash tests/<harness>/script_tests/run.sh` tally line where it has that
script, and from `jq '.evals | length'` on its `evals/evals.json` where it
does not; eval counts come from that `jq` count, and fixture counts from
`ls tests/<harness>/evals/fixtures` beside that harness's shared helper
files.

| Subdir | Skill | Pattern | What it covers |
| --- | --- | --- | --- |
| `executive_summary/` | `executive_summary` | Pattern A (prose-only skill) | `script_tests/run.sh` proves `grade.sh`'s PASS direction and one FAIL direction for each deterministic check (length window, list markers, self-rating, invented term); `evals/` holds two behavioral evals over two fixtures, run through `evals/run.py` in the shared `tests/lib/eval_runner` pool with `grade.sh` and the refute-biased `judge.py` for fidelity and ordering. |
| `spr/` | `spr` | Pattern A (prose-only skill) | `script_tests/run.sh` proves `grade.sh`'s PASS direction and one FAIL direction for each deterministic check (bullet coverage, numbered lists, trailing punctuation, out-of-scope terms, the 1-to-10 rating), plus the judge-record case over the committed `non_overlap/` pair; `evals/` holds two behavioral evals over the staged `priming_basics/` and `memory_systems/` fixtures beside the `non_overlap/` evidence fixture, run through `evals/run.py` in the shared `tests/lib/eval_runner` pool with `grade.sh` and the refute-biased `judge.py` for reconstructability and non-overlap. |
| `wiki/` | `wiki` | Pattern B (legacy two-layer) | Layer 1 deterministic script unit tests, including a scenario proving `layer2/grade.py` exits non-zero on an empty-delivery pass and one proving `layer2/aggregate.py` refuses a baseline recorded on other worker settings, + Layer 2 LLM skill-behavior evals via custom orchestrator. |
| `git_commit/` | `git_commit` | Pattern A (skill-creator-aligned) | `script_tests/` bundled-script unit tests plus the eval runner's stop on a failed or empty stage and the grader's per-job `TMPDIR` straggler scan + `evals/` behavioral evals run through `evals/run.py` (stage → vendor worker → grade) in the shared `tests/lib/eval_runner` pool. |
| `git_checkout/` | `git_checkout` | Pattern A (skill-creator-aligned) | `script_tests/` bundled-script unit tests over staged clones with real remotes (branch resolution, the no-prune fetch, the ambiguity hold, both miss causes, both dirty-worktree branches, the post-checkout hook-failure outcomes and exit code 6, the usage and `SKILL.md` code-6 report layers) plus the eval runner's stop on a failed or empty stage and the inert-worker grader pin + `evals/` behavioral evals run through `evals/run.py` (stage → vendor worker → grade) in the shared `tests/lib/eval_runner` pool. |
| `git_review/` | `git_review` | Pattern A (skill-creator-aligned) | `script_tests/` bundled-script unit tests over staged clones with real remotes (the fetch-before-diff order, the two commit walks, base-side versions of deleted files, the test merge, the head-vs-upstream relationship behind the fast-forward decision, stub-`gh` thread and thread-comment pagination, the heading-range helper, the size profile with its line counts, its conflicted files, and its binary-path listing with renamed and copied files under their new paths and a renamed file classified by its new path, and its share counting a vendored binary once, and the located secret-scan hits, Compose, YAML, Go `:=`, and suffixed and camelCase key-name assignments among them, with the manual-fallback blocks run under bash and zsh) plus the eval runner's stop on a failed or empty stage and the inert-worker grader pin + `evals/` every id in `evals.json` over the fixtures under `evals/fixtures/` run through `evals/run.py` (stage → vendor worker → grade) in the shared `tests/lib/eval_runner` pool. |
| `git_auto_review/` | `git_auto_review` | Pattern A (skill-creator-aligned) | `script_tests/` drives the bundled scripts under `scripts/` (relay init with the staleness clear and the marked preseed pairs, the ledger runner's exit and per-line contract, the round-1 pre-fix artefacts `pre-fix.patch`, `pre-fix.untracked.tar`, and `pre-fix.ignored.manifest` and the once-only baseline pair, the scripted round diff (`run_round_diff.sh`) over the pre-fix state, the gate-window tree guard (`run_gate_guard.sh`), and the Restore procedure reproducing the captured worktree with the index untouched) plus the static skill and agent contracts, the Makefile `.git_auto_review` prune, the shared isolation allowlist, and the inert-worker grader pin + `evals/` behavioral evals over staged git fixtures via `evals/run.py` (including the direct-agent delta verifier evals `maps_a_zero_context_round_diff` and `declares_inability_for_truncated_round_diff`), with its nested-loop set run after the isolated pool at up to 4 workers on DeepSeek and 1 on Claude/Cursor. |
| `language_humanizer/` | `language_humanizer` | Pattern A (prose-only skill) | `run_all.sh` drives the static SKILL.md / registration contract and the eval runner's stop on a failed or empty stage in `script_tests/`, the grader unit tests in `evals/test_grade.py`, the judge-command unit tests in `evals/test_judge.py`, and the runner unit tests in `evals/test_run.py`, which prove every run and re-grade record names the vendor and the worker and judge model and effort and that a re-grade refuses to compare across judge settings; `evals/` runs 3 scenarios × fixed 5-pass denominator, each pass and judge call isolated through `tests/lib/worker_isolation.py` and recorded on the default DeepSeek/OpenCode worker, graded by deterministic `grade.py` (word counts, ledger items, prose shape) + refute-biased `judge.py`. |
| `natural_language/` | `natural-language` | Pattern A (behavioral only) | 2 scenarios over fixed denominators (`connected_rewrite` 10 passes with `paragraphs_open_with_point` at 8 of 10, `chat_brevity` 5); deterministic `grade.py` (word count, pronoun openings, list-or-colon series, em dash, canary/shadow-share first-use gloss, chat length) + refute-biased `judge.py` for four source relations and shape. `evals/test_run.py` checks the style-route preflight, the runner's stop on a failed or empty stage, and the settings block (vendor, worker and judge model and effort) that every `verdict.json`, the summary, the report, and the console header carry; `evals/test_grade.py` proves an empty chat delivery makes `grade.py` exit non-zero; `evals/test_judge.py` proves the judge command carries the resolved judge model and effort. |
| `task/` | `task` (family hub) | Pattern A (skill-creator-aligned) | `script_tests/run.sh` unit-tests the bundled `lint.py`, `discover_tasks.sh`, `init_tasks.sh`, and `prior_art_scan.py`; `script_tests/contract_run.sh` asserts the family contract across the hub, its siblings, and the family agents; `evals/test_run.py` checks that no eval grading the sandbox's whole `git status` declares an artefact the micro-deployment writes into the sandbox project, and that the runner stops on a failed or empty stage; `script_tests/run.sh` also carries the inert-worker grader pin; `evals/` holds a behavioral eval per family member, and the runner passes the captured response to the grader through `RESPONSE_FILE`. `run_all.sh` drives the two script runners and `evals/test_run.py`. |
| `task_create/` | `task_create` | Pattern A (skill-creator-aligned) | `script_tests/run.sh` checks `evals/grade.sh` verdicts on staged fixtures carrying chosen task bodies, every fixture's git identity, the eval runner's stop on a failed or empty stage, and the inert-worker grader pin (`tests/lib/inert_worker_probe.py --harness task_create`); `evals/test_run.py` pins the parallel surface (`--workers` defaults to the resolved per-vendor default (8 on DeepSeek, 4 on Claude/Cursor), `evals.json` id order, the `tests/task_create/workspace` run root, the `timing.json` fields the measurement reads, concurrent dispatch through `tests/lib/eval_runner.run_jobs`) and proves the host guard under two overlapping real jobs; no `run_all.sh`, so run `bash tests/task_create/script_tests/run.sh` and `python3 tests/task_create/evals/test_run.py` directly. Staged evals over the base **Decide or label** rule and the `<prior_art>` classes as the create path applies them — the Novel class, the Already an open task class, and the Already implemented class (`reconcile-recorded`, `labeled-why-open`, `guardrail-bound-surface`, `related-precedent-novel`, `create_already_open`, and `create_already_implemented`); the bundled scripts it drives are covered under `task/script_tests/`. |
| `task_fix/` | `task_fix` | Pattern A (skill-creator-aligned) | `script_tests/run.sh` checks `evals/grade.sh` on staged fixtures and chosen responses, and the eval runner's stop on a failed or empty stage; `evals/test_run.py` pins the parallel surface (`--workers` defaults to the resolved per-vendor default (8 on DeepSeek, 4 on Claude/Cursor), `evals.json` id order, the `tests/task_fix/workspace` run root, the `timing.json` fields the measurement reads, concurrent dispatch through `tests/lib/eval_runner.run_jobs`) and proves the host guard under two overlapping real jobs; no `run_all.sh`, so run `bash tests/task_fix/script_tests/run.sh` and `python3 tests/task_fix/evals/test_run.py` directly. Four staged evals over the base `<lint>` **Repeated-link react protocol**: regroup the live account and leave the archived body quiet, gather a reference page's current state and its edit into one passage, surface a gathering that would leave an Acceptance item nothing to measure, and name a repeat inside one paragraph again in plain text there. Grades the task file's bytes and the run's per-finding disposition line. |
| `task_auto_check/` | `task_auto_check` | Pattern A (skill-creator-aligned) | `script_tests/` static contract checks, parallel-runner checks, the runner's stop on a failed or empty stage among them, and the inert-worker grader pin, + `evals/` over the autonomous readiness loop (repair-to-ready, frozen commitments, isolated re-gates, last-call citation refutation, gate/verifier/drift stops, mechanical lint cleanup). |
| `guardrail_audit/` | `guardrail_audit` | Pattern A (prose-only skill) | `script_tests/` static SKILL.md and registration contract + `evals/` over six staged fixtures with byte-identity grading. |
| `skill_doctor/` | `skill_doctor` | Pattern A (skill-creator-aligned) | `script_tests/` over `resolve_scope.py` and `discovery_safety.py` plus the static contract and the eval runner's stop on a failed or empty stage + `evals/` over six staged fixtures. |
| `agent_spinner/` | `agent_spinner` | Pattern A (bundled ledger) | `script_tests/` static SKILL.md / references / grep / registration contract, the ledger's stdlib-only and read-only-git checks, `script_tests/ledger_run.sh` over the bundled `scripts/run_ledger.py` under the oldest and newest python3, `script_tests/grade_cases.sh` over every case it runs, `script_tests/fixture_stage.py`, which stages every eval and runs the bundled ledger's `accept` on every return a fixture leaves open against its pinned expected refusals, the eval runner's plumbing test, + `evals/` over every id in `evals.json`. Each behavioural eval stages one behaviour and the `smoke_*` evals check the runner's modes; the runner withholds tools under its withheld-tool rule and brackets each eval with a per-eval owned-name host guard in the shared `tests/lib/eval_runner` pool at the resolved per-vendor default (8 on DeepSeek, 4 on Claude/Cursor). |
| `git_refresh/` | `git_refresh` | Pattern A (skill-creator-aligned) | `script_tests/` over the bundled `refresh_repo.sh` on staged repositories, plus the eval runner's stop on a failed or empty stage, eval 3's grade reading the gated order from the helper log, eval 4's grade reading the helper log and response, and the inert-worker grader pin + `evals/` behavioral evals run through `evals/run.py` (stage → vendor worker behind a logging shim around the deployed helper → grade) in the shared `tests/lib/eval_runner` pool. |
| `ai_instruction_writing/` | `ai_instruction_writing` | Pattern A (script-only) | `script_tests/` asserts the static prose contract of a skill that ships no bundled scripts. |
| `ai_instruction_formatting/` | `ai_instruction_formatting` | Pattern A (script-only) | `script_tests/` drives the skill's bundled `scripts/lint_pseudo_xml.py` over fixtures for all four recognised document shapes plus an error file and a warning-only file, asserting the exit status, blocking-issue count, error count, and detected shape per fixture; `run_all.sh` drives it. |
| `charter_guardrail/` | `guardrail` | Pattern A (script-only) | `script_tests/` exercises the `charter_guardrail.sh` hook that protects `CHARTER.md`: its block and allow decisions for Claude, Codex, and Antigravity tool calls and for shell commands that read or write the charter, the `guardrail/charter-*` branch exception, and its behavior without `jq`. It also checks the hook registrations, the Codex deploy wiring, and how the docs and wiki describe Codex plugin-hook trust; no `run_all.sh`, so drive `script_tests/run.sh` directly. |
| `format_rust/` | `format_rust` | Pattern A (script-only) | `script_tests/` greps SKILL.md and the plugin README for the error-versus-invariant model, panic discipline, and clippy wiring; no `run_all.sh`. |
| `update_changelog/` | `update_changelog` | Pattern A (script-only) | `script_tests/` covers the deterministic parts of the incremental day-grouping walk. |
| `deployment/` | the deploy script (no single skill) | Pattern A (script-only) | These script tests execute the real deploy script, so they inherit its `jq`, `perl`, and `rsync` PATH gate. `script_tests/run.sh` covers the OpenCode, Antigravity, and bytecode-exclusion deployment paths, the socket and FIFO backup copy, openrsync vanished-file versus permission exit 23, the startup gate, cleanup-only `--clear-backups` skipping that gate, scope-limited uninstall through a shared three-scope fixture (a scope flag limits removal to that scope, a scopeless run covers every scope, out-of-scope entries are reported and kept) plus the `logged_path_scope` helper's per-target derivation; `script_tests/style_run.sh` covers output-style deployment and uninstall; `script_tests/description_round_trip_run.sh` covers the description round trip through every frontmatter-rebuilding generator (OpenCode, Antigravity, Antigravity style rule, Cursor style rule, Codex TOML) and `rewrite_agent_frontmatter` across the plain, single-quoted, double-quoted, and folded and literal block-scalar forms with clip, `-`, and `+` chomping, including a quote-stripped negative control and a byte-identical real-deploy-log assertion; `script_tests/hook_merge_run.sh` covers the entry-grain hook merge into a shared hook file, its dry-run report, the `@entries:` deploy-log manifest, the manifest uninstall, and the routing and documentation claims that keep the whole-key merge superseded; `script_tests/update_run.sh` covers the log-driven `--update` replay: restoring each recorded scope, one backup per covered global target root, project-scope isolation, dry-run immutability, the vanished-scope drop, foreign-checkout and orphan handling, scope and filter narrowing, and the help, Makefile, and documentation claims. |
| `trigger_evals/` | wiki and `task_*` family skills | local `run.py` wrapper (deployed mode on Claude and Cursor; Claude-only `--force-uuid` UUID-proxy opt-in) | Whether a skill *triggers* on realistic user messages (description-matching), separate from skill *behavior*. |

Pattern A is preferred for new harnesses. Pattern B stays in `wiki/`
until the next significant iteration; don't bring up new harnesses
under Pattern B.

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

## Universal operator lessons

These are the things that bit me in practice. They apply to every
harness here regardless of pattern.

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

### Parallel workers: per-vendor default only where each job has its own sandbox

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

### Subset runs: skipped ids are not visited

A run that names a subset (`--scenario`, positional eval ids) stages,
grades, and reports only those ids. A skipped id is absent from the run
dir. Graders, normalizers, and aggregators walk the run dir and look up
definitions by id. They do not iterate the full inventory and warn,
restage, or skip the rest. Pattern A runners already take this shape
(`ids` nargs). Wiki layer 2 matches it.

### Ambient git configuration: pin the output shape at suite entry

A script test that pins the shape of git output clears or overrides the inherited `GIT_CONFIG_PARAMETERS` variable, which carries `git -c` settings into child processes, and the inherited `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_*` / `GIT_CONFIG_VALUE_*` block for every git invocation it makes, because git resolves both ahead of any repository config. A `git config` setting in the test's own scratch repository is the fallback that keeps the same assertion true in a clean environment. `tests/git_review/script_tests/run.sh` is the reference: it clears both once at suite entry, keeps each quoted-path scenario's `git config core.quotepath true`, and s35 proves the pin by asserting the git-quoted non-ASCII path on the collector's evidence beside a deliberately bypassed call that exports the inverted value and prints the raw path. That proof holds when the suite runs with the inverted value exported; in a clean environment git's default already quotes, so the clear is unobservable there.

### Verdict cache: skip re-running an eval whose inputs haven't changed

Every Pattern-A behavioral runner that imports the shared helper
`tests/lib/eval_cache.py` caches each eval's graded verdict and skips
re-spawning its worker when nothing that determines the verdict has changed.
Verdicts live per-harness in `<evals>/.eval_cache/` (gitignored as run output,
like `workspace/`).

The cache key is a content hash of these inputs: the sources of every
artefact the runner declares for the eval, under the declaration rule in the
model policy section above; the harness definition (the `evals/` dir:
evals.json, stage.sh, fixtures, run.py, and every sibling path), with
`grade.sh` contributing through a per-eval `case "$eval_id"` arm-split only
when bash's own parse confirms the split and the id-binding preconditions hold
(`eval_id` bound once from `$1` and never rebound, no positional change before
the binding outside a `-`-literal guard, every sourced file resolved and free
of rebinding, no `nocasematch`, no re-invocation of the grader), and as the
whole file otherwise; the shared
helpers that decide every cached verdict; the worker model and effort; the
eval id; and the prompt. Skill-tree hashes are whole-tree by default. An eval may carry an
optional `dependencies` map in `evals.json` (skill-root basename → `SKILL.md`
stage element names). When a root's basename appears there, the key hashes
each listed stage body from that root's `SKILL.md` and omits undeclared
top-level stage bodies under that root; every other file under the root, and
every non-stage `SKILL.md` byte, still joins the key fail-closed. An absent or
malformed declaration keeps whole-tree skill contribution. Those helpers are
`eval_cache.VERDICT_HELPERS`: `tests/lib/micro_deploy.py` (the deployment and
the read check), `tests/lib/vendor.py` (the worker command and environment),
`tests/lib/host_tasks_guard.sh` (the host `tasks/` guard), and
`tests/lib/repeated_link_disposition.sh` (the record-bounded disposition-line
reader), so an edit to one re-runs each cached eval once. A helper under
`tests/lib` that starts deciding verdicts joins that list in the same change,
the way a newly reached artefact joins a runner's declaration.
For a task-family eval the declaration names the loaded sibling, the base `task`
skill it reads through `<authority>`, and the
`auto_*_task` agents that the `auto_*` siblings and an escalated `task_fix`
spawn. It also names `task_check` for `task_auto_check` and `task_fix`,
because both reach the `auto_gate_task` agent that wraps it. For `task_fix`
it adds `task_auto_check` as well, because the escalated `auto_shaper_task`
may invoke it. For `git_review` the declaration names the `git_checkout` and
`git_commit` skills it hands work to, the `git_refresh` skill whose
default-branch detection it follows, and the `guardrail` skill whose authority
hierarchy it ranks findings by. For `agent_spinner` it names the
`harness_portability` skill that agent_spinner routes per-harness questions
to, plus any skill an eval's `deploy_skills` harness key names, such as
`task` for the two evals whose stamped target the task family owns. Change any of those and the key moves,
so the cache misses and the eval re-runs. A hit means byte-identical inputs,
over everything the key covers, to a run already graded; a stage an eval's
`dependencies` map leaves out, and a `grade.sh` arm that cannot select the
eval, may differ. The cache therefore never serves a stale pass as long as the
declaration names everything the eval's worker may load, `VERDICT_HELPERS`
names every shared helper a verdict depends on, each `dependencies` map
names every stage its eval's run can reach, and the grader is written in good
faith: no program it executes re-enters `grade.sh`, and neither it nor a file
it sources rebinds `eval_id`, changes positional parameters before the
binding, or changes how bash parses or matches arms through indirection static
inspection cannot read. The split's checks fail closed on every such construct
they recognise, and this condition covers the rest.
Over-inclusion (editing a section of a skill an eval does not declare, when
that eval has no `dependencies` map, still invalidates that eval) only costs
an occasional extra run, the safe direction.

- **Default: on.** A hit prints `CACHED PASS/FAIL … skipped agent -p`, or
  `skipped claude -p` on a Claude run, and replays the stored verdict, writing `cached.json` plus a clearly-bannered
  `response.txt` into the run dir so its shape matches a fresh run.
- **`--force`:** re-run every eval and refresh the cache. Use it to resample
  the stochastic worker on unchanged inputs when you want a fresh draw.
- **`--no-cache`:** neither read nor write the cache.

This is the mechanical backstop for the base `task` skill's
verification-economy rule ("re-run only when the inputs changed"), applied to
the one surface where a needless re-run is dramatically expensive. It trades
LLM-sampling variance for cost; `--force` is the escape hatch when the
variance is what you want. Unit + plumbing tests live in
`tests/lib/test_eval_cache.py` (run `python3 tests/lib/test_eval_cache.py`).

### Host `tasks/` during a task-family run

Each task-family eval copies the host `tasks/` tree into its temp directory at
stage time (`tests/lib/host_tasks_guard.sh`). The isolation checks compare the
live tree to that copy only for basenames the sandbox itself contains. A
parallel `task_auto_check`, or any other edit of a live task the sandbox does
not name, stays outside the comparison. A fixture name that appears, moves, or
is newer than the eval marker in the live tree still fails the eval.

The `wiki/` harness's `real_home_wiki_absent` fail-safe still watches the
operator's wiki tree. Finish a wiki run before editing that tree.

### Cheap-first: probe an LLM-eval fixture before paying for the full loop

For any eval whose worker runs a deep, slow loop (currently the
`task_auto_check` repair loop, ~10 to 33 min per run, timeout-prone),
validate the fixture with the cheapest surface that reveals the same
verdict *before* running the loop. For a readiness-repair eval that means
running the gate skill (`task_check`) alone against the staged fixture: a
single `claude -p` reading that skill, ~1 to 3 min, reporting its verdict and
issue list. A fixture-design bug (an unintended second readiness gap, an
inaccurate premise) caught at the gate costs minutes; the same bug caught
via a full-loop timeout costs 10 to 33. Run the `task_auto_check`
repair-loop evals (the serial nested-loop set named under Parallel workers)
one eval at a time: two of those jobs at once contend for the model and both
slow past their runner's 2305s timeout.
`task_auto_check/RUNBOOK.md` has the specifics
and the grade-check pitfall that goes with them.

### Worker auth: nested `claude -p` reads the stored OAuth login

A `claude -p` worker spawned from inside a Claude Code session (any
harness runner) does not inherit the host session's in-memory auth. The
session env carries `CLAUDECODE` plus `CLAUDE_CODE_SDK_HAS_OAUTH_REFRESH`
/ `CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH` (host-managed refresh that does
not reach grandchild processes), so a child that still sees `CLAUDECODE`
treats itself as nested and expects the parent's SDK-held auth.

**The fix, derived from a sibling skill-eval runner:** strip
`CLAUDECODE` from the worker env so the child is a plain CLI invocation.
It then reads the CLI's own stored OAuth credential (macOS keychain item
`Claude Code-credentials`) directly, and no separate token is needed
while that login is present and unexpired. Never pass `--bare`; it
forces `ANTHROPIC_API_KEY` / `apiKeyHelper` auth and 401s a subscription
login. The shared helper `tests/lib/vendor.py` does this
(`tests/lib/worker_auth.py` keeps Claude-only wrappers for older callers):
its `worker_env()` pops `CLAUDECODE` and the HAS_*_REFRESH flags, and its
`preflight_auth()` fails fast on a dead login with one live `claude -p`
probe (the remediation below) instead of 401-ing every eval. The behavioral
runners build every worker environment from `worker_env()` through the
per-pass micro-deployment, and each run probes once through
`micro_deploy.preflight_auth()`, which runs that check inside a scratch
micro-deployment environment, so a login the scratch configuration directory
cannot reach fails fast too. `language_humanizer` and `natural_language` also
keep the host-environment probe, because their judges run outside the
micro-deployment. `trigger_evals/run.py` uses `worker_env()` directly.

**Failure signature:** worker rc≠0 with
`API Error: 401 Invalid authentication credentials` in `response.txt`,
an expired or absent login, not a skill regression (check `timing.json`
before attributing). The CLI's keychain OAuth is not self-refreshing (a
known bug, anthropics/claude-code#31095, #50743): an expired accessToken
with no usable refreshToken 401s forever. `claude auth status` still
reports `loggedIn` past expiry, so trust the live probe, then re-auth
with `claude auth login` and re-run.

**Optional headless-token override**, for a machine with no interactive
login (e.g. cron). Mint a `claude setup-token` (interactive browser
OAuth; 1-year inference-only token) and park it in the keychain;
`worker_env()` picks it up and it wins over the stored login:

```bash
claude setup-token
security add-generic-password -a "$USER" -s claude-headless-token -w '<token>' -U
```

`CLAUDE_CODE_OAUTH_TOKEN` exported in the shell wins over both, in every
runner, since they all build their worker env from the shared
`worker_env()`.

### Worker isolation

`tests/lib/worker_isolation.py` is the single source of the isolation that
every runner importing it applies. Each worker and each judge stays free of
the host's standing-instruction files that its working directory and ancestor
walk would reach, because it runs under a fresh root outside the home
directory and any git repository.

DeepSeek via OpenCode is the default measurement vendor. Its `opencode run`
worker is isolated by the fresh root, the per-pass scratch home, and the
stripped environment, so its argument list is empty. The Claude branch of the
helper serves compatibility runs and Claude-only product surfaces such as
output-style loading. The Cursor branch remains an explicit option. One Cursor
source stays outside the helper: User Rules, which Cursor keeps in its
settings rather than in project files. Deployed user-level skills are kept out
of view by the per-pass micro-deployment rather than by this helper (see the
model policy above).

Every behavioural runner takes its sandbox root from `create_sandbox_root`.
A sandbox root's name carries only the harness prefix, because a worker reads
its working directory and an eval id there leaks the expected behaviour.
A new harness prefix must be added to `ALLOWED_ISOLATION_PREFIXES` in
`tests/lib/test_worker_isolation.py` in the same change that introduces it.
`isolation_args` stays with the runners that pass it today
(`language_humanizer`, `natural_language`). The unit tests live in
`tests/lib/test_worker_isolation.py`.

### A failed stage stops the eval: `tests/lib/check_stage_guard.py`

Every runner that stages through `bash -c` runs
`out="$(stage.sh <id> <target>)" || exit $?; eval "$out"; printf ...` and
raises `RuntimeError` when stage.sh fails or when the sandbox path it prints is
empty or not a directory. Before that guard, a failed stage left `eval` an
empty string, the script still reached `printf`, and the runner got an empty
path. `pathlib.Path("")` is the current directory, so the worker would have
started in the repository checkout. `agent_spinner`, `guardrail_audit`, and
every other runner that stages through `stage.sh` run it under `bash -c` with
the guard above, so a failed or empty stage raises `RuntimeError` in each of
them.

`python3 tests/lib/check_stage_guard.py <evals_dir>` imports that runner,
points its `STAGE` at a stand-in stager that fails and then at one that exits 0
and prints nothing, and passes only when both calls raise. Each harness's
deterministic surface runs it on its own runner, so a new runner that stages
through `bash -c` adds the same guard and the same check.

### Timed-out worker output: decode it through `tests/lib/worker_io.py`

A `claude -p` worker that overruns its deadline raises `TimeoutExpired`, and the
partial output that exception carries is **bytes** even though the runner passed
`text=True`, which governs only what a normal completion returns. The
runners append a `[TIMEOUT after Ns]` note to that output, so a raw
`(exc.stderr or "") + note` raises `TypeError: can't concat str to bytes`. That
error escapes both the per-eval function and `main()`, which used to abort the
whole run: no verdict for the timed-out eval, none for anything queued behind
it, and a traceback where the graded summary belongs. It bit hardest on the
runners most likely to time out, which are the ones driving the slowest loops.

Every runner now resolves both streams through `as_text()` from the shared
`tests/lib/worker_io.py`, which returns `""` for `None`, decodes `bytes` with
`errors="replace"` (the deadline can cut the stream mid multi-byte sequence),
and passes `str` through. A timed-out eval is then recorded like any other
failure (`claude_rc` of `-1`, a `stderr.txt` ending in the note, a failed
verdict), and the run continues to its graded summary. Unit tests live in
`tests/lib/test_worker_io.py` (run `python3 tests/lib/test_worker_io.py`).

Keep the decode in that one module rather than reintroducing a local copy.

### Running long jobs in the background: `Bash --run_in_background`, not `Monitor + tail -f`

**Right pattern** for a "wake me when this job is done" wait:

```text
Bash(
  command="<long-running-command> 2>&1",
  run_in_background=true,
  timeout=<expected_max_ms>,
)
```

`Bash --run_in_background` fires one completion notification when the
process exits. No polling, no lingering processes.

**Wrong pattern** for a completion wait:

```text
Monitor(command="tail -f <output-file> | grep ...")   # don't
```

`tail -f` never exits on its own. When the underlying job finishes,
the tail keeps the monitor armed against the static file until the
monitor's timeout. You then have to call `TaskStop` to clean it up.

`Monitor` is the right shape for *unbounded* per-occurrence streams
(log-tailing for ERROR lines indefinitely), not for completion waits.
For per-occurrence with a natural end, write a script that emits one
line per event and *exits* when done; don't lean on `tail -f`.

### Ground truth lives in files, not mid-stream events

When a harness spawns LLM subagents (Layer 2 in `wiki/`, the
behavioral evals in `git_commit/`), the host Claude Code instrumentation
may surface subprocess-level events into the parent session's
notification stream. These look like real test outcomes, e.g.

```text
[WU-2 pass-1] FAIL (524.0s)
```

But they are **not** in the orchestrator's stdout, are **not**
printed by any script in the harness, and are **not** the graded
verdict. They are subprocess-timing artifacts from the host's wrapper
around `claude -p`. A `FAIL (524s)` usually means the subprocess ran
close to its per-pass `--timeout`; the orchestrator may have retried
it, and the final graded state is what counts.

Always cross-check mid-stream impressions against the ground-truth
files the harness writes. If those agree on "clean run," the run was
clean, regardless of what flickered through the notification stream.

### The three ground-truth signals to check after any LLM-in-the-loop run

1. **Exit code** of the orchestrator process.
2. **The graded summary file** the harness writes (e.g.
   `grading_summary.json` for `wiki/`, `grade.sh` output for
   `git_commit/`, `results.json` for `trigger_evals/`).
3. **The regression compare** if the harness has one (e.g.
   `benchmark.json["regressions"]` for `wiki/`).

If all three agree, the run was successful. If they disagree, trust
them over any in-flight events.

### Assert plugin-meta lockstep, never a literal version

A harness that checks the plugin metadata must assert the invariant the
standing repo rules state, which is that `.codex-plugin/plugin.json` and
both marketplace registrations carry whatever version
`.claude-plugin/plugin.json` currently holds. Pinning the literal version
a change shipped at makes the harness fail on the next routine bump, and
that is exactly what `tests/guardrail_audit/` and `tests/format_rust/`
both did until they were rewired.

Source the shared helper and call it with the plugin name:

```bash
# shellcheck source=../../lib/plugin_version.sh
. "$HERE/../../lib/plugin_version.sh"
check_plugin_version_lockstep ai_dev
```

`tests/lib/plugin_version.sh` reports through the harness's own `check`
helper, so its four results land in the existing pass and fail tallies.
It needs `REPO_ROOT` and `check` already defined, so source it after the
harness sets those up. Match a marketplace entry by plugin name rather
than grepping the file for a version string, since a registration lists
many plugins and a bare grep matches any of them; the helper already
does this.

### Record-bounded repeated-link disposition helpers

`tests/task_fix/evals/grade.sh` and `tests/task_auto_check/evals/grade.sh`
source `tests/lib/repeated_link_disposition.sh` after they set `RESPONSE` to
the worker's `response.txt`. Every helper in that file reads `$RESPONSE` and
returns non-zero when the path is missing or empty. Unit coverage:

```bash
bash tests/lib/test_repeated_link_disposition.sh
```

## tests/wiki/: Pattern B, two-layer

The wiki skill ships bundled scripts (`discover_wiki.sh`,
`init_wiki.sh`, `lint.py`, `compute_sha256.py`) **and** load-bearing
prose policy. They regress independently.

### Commands

```bash
# Layer 1 only — deterministic script unit tests, ~1 sec, no LLM cost
./tests/wiki/run_all.sh

# Layer 1 + Layer 2 — full suite, ~10–15 min with 8 parallel workers on DeepSeek
./tests/wiki/run_all.sh --layer2

# Single Layer 2 scenario while debugging
python3 ./tests/wiki/layer2/run.py --scenario L2-2

# Re-grade an existing run without re-spawning subagents (after
# editing assertions or evals.json — responses are immutable once
# captured)
RUN=tests/wiki/layer2/workspace/run-<ts>
python3 tests/wiki/layer2/normalize.py     "$RUN"
python3 tests/wiki/layer2/grade.py         "$RUN"
python3 tests/wiki/layer2/aggregate.py     "$RUN"
python3 tests/wiki/layer2/render_report.py "$RUN"
```

### Reading the result

```text
tests/wiki/layer2/workspace/run-<ts>/
├── grading_summary.json   # flat list: scenario × pass → passed: true/false
├── benchmark.json         # per-assertion pass rate + "regressions": [...]
├── benchmark.md           # same data, human-readable
└── report.html            # interactive viewer (open in a browser)
```

One-shot verdict check after a run:

```bash
RUN=tests/wiki/layer2/workspace/run-<ts>
python3 -c "
import json, sys
s = json.load(open('$RUN/grading_summary.json'))
b = json.load(open('$RUN/benchmark.json'))
ok    = sum(1 for d in s if d['passed'])
total = len(s)
regs  = b.get('regressions', [])
print(f'graded: {ok}/{total} passed; regressions vs prior: {len(regs)}')
sys.exit(0 if ok == total and not regs else 1)
"
```

The aggregator compares automatically against the most recent prior
`benchmark.json` recorded on the same vendor, worker model, and worker effort.
`run.py` records those settings in the run's `run_settings.json`, and
`aggregate.py` copies them into `benchmark.json`. A prior benchmark on other
settings, or one recorded before the settings were, is skipped, so a run
after a vendor or effort switch compares against the last run on its own
settings. A `--previous` benchmark named directly on other settings is
refused the way a cross-setting trigger baseline is: the benchmark is written
without regressions, records `baseline_mismatch` naming both values, and the
aggregate exits non-zero. `run.py` exits non-zero when `grade.py` marks any
pass failed (including a run holding no pass) or when the aggregate reports a
regression: any assertion that was 100% in the prior run is now <100%, or any
all-clean scenario now has at least one fail.

### Audit signals if a run looks off

```bash
RUN=tests/wiki/layer2/workspace/run-<ts>

# Any subprocess that errored
find "$RUN" -name timing.json -exec grep -l '"claude_rc": [^0]' {} \;

# Any captured stderr (empty stderr files are normal/expected)
find "$RUN" -name stderr.txt -size +0

# Any graded failure
find "$RUN" -name grading.json -exec grep -l '"passed": false' {} \;
```

If all three return empty and `regressions: []`, the run was genuinely
clean.

### Per-pass timeout

`run.py --timeout` defaults to 600s. The import/wrapup scenarios
(`WI-*`, `WU-*`) regularly push past 400s and can flirt with the
default under load. If a run shows transient single-pass fails that
recover on retry, prefer `--timeout 900` over chasing the symptom.

### Layer 2 sandbox isolation: load-bearing assertions

Every Layer 2 scenario asserts:

- `no_files_outside_sandbox`
- `real_home_wiki_absent`

These are the fail-safes that justify running on the operator's real
filesystem rather than a container. They've never failed in any run,
but they're the reason the harness can be safely re-run without
isolation. Don't drop them when adding scenarios.

## tests/git_commit/: Pattern A, skill-creator-aligned

Two surfaces, each in its own subdir:

| Surface | Where | What it tests | Runner |
| --- | --- | --- | --- |
| `script_tests/` | `prepare_commit_context.sh`, `commit_with_message.sh`, and the straggler-scan isolation scenario for `evals/grade.sh` | Stdout / exit-code / git-state on real working trees, and that one eval job's `TMPDIR` scan never sees another job's `git_commit_context.*` file | `./tests/git_commit/run_all.sh` |
| `evals/` | Skill agent behavior | Primary workflow + commit-message format + fallback discipline + drift guard + pre-flight obligations | `python3 tests/git_commit/evals/run.py` (stage → vendor worker → grade) |

### script_tests: fast, deterministic

```bash
./tests/git_commit/run_all.sh
```

Stages a fresh per-scenario temp git repo under
`script_tests/scratch/<id>/`. ~15 sec. No LLM cost.

### Behavioral evals: stage, worker, grade

The installed skill-creator skill is **read-only** for this harness;
nothing under `tests/git_commit/` copies into or patches it. All
harness logic stays in this directory.

```bash
# Every eval (or name ids, e.g. `6 7`), with the default DeepSeek/OpenCode
# worker, 8 at a time on DeepSeek (--workers 1 serializes)
python3 tests/git_commit/evals/run.py
```

`run.py` stages each fixture, runs the vendor worker against the
micro-deployed skill, and grades the sandbox with `grade.sh`, as the
model policy above describes. The same three phases still run by hand
for debugging:

```bash
# 1. Stage one fixture; exports shell-safe name=value lines
eval "$(bash tests/git_commit/evals/stage.sh <eval_id>)"

# 2. Have an agent load $skill_path and apply it to $sandbox_repo
#    with the prompt in $prompt.

# 3. Grade the post-run sandbox programmatically
bash tests/git_commit/evals/grade.sh <eval_id> "$sandbox_repo"
```

`evals/README.md` has the full recipe and the per-eval expectations.
There is no `workspace/iteration-N/` tree to inspect.

### What success looks like

- `run_all.sh` exits 0 with all `script_tests` scenarios PASS.
- For each behavioral eval: `run.py` grades it PASS, which means
  `grade.sh <id> "$sandbox_repo"` exits 0 and prints PASS for every
  expectation.

### Scope discipline

Ship the tests a change needs in the same session as the change: a
skill change lands with the tight new scenario(s) that prove its own
behavior, and you run `./tests/git_commit/run_all.sh` to confirm no
regression before committing. Keep only *unbounded* harness growth for
its own session: backfilling coverage of pre-existing behavior, or
adding scenarios well past what the change needs. The boundary is
scope, not timing.

## tests/trigger_evals/: skill triggering (description-matching)

Tests a separate axis from the other harnesses: whether a skill's
*description* causes the agent to load the skill on a realistic user
message, on DeepSeek/OpenCode, Claude, and Cursor. Skill *behavior* is tested
by `wiki/` and `git_commit/`; skill *triggering* is tested here.

Each `<skill>.json` is an array of `{query, expected_skill}` entries.
The runner is the local wrapper `tests/trigger_evals/run.py`.

### Eval-set schema

```json
[
  {"query": "add a page to my wiki about transformers", "expected_skill": "wiki"},
  {"query": "ingest this URL: ...", "expected_skill": "wiki_import"},
  {"query": "audit my wiki for broken links", "expected_skill": "wiki_fix"},
  {"query": "wrap up this chat into my notes", "expected_skill": "wiki_wrapup"},
  {"query": "format the python file at src/loader.py", "expected_skill": null}
]
```

`expected_skill` names the *specific* skill that should fire. Use
`null` to mean "no skill from this family should fire" (a request
that's outside wiki/wiki_import/wiki_fix/wiki_wrapup territory
entirely). For backward compatibility the runner still accepts the
older `{"query": "...", "should_trigger": true|false}` form:
`should_trigger: true` maps to `expected_skill = <--skill>` and
`should_trigger: false` maps to `expected_skill = null`. The legacy
form can't express "trigger a sibling instead," so prefer the
explicit `expected_skill` form when authoring or migrating an eval
set.

### Run pattern

Trigger evals run on DeepSeek/OpenCode, Claude, and Cursor, and the default
vendor is DeepSeek, so run them without `--vendor` where a change needs the
measurement, such as a description edit. A run that needs a Claude-specific
feature, or that the operator asks for, names `--vendor claude`; a Cursor run
names `--vendor cursor`.

```bash
python3 tests/trigger_evals/run.py \
  --eval-set tests/trigger_evals/wiki.json \
  --skill wiki \
  --runs-per-query 3 \
  --timeout 45
```

`run.py` selects mode from the run vendor's deployed tree:

- **Deployed mode** (default when the skill's native root holds
  `SKILL.md`): the native root is `~/.config/opencode/skills/<name>/` on
  DeepSeek, `~/.claude/skills/<name>/` on Claude, and
  `~/.cursor/skills/<name>/` on Cursor. Each worker starts in its own fresh
  directory outside the checkout and any git repository, which keeps the
  repository's instruction files out; a DeepSeek worker also runs under a
  fresh scratch home holding its isolated provider config and a copy of the
  deployed skill, with host `OPENCODE*` variables stripped. DeepSeek records
  the first tool as a `skill` call whose input `id` names `<X>` or a `read`
  whose path ends in `/<X>/SKILL.md`; Claude records `Skill(skill="<X>", …)`
  or `Read(/<X>/SKILL.md)`; and Cursor records a `tool_call` whose
  `readToolCall.args.path` ends in `/<X>/SKILL.md`, under its native root or
  a compatibility root. Every vendor records *which* skill `<X>` fired, not
  just "did SOMETHING fire." Each CLI runs in its default permission mode. The run warns once per copy under any of the vendor's
  skill roots whose deployed `description:` differs from the source under
  `plugins/…/<name>/SKILL.md` (run `make deploy` to resync). It also
  snapshots `git status --porcelain` before the first worker and after the
  last, and fails the run naming any path a worker wrote into the checkout.
- **Unavailable skill** (skill absent from the run vendor's native root, and
  `--force-uuid` not set): exits non-zero with a named unavailability error
  and writes no score. A copy under a compatibility root does not satisfy
  the native root. Deploy the skill (`make deploy`) before measuring, or
  pass `--force-uuid` deliberately.
- **Force UUID** (`--force-uuid`): the only entry to the UUID-proxy path,
  and Claude-only. Delegates to skill-creator's `run_eval.py`, which drives
  `claude -p` and writes a temp slash command under
  `~/.claude/commands/<name>-skill-<uuid>.md` carrying the description
  being tested and watches for the UUID in `Skill` / `Read` inputs.
  A Cursor or DeepSeek run with `--force-uuid` exits non-zero before any
  worker, naming Claude.
  Family/precise grading is NOT supported in this mode; the proxy reports
  only the upstream single-skill pass/fail. Rarely useful when the real
  skill is also deployed: names like `wiki` beat `wiki-skill-<uuid>`, so the
  proxy never gets called and scores 0/N falsely.

**Reading a zero-recall outcome.** In deployed mode on either vendor, a
description-level zero for the skill under test shows those `expected_skill`
rows as `[..]` in `run.log`, or `[.F]` when a sibling took the load, while
null-expected rows still pass. On a single-target set that looks like
`Precise: 8/16` on `agent_spinner.json` (every target row failed; every
null row passed). Treat that as evidence about the `description:`, not
as an availability failure. The unavailable-skill guard covers only
`--skill`: when that named skill is missing from the run vendor's native
root, the run exits with the named unavailability and writes no score.
Undeployed siblings in a multi-skill set still reach deployed mode, so every
positive row at `[..]` with only the null rows passing should first
send the reader to check what the worker could load (siblings present
and deployed) before blaming one description. A run that prints
`Precise: 0/N` with `__worker_failed__` in every triggered column is a
dead worker; diagnose a Claude run through
``### Worker auth: nested `claude -p` reads the stored OAuth login``
above, and a Cursor run through `### Auth` in `tests/AGENTS.md`, not as a
skill regression.

### Family / precise grading (deployed mode)

`run.py` reports two pass rates per run:

- **Precise**: the FIRST tool the model invoked loaded the *exact*
  `expected_skill`. For `expected_skill: null`, precise = "no skill
  was loaded as the first tool."
- **Family**: the first tool loaded *any* skill in the family list.
  For `expected_skill: null`, family = "no family member was loaded."

The family list defaults to skills sharing the same name root as
`--skill` (e.g. `wiki` → `[wiki, wiki_fix, wiki_import, wiki_wrapup]`;
`format_python` → `[format_markdown, format_python, format_rust]`).
Override explicitly with `--family wiki,wiki_import` if the
auto-derivation isn't what you want.

A query that says "audit my wiki for broken links" with
`expected_skill: wiki_fix` and an actual triggered run of
`[wiki_fix, wiki, wiki]` will score precise = 1/3 (FAIL at the 50%
threshold) but family = 3/3 (PASS, the model always recognized
wiki-territory). That's the diagnosis the family metric is designed
to surface: "description bleed between siblings" looks very different
from "the skill doesn't trigger at all."

Per-query pass uses a 50% threshold over `runs-per-query` runs.

**Why we don't call skill-creator's `run_eval.py` / `run_loop.py`
directly anymore**: the upstream runner's UUID-proxy mechanism is
incompatible with the user's environment once any skill from this
repo is `make deploy`-installed. The real skill outranks the proxy
and the upstream runner records 0 triggers across the board,
producing a misleading "10/20 passed" (only the should-NOT-trigger
queries trivially pass). The local runner sidesteps that by talking
directly to the deployed skill.

### Reading the trigger-eval result

```text
tests/trigger_evals/results/<skill>/<timestamp>/
├── results.json   # {skill_name, mode, family, vendor, worker_model, worker_effort, results: [...], summary: {...}}
└── run.log        # config + progress + per-query [P|.][F|.] grid
```

Per-query row schema (deployed mode):

```json
{
  "query": "audit my wiki for broken links and missing index entries",
  "expected_skill": "wiki_fix",
  "triggered_skill_per_run": ["wiki_fix", "wiki", "wiki"],
  "precise_triggers": 1,
  "family_triggers": 3,
  "runs": 3,
  "precise_trigger_rate": 0.333,
  "family_trigger_rate": 1.0,
  "precise_pass": false,
  "family_pass": true
}
```

`summary` carries `total`, `precise_passed`, `family_passed`,
`precise_failed`, `family_failed`.

The run.log per-query line uses a two-letter marker `[Xy]` where
`X = P` (precise pass) or `.`, and `y = F` (family pass) or `.`:

```text
[PF] expected=wiki_fix    triggered=wiki_fix/wiki_fix/wiki_fix : fix my wiki — it's been a while ...
[.F] expected=wiki_fix    triggered=wiki_fix/wiki/wiki         : audit my wiki for broken links ...
[..] expected=wiki_import triggered=-/wiki_import/-            : the wiki at ~/work/sales-ops doesn't have a page yet ...
```

`run.py` exits 0 when *precise* passes for every query, 1 otherwise.
The graded summary is the verdict; exit code is just a CI signal.
Family-only passes still count as failures by exit code; they're
diagnostic, not "good enough." Treat them as "fix the description
bleed," not as "done."

### When to run trigger evals

After material edits to a skill's `description:` frontmatter, after
adding or renaming a sibling skill in the same family, or when
adding a new skill. Don't run them on every skill-content change;
they're slow and the description usually isn't what you just edited.

### Always diff against the prior run: `--baseline`

The absolute pass rate hides drift. The precise rate is noisy (each
query passes on a 50%-over-3-runs threshold), so two runs can report
the same headline number while individual queries move underneath it.
A routing regression once sat unnoticed for 19 days behind a flat
aggregate for exactly this reason: a `description:` change to one
sibling pulled two queries to it (2/2 precise before, 0 across five
runs after), and nothing compared runs per query.

So pass the prior run as `--baseline` on every trigger run:

```bash
python3 tests/trigger_evals/run.py \
  --eval-set tests/trigger_evals/task.json \
  --skill task --skill-path plugins/ai_dev/skills/task \
  --runs-per-query 3 --timeout 45 \
  --baseline tests/trigger_evals/results/task/<prior-timestamp>
```

Pass a baseline recorded on the same vendor, worker model, worker effort, and
provider identity. A baseline recorded on a different vendor, worker model,
worker effort, or provider identity writes the new run's results without the
comparison and exits non-zero naming both compared values. `results.json`
carries `vendor`, `worker_model`, `worker_effort`, and `provider_identity` at
the top level. A deployed run records its resolved effort, and a
`--force-uuid` run records the empty effort, because skill-creator's runner
behind it applies none. A baseline with no `worker_effort` reads as the empty
effort, and one with no `worker_model` reads as `unknown`, which matches no
run.

`--baseline` accepts the prior run's directory or its `results.json`.
The run then diffs per query on the shared cohort and reports each
`REGRESSION` (a query that passed in the baseline and now fails) and
each `improvement` (the reverse), with the before/after trigger
counts. A regression makes the exit code non-zero, turning the
runner into a real drift signal instead of the always-non-zero
"did every query pass" check it was before. The comparison is also
written into `results.json` under `baseline_comparison`.

A lone per-query flip can still be sampling noise at the 50% threshold
(the report says so), so confirm a single regression with a re-run
before acting on it. A query that fails persistently and is understood
(name-token dominance, an inline-acting model the runner can't observe,
accepted sibling bleed) carries its disposition as a `note` field beside
its entry in the eval set, so a baseline that already shows it failing
never flags it as new. The detector's own unit tests live in
`tests/trigger_evals/script_tests/run.sh` (hermetic, no LLM cost).

### Acting on family-only passes

If a query passes family but fails precise, the wiki family is
correctly seen but a *sibling* is stealing the trigger. The fix is
usually in the *sibling's* description, not the expected one:
sharpen the sibling away from the territory it's encroaching on.
E.g. "audit my wiki for broken links" with `expected: wiki_fix` but
triggered `[wiki_fix, wiki, wiki]`: sharpen the `wiki` description
to NOT claim "audit / lint / fix / health-check" verbs that belong
to `wiki_fix`.

### Gotcha: stale `~/.claude/commands/<name>-skill-<uuid>.md`

If a UUID-fallback run gets interrupted, the temp slash command may
linger and show up in your skill catalog of subsequent sessions. Clean
up with `rm ~/.claude/commands/*-skill-*.md` if you spot leftovers.
Deployed-mode runs leave no temp files.

## Adding a harness for a new skill

1. Create `tests/<skill_name>/` with Pattern A's layout:

   ```text
   tests/<skill_name>/
   ├── README.md
   ├── RUNBOOK.md
   ├── run_all.sh                    # bundled-script unit tests entrypoint
   ├── results/
   ├── script_tests/
   │   ├── run.sh
   │   └── scratch/<id>/             # transient per-scenario sandboxes
   ├── evals/
   │   ├── README.md
   │   ├── evals.json                # canonical skill-creator schema
   │   ├── stage.sh                  # optional: stage one fixture
   │   ├── grade.sh                  # optional: programmatic grading
   │   └── fixtures/<name>/setup.sh  # per-eval sandbox stagers
   └── workspace/                    # iteration outputs if relevant
   ```

2. Implement `script_tests/run.sh` first if the skill ships bundled
   scripts. Stage a fresh sandbox per scenario; never operate on the
   host repo's working tree. The runner must fail loud: exit
   non-zero on any failed assertion.

3. Author `evals/evals.json` and per-eval fixture `setup.sh` scripts
   for any skill-prose behavior that scripts can't verify (message
   format discipline, fallback behavior, user-prompting). Schema:
   `{id, prompt, expected_output, files, expectations[]}` per
   `skill-creator/references/schemas.md`.

4. Add per-skill `<skill>.json` to `tests/trigger_evals/` only when
   the skill's *triggering* behavior is non-trivial, usually a new
   skill that overlaps semantically with an existing one.

5. When designing eval assertions, lean on filesystem-state and
   structured-report-field checks first. Reach for free-form
   response-text checks only when no other signal captures the
   behavior; agent prose is the most variable surface and the
   surface most likely to make a real change look like a regression.

6. If the harness runs the skill against a real filesystem (no
   container), add explicit sandbox-isolation fail-safes, e.g.
   "no files modified outside the sandbox," "no writes to
   `$HOME/<destination>`." See `wiki/` Layer 2 for the load-bearing
   pattern.

## What "all green" actually guarantees

- **Bundled scripts** (Layer 1 in `wiki/`, `script_tests/` in
  `git_commit/`): the mechanical surface of the skill behaves as
  specified for every input shape we test.
- **Behavioral evals** (Layer 2 in `wiki/`, `evals/` in
  `git_commit/`): the agent followed the skill's load-bearing
  workflow across N independent samples: invoked the right scripts,
  composed conformant output, honored refusal/fallback rules, didn't
  leak outside the sandbox.
- **Trigger evals** (`trigger_evals/`): the skill's description is
  selective enough on `should_trigger: false` cases and inclusive
  enough on `should_trigger: true` cases.

It does NOT guarantee the skill's prose advice leads to good
end-user output on real-world content. That's a quality question
best evaluated by humans on real artifacts.
