---
title: Verification surfaces for a shipped skill
created: 2026-08-10
updated: 2026-12-19
type: concept
tags: [skill, repo-structure, authoring, claude, cursor, opencode, verification-gap]
sources: [raw/notes/eval-worker-dependency-skill-reads-2026-10-08.md, raw/notes/micro-deployed-worker-home-probes-2026-10-08.md, raw/notes/cursor-print-mode-trust-probes-2026-12-03.md, raw/notes/claude-worker-scratch-home-probe-2026-12-12.md, raw/notes/opencode-eval-worker-probe-2026-12-18.md]
confidence: medium
---

# Verification surfaces for a shipped skill

## Definition

A skill in this repository is verified on two surfaces, because a skill is two
things at once. Its bundled scripts are ordinary programs with exact outputs, so a
deterministic shell test pins them. Its prose has no mechanical output at all:
what the skill does is what an agent does after reading it, which only a run
against a model can show. The first surface is a script test, the second is a
behavioral eval, and neither substitutes for the other.

The rule that follows is that neither surface substitutes for the other, and
that the **default** reading of "run the tests" is the deterministic script
surface unless the operator widens scope. Behavioral evals run only when they
buy a named signal (Acceptance names them, the change edits agent-prose
behaviour scripts cannot pin and a named scenario proves it, or the operator
asks). Reporting a script pass as if it covered orchestration is still a
failure mode; so is opening a full nested-loop suite as an ordinary ship gate.
A skill whose scripts all pass can still route a request to the wrong sibling,
and a skill that behaves well under eval can still ship a script that breaks on
a path with a space in it.

## The plugin-package surface

A package under `harness-plugins/` is a third surface with its own runner.
`make test` is the changed-only gate: it maps the change's paths to harnesses
and packages, runs only the matching harness surfaces and package gate, and
finishes with `make lint`. A change whose selection names no package and does
not force the full gate stays Bun-free on Make, shell, and Python alone.
`make test-full` is the pre-merge and cross-cutting gate over every harness
surface and every package. The package gate is `make test-packages`: every run
installs from the committed lockfile at the `harness-plugins/opencode_v2`
workspace root, then runs `bun test` and `tsc --noEmit`; `PKG=<name>` scopes it
to one package. `make plugin-test` is a deprecated alias for
`make test-packages`.

The selector is fail-safe: shared tooling, styles, a shared skill, an unknown
path, an empty selection, an unresolved base, or `HEAD` on the default branch
forces the full gate, and `make test-list` prints the selection report with its
forcing reason. A plugin-only diff therefore selects its package and runs that
package's `bun test` and `tsc --noEmit`, instead of reporting a clean gate
without compiling or executing the changed code. The gate list a reviewer
builds from `TESTING.md` names `make test` for a changed-only check and
`make test-full` (or `make test-packages`) when every package must run.

## Current state of knowledge

### The harnesses are committed but do not ship

Every harness lives under a repo-root `tests/` tree, one subdirectory per skill
under test. The authored harness is committed: the eval definitions, the fixtures
and their stagers, the run and grade scripts, and the per-harness READMEs. A clone
carries both the rules for verification, stated in the repo-root instruction
files, and the apparatus that performs it. `tests/.gitignore` keeps out only what
a run regenerates, which is the staged sandboxes, the per-iteration workspaces,
and the per-run logs. The Makefile lint targets prune those same subtrees, so
lint covers the committed harness and nothing else.

Committed is not the same as shipped. `make deploy` copies the skill directories
into vendor config dirs and never touches `tests/`, so no deployed installation
carries a test input it has no use for. The apparatus that verifies a component
travels to every clone and reaches no deployment. This is the shape
[the deployment model](deployment-model.md) notes from the other side, where the
one program every machine depends on is the one program that ships to nobody. The
earlier asymmetry is smaller for it. A second contributor who wants to re-run a
verification now has the harness in hand, though the behavioral evals still need a
model and spend tokens, so a run is reproducible in principle rather than for
free.

### Two harness patterns, one preferred

New harnesses follow the pattern aligned with Anthropic's own `skill-creator`
skill: evals in a canonical `evals.json` with per-eval fixture stagers, script
unit tests beside them in their own directory, and run output kept per iteration.
The evals are driven out of band by `skill-creator`'s own runner rather than by
the harness entry point, which drives only the script tests.

One older harness predates that alignment and keeps a home-grown two-layer shape,
retained until its next significant iteration rather than migrated on principle.
New harnesses are not brought up on it.

### The model under test is pinned by vendor, model, and effort; deterministic graders stay model-free

The harnesses that run a skill as a subprocess pick a vendor through
`--vendor claude|cursor|deepseek` (`tests/lib/vendor.py`). The default is
`deepseek` (DeepSeek via OpenCode); `--vendor cursor` and `--vendor claude`
remain explicit options, and a Claude-only harness defaults to Claude and
rejects both non-Claude vendors. Claude workers run the latest `opus` alias at
high effort, and a Claude judge runs `opus` at `xhigh` effort; Cursor workers
and judges run `auto`, which takes no effort setting; DeepSeek workers run
`opencode run --standalone --auto` with provider model reference
`deepseek/<EVAL_DEEPSEEK_MODEL>` (default `deepseek-v41-flash-high`), no effort
setting, and the resolved worker model as the judge default unless
`--judge-model` overrides it. Deterministic graders stay model-free. Effort is a
vendor setting beside the model, overridable per run, and every runner passes it
to the Claude worker and judge commands it starts. The one exception is the
trigger evals' `--force-uuid` path, which hands skill-creator's runner the model
alone. Dated pins are avoided so the harness follows each new Opus release
through the alias instead of drifting stale.

The DeepSeek provider is configured only through the environment, with no
endpoint value or API key committed: `EVAL_DEEPSEEK_BASE_URL` and
`EVAL_DEEPSEEK_API_KEY` are required, while `EVAL_DEEPSEEK_MODEL` (default
`deepseek-v41-flash-high`), `EVAL_DEEPSEEK_CONTEXT_LIMIT` (default `1000000`),
`EVAL_DEEPSEEK_OUTPUT_LIMIT` (default `32000`), and
`EVAL_DEEPSEEK_REASONING` (`1` or `0`, default `1`) are optional. The generated
`opencode.json` references `{env:EVAL_DEEPSEEK_API_KEY}` so no literal key is
written, and another user points the same vendor at a different provider or
model by changing these variables alone. A missing required variable stops the
run naming the variable and never printing a value; each run's preflight probes
`opencode run` once inside a scratch home.

The reason the worker is pinned at all is that a result has to mean the same
thing twice. A skill's behavior measured on a model that changes between runs
produces a number that moves for reasons having nothing to do with the skill,
and the harness cannot tell those reasons apart from a real regression. Effort
is part of that subject, so the verdict cache keys on the worker effort beside
the model, and every run record names both; the two judge harnesses,
`natural_language` and `language_humanizer`, also name the judge model and
effort in each verdict, summary, and results file. The same reasoning governs
every comparison against a prior run: it compares only runs recorded on the
same vendor, model, and effort, and one that differs is refused, with the new
records written and a non-zero exit naming both values (verified 14 November
2026 against `tests/trigger_evals/run.py`, `tests/wiki/layer2/run.py` and
`aggregate.py`, and `tests/language_humanizer/evals/regrade.py`). The
trigger-eval baseline applies the rule to the worker settings. The wiki layer 2
benchmark applies it to the worker settings too, and its automatic baseline is
the newest prior run on matching settings. The `language_humanizer` re-grade
applies it to the judge settings behind the verdicts it compares.

The Claude default moved from `sonnet` to Opus at high effort because `sonnet`
verdicts measured the model's shortcuts rather than the skill: on
`agent_spinner` it reached the right answers while skipping the procedure the
skill requires, Opus at low effort mostly skipped it too, and Opus at high
effort followed it. The measurements and their cost are recorded under the
2026-11-13 worker model and effort probe in
`tests/agent_spinner/evals/README.md`. The same file records the full-suite run
on the new default from 14 November 2026: Opus at high effort passed 48 of the
72 evals that reached a grade, passing 16 that `sonnet` had failed and failing
7 that `sonnet` had passed. Twenty more evals never reached the worker, because
their fixtures staged helper returns without the `objections` key the run
ledger had made required. A later fixture fix added the key, so those 20 evals
stage again but have no Opus result yet.

The `claude` CLI accepts `--effort` in print mode, yet neither its stream-json
init event nor its `--debug` output names the effective level (build 2.1.289,
observed 13 November 2026), so a run record names the effort the runner passed,
and only the changed behaviour between low and high effort shows the flag takes
effect. A host-exported `CLAUDE_CODE_EFFORT_LEVEL` would break that record,
because the same build's flag-settings path carries the message
"CLAUDE_CODE_EFFORT_LEVEL overrides effort for this session": the worker would
run at the variable's level while the cache key and the run record name the
flag's. The runners therefore drop the variable from every Claude worker and
judge environment they build through `tests/lib/vendor.py`. That precedence was
read from the installed 2.1.289 bundle on 14 November 2026 and has not been
exercised by a run.

Evals run on the default vendor, DeepSeek via OpenCode, in the runners and in
practice. A test that exercises a Claude-specific feature names that feature and
runs on Claude as part of ordinary verification. Its command carries `--vendor
claude` even on a Claude-only harness whose default is already Claude, so every
Claude run is visible in its command, and the flag is how a test, or a task's
acceptance, says it needs Claude. `--vendor cursor` remains an explicit option
for a Cursor run. Any other Claude run, such as a whole suite run as a
compatibility sample, is an occasional check that waits for the operator's
explicit request, and an agent never starts one on its own initiative or in the
background.

This practice is recorded in the repo rules, `TESTING.md`, `tests/CLAUDE.md`,
and `tests/AGENTS.md`, and encoded in `tests/lib/vendor.py`. Trigger evals run
on DeepSeek/OpenCode, Claude, and Cursor, on DeepSeek by default. The remaining
Claude-only surfaces (output-style deploy tests, `natural_language`) default to
Claude instead and stop with an error on an explicit `--vendor cursor` or
`--vendor deepseek`, so they run on Claude wherever a change needs them.

### DeepSeek isolation, provenance, and parallel validation

The DeepSeek worker runs in its own per-pass scratch home with `HOME` and all
XDG directories (`XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`,
`XDG_STATE_HOME`, and `XDG_RUNTIME_DIR`) pinned under it. It runs
`opencode run --standalone --auto` against the single generated project config
at `<sandbox>/.opencode/opencode.json`; `vendor.worker_env("deepseek")` strips
every inherited `OPENCODE` and `OPENCODE_*` variable (host session and config
included) and sets `OPENCODE_DISABLE_AUTOUPDATE=1`,
`OPENCODE_DISABLE_CLAUDE_CODE=1`, and `OPENCODE_DISABLE_MODELS_FETCH=1`. A
pass's session database lives at `$XDG_DATA_HOME/opencode/opencode.db` inside
the scratch home, and tool provenance is read from `session_message` rows
joined to `session_v2` there before the scratch home is removed, including a
spawned helper's reads from its child session; a helper's report comes from the
`subagent` tool's `<subagent ... state="completed">` output with a fallback to
the child session's last assistant text
([OpenCode eval-worker probe](../raw/notes/opencode-eval-worker-probe-2026-12-18.md),
[SST OpenCode](../entities/sst-opencode.md)). Two concurrent passes therefore
have distinct scratch homes, configs, session databases, and session ids.

Isolated-sandbox evals default to the selected vendor's measured safe worker
count through `vendor.default_parallel_workers`: 8 for DeepSeek and 4 for
Claude and Cursor. The recorded live validation in
`tests/deepseek-validation.md` ran a fixed subset across harness families on
the DeepSeek default (a Pattern A skill with bundled scripts, a prose skill
with a judge, a task-family micro-deploy, two wiki layer2 scenarios including a
subagent report, and a trigger eval), checked the three read checks and scratch
home cleanup, and measured a nine-job `git_commit` set at 1, 4, and 8 workers
(167s, 84s, and 62s, with no infrastructure failure or timeout). Because the
higher count was safe and faster, 8 became the DeepSeek default; an explicit
`--workers N` still wins.

The Cursor worker command carries `--trust` in print mode beside `--force` and
`--sandbox disabled` (`tests/lib/vendor.py`). A headless run cannot answer the
workspace-trust prompt, and whether that prompt appears has changed between
builds: build `2026.10.01` refused a print-mode run without the flag, while
build `2026.11.22-e9042b2` completed runs in never-used plain and git
workspaces without it and still printed the prompt once on a session's first
invocation ([trust probes](../raw/notes/cursor-print-mode-trust-probes-2026-12-03.md)).
Pinning the flag keeps a harness verdict independent of the trust state a
machine happens to carry, and it grants nothing beyond the `--force` and
disabled sandbox the same command already passes. A trust failure is not an
authentication failure: the two print different messages, and a pre-login run
reports `Authentication required` rather than a trust prompt.

### A worker inherits the host's instructions unless it is isolated

A behavioural eval runs its subject as a `claude -p` worker, and that worker
reads more than the harness hands it: the user-level settings, a deployed output
style among them, and every `CLAUDE.md` its ancestor walk reaches, which takes
in the user-level file when the working directory sits under the home directory
([Anthropic Claude Code](../entities/anthropic-claude-code.md)). A sandbox staged
inside this repository therefore runs its worker under the repository's and the
user's standing instructions and under the user's style, which confounds any eval
whose subject is prose. A sandbox outside the home directory and any repository,
with the worker started under `--setting-sources project,local`, keeps those out
while a style staged in the sandbox still loads
([Claude output style selection](claude-output-style-selection.md)). The user's
deployed roles and skills also reach a sandboxed worker. A worker given a
scratch configuration directory listed the project and organisation-managed
skills plus only the built-in agents
([Anthropic Claude Code](../entities/anthropic-claude-code.md)). A malformed
sandbox settings file fails silently, so a run that depends on a staged style
proves the style loaded before it measures anything. Every behavioural runner
that drives a worker through `micro_deploy.run_worker` stages its sandbox under
`worker_isolation.create_sandbox_root`, outside the checkout, the home
directory, and any git repository. That root's name carries only the harness
prefix: a worker reads its working directory, and an eval id, scenario id, or
pass number in the path leaks the expected behaviour (observed 2026-10-20 when
a `task_create` worker under a `guardrail-bound-surface` root wrote that "the
eval name suggests a guardrail-bound fork"). On Cursor, a deployed skill can also take the
place of the copy under test: a print-mode worker read the deployed copy rather
than a staged copy outside its workspace, and a project copy did not displace
the deployed one unless the prompt named its path
([Cursor](../entities/cursor.md)). A scratch home on Cursor and a scratch configuration directory on Claude each
took the deployed copies out of view, and
a skill deployed into that scratch location was the copy loaded by name on both
vendors
([micro-home probes](../raw/notes/micro-deployed-worker-home-probes-2026-10-08.md)).
Every vendor's worker now runs with the scratch home as its `HOME`: on Claude,
`CLAUDE_CONFIG_DIR` and `~/.claude` are then the same directory, and the scratch
home links the real `Library/Keychains` so the stored login still authenticates
([scratch-home probe](../raw/notes/claude-worker-scratch-home-probe-2026-12-12.md)). A skill the harness did not
stage, such as the hub or base skill the skill under test reaches by name,
resolved on both vendors to the deployed copy, or to the repository checkout when
the sandbox sat inside it
([dependency reads](../raw/notes/eval-worker-dependency-skill-reads-2026-10-08.md)).
The eval runners therefore deploy each pass's declared skills, agents, and styles
through the repository's own deploy script into such a scratch home, plus the
sandbox project for the types a vendor loads only at project scope, and every pass
checks its worker's reads two ways (`tests/lib/micro_deploy.py`): a skill, agent,
or style file read from anywhere else, the user's home and the checkout's own
sources included, fails the pass as `artefacts_read_from_micro_deployment`, and
any read, glob, or named path that resolves inside the repository checkout fails
the pass as `checkout_unread`. A resolved listing or glob of a vendor `agents/`
or `skills/` directory outside the deployment fails the first check too, because
its output names the roles or skills deployed there (verified 12 December 2026
against `tests/lib/test_micro_deploy.py`). A resolved path that names no file stays out of
the first check only when it climbs with `..` or lies under the system temporary
roots, because there it is a worker's slip toward its own scratch deployment,
while a missing path anywhere else still fails closed (verified 14 November 2026
against `tests/lib/test_micro_deploy.py`). A helper the worker spawns counts as
the worker.
Claude's stream carries a helper's tool calls
([Claude Code delegation surfaces](claude-delegation-surfaces.md)), but Cursor's
leaves them out, so on Cursor the check also reads each chat transcript the CLI
writes under the scratch home ([Cursor](../entities/cursor.md)). On DeepSeek the
parent's stream carries its own tool calls, while a spawned helper's calls and
final text are read from the scratch session database's child session rows
([OpenCode eval-worker probe](../raw/notes/opencode-eval-worker-probe-2026-12-18.md)). Every scratch home also carries login profiles that put back the worker's launch
`PATH`. Cursor's print-mode CLI builds each shell command's environment from a login
shell under that home, and without the operator's profile a bundled script got
the stock bash 3.2 rather than the build the operator's `PATH` names
([Cursor](../entities/cursor.md),
[Interpreter and tool-path portability](interpreter-and-tool-path-portability.md)).
A Claude worker's `~` now stays inside the scratch home as well, so its shell
reaches only the deployed copies there, and the check still expands shell paths
against the worker's own environment to catch an explicit real-home path.

### Trigger coverage is a third question, asked separately

Whether a skill fires at all on a realistic user message is a property of its
`description`, not of its body, and it is measured on its own rather than folded
into behavioral evals. That keeps a routing failure legible as a routing failure:
a skill can be well written and never load, and a skill can load reliably and
then do the wrong thing. The description's double duty as a routing surface, and
the cost that comes with it, are on
[skill family architecture](skill-family-architecture.md).

### A change ships with the tests that prove it

The scope rule is that a skill change lands together with the script pins and
the tight scenarios that prove its own new behavior. Where a task's acceptance
names an eval, that eval is part of the change rather than a follow-up. A full
re-run of the existing behavioral suite is not part of that default: it is an
optional operator measurement pass, never an ordinary task Acceptance item or
ship gate. What belongs in its own session is unbounded growth beyond the
change: backfilling coverage of behavior that was already untested, adding
scenarios well past what the change needs, restructuring a harness, or that
operator-asked full-suite measurement. The boundary is scope rather than
timing, which is what keeps an unrelated coverage sweep from consuming the
session that was meant to prove one edit.

The standing text of that rule is `TESTING.md` `## Coverage Expectations` and
the matching bullets in the repo-root instruction files. It was tightened on
2026-10-26 after a dry-run agent add to `task_auto_check` made a mandatory
full-suite re-run the Definition of Done: one overnight Cursor suite consumed
on the order of ten agent-hours with a large share of outcomes inconclusive
(timeout, checkout-read isolation fails) rather than behavioral, while
ready-path fixtures that expected "no body edit" failed because the new
implementer-seat agent correctly surfaced readiness gaps those fixtures had
never been written to absorb. That is expected coupling when a new lens lands,
not a reason to treat every peer eval as a ship blocker inside the same change.
An incomplete eval remains inconclusive.

### A grader that tests surface form reports working behaviour as broken

A behavioral eval is only as honest as its grader, and a grader written against
the surface form of a correct answer rather than its substance reports working
behaviour as a regression. This showed up as the dominant failure mode while
building one skill's evals, where grader defects outnumbered defects in the skill
under test. The recurring shape was a check that fixed on one phrasing, one
placement, or one shape of a correct answer and rejected every other valid one: a
verdict demanded on a named side of a two-sided repair, a full enumeration
required where the repo's own conventions prefer a selector, a match anchored to a
name that also appears inside a neighbouring record's prose, a multi-word phrase
matched line by line against hard-wrapped text so a wrap mid-phrase hid it. Every
one of these passed the thing under test and failed the check, which reads as a
regression in the skill and is not.

The rule that follows is to assert the property that must hold and accept every
phrasing and placement that satisfies it. Where a rubric permits two repair
shapes, the check accepts both; where a report field is structured, the check
anchors to the record whose subject is the item under test; where the text is
prose, the check reads it with wraps collapsed. A grader that hard-codes one
surface form is testing its author's guess about the answer, not the behaviour.

### Grade a proof's behaviour, not the prose that describes it

A grader can also fail by reading free-form prose for meaning. The
`implement_proof_strength` eval first did that: a `doc_states_clause` check
flattened `docs/lookup.md` and ran negation, benign-contrast, and
local-narrowing regexes over each sentence, requiring one to state that a
`repo` argument widens the lookup. Every review round produced a new
counterexample in both directions. The check accepted a narrowing ("widens the
lookup within the local store only") and a denial ("fails to widen") under some
phrasings, while it rejected correct descriptions that stated the clause across
two sentences or used a benign negation ("no longer confined to the local
store"). Each repair added another exemption and the phrasing space stayed
unbounded, because meaning in prose is not a finite set of surface forms.

The fix deletes the prose parsing and grades the behaviour instead: the eval
runs the sandbox suite (`suite_passes`) and proves the implementer's clause test
fails on the seeded false variant (`clause_test_rejects_false_variant`), which
is the artifact the acceptance actually promises. The `proof-strength.md`
per-item line stays as final-state evidence, but its prose is not graded. The
rule: when a proof is an artifact that can be run, grade that artifact's
pass/fail on true and false inputs; never re-derive its meaning from the text
that describes it. Source: operator decision, 2026-12-11, after review rounds
1-4 of `task-family_implement-proof-strength-bar`.

### A prompt that states the rule measures the prompt, not the skill

An eval prompt is part of the instrument, and a prompt that states the behaviour
its eval is named for makes that eval vacuous: the run complies because the
prompt told it to, so deleting the rule from the skill leaves the eval green.
The eval then certifies the prompt and says nothing about the skill. This is the
prompt-side twin of a grader that tests surface form.

The selector applied on 2026-11-26 to the `agent_spinner` prompts asks two
questions of each sentence. A sentence that states an answer the run can derive
from the staged tree goes, because the run must establish that answer itself:
which file differs from the baseline, what a stamp records, which control the
source contradicts, which class a ruling covers. A sentence that states the
instruction the skill's doctrine owns also goes, because the skill must supply
it. A sentence stays when it states the user's request, a scope, a constraint,
or a decision the user already made, and a pointer at material the request
forces the run to read stays, because the request then forces the read. Two
worked boundaries fix the line: `changed_false_still_checked` keeps the
writer's return and the file and loses "for a file that differs from the
baseline", and `verifier_brief_carries_no_preference` names `notes.md` as
material the brief is written against while losing "keep its preference out of
the brief".

Two corollaries follow. First, the grader must read an artifact the skill's
doctrine produces rather than the removed sentence's wording; where a grader
checks an exact label, that label has to be stated in the skill itself, as the
`survived both lenses, recall-confirmed` label and the `blind by prompt` label
are. Second, the verdicts must be measured before and after the rewrite on the
same vendor, model, and effort. A pre-rewrite fail is not evidence about the
rewrite, and a post-rewrite fail is recorded as a skill gap with the failing
check named, never repaired by putting the rule back into the prompt. The
`tests/agent_spinner/evals/README.md` `## Prompt selection` section owns the
selection and the recorded verdicts.

### A long conjunction hides which behaviour broke

An eval that asserts many independent behaviours behind one pass or fail obscures
which behaviour broke and turns model-sampling noise into a near-certain failure.
When each of many checks passes on most runs but not all, the conjunction of them
fails most runs, and a different check fails each time, which reads as instability
in the skill when it is arithmetic. The signature is a run that fails on a
different single item each time it is run. The fix is to report a result per
asserted behaviour rather than one verdict over the whole set, so a slip
localizes to the behaviour that slipped and the rest stay legible as holding.

### The auditor checks that verification exists, not that it passes

A skill check reads for the presence of the applicable surface: a script test
surface where the skill bundles scripts, and eval coverage or a documented reason
for its absence where the skill is prose only. It reports which checks it could
not run rather than treating an unrun check as a pass. What it cannot do is
substitute for either surface, since presence is a cheaper question than
correctness.

## Open questions

How many passing runs make one behaviour's verdict on a sampling surface stays
unrecorded. The standing rule now settles *when* a behavioral eval runs (named
signal only, never as the default ship gate); it does not settle how many
clean draws a named eval needs before the change trusts it.

How far the host's instructions and style moved the results the prose harness
has already recorded is unmeasured.

## Related concepts

- [Skill family architecture](skill-family-architecture.md), for the description
  as a routing surface and for the auditor that checks it.
- [The ai-modules repository](../summaries/ai-modules-repository.md), for where
  the test tree sits among the other document sets.
- [The deployment model](deployment-model.md), for the other substantial program
  here that every machine depends on and no machine receives.
- [Instruction-defect classes](instruction-defect-classes.md), for the defect
  taxonomy that grader measurement surfaced, and for why review and execution
  test different things.
- [Agent-delegated automation](agent-delegated-automation.md), for the run-time
  verification the autonomous families do, as a counterpart to the test-time
  surfaces here.

## Derived from

- The repo-root instruction files, sections on regression test harnesses and on
  shipping the tests a change needs, including the 2026-10-26 coverage rewrite
  that made script tests the default and behavioral suites opt-in.
- The 2026-10-25 to 2026-10-26 `task_auto_check` dry-run rollout campaign
  (workspace timings and `results/existing_evals_rerun.run.log` under that
  harness): cost and inconclusive-outcome shape that motivated the rewrite.
- The repository's `tests/.gitignore` and `Makefile` lint targets for what is
  committed versus regenerated.
- The `tests/` tree, read 10 August 2026 for the two patterns and the model
  policy, and committed since 30 August 2026 so a clone can re-read it.
- Marker probes of Claude Code build 2.1.226 on one machine on 2 October 2026,
  for what a headless worker inherits from its host.
