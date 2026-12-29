# Testing

The verification methodology for this repository. It covers the regression
harnesses under `tests/` and the repo-wide linters, and it says what counts as
evidence that a shipped component works.

## Test Design Principles

These rules are the canonical grader-authoring requirements. A grader
written against them fails only when the behaviour under test is genuinely
wrong, and a failing eval names which behaviour broke.

- **Assert substance, not surface form.** A check names the property that must
  hold and passes on every phrasing and placement that satisfies it. Where a
  rubric permits two repair shapes, the check accepts both. Prose is the most
  variable surface an agent produces, so a grader that pins one sentence fails
  correct work and reads as a regression.
- **Anchor a structured match to its subject.** A check reading a structured
  report field matches the record whose subject is the item under test. A bare
  name match also hits that name inside another record's prose, so subject
  anchoring keeps the grade on the right record.
- **Read prose with wraps collapsed.** A check matching more than one word
  reads the text with hard wraps removed. A wrap falling mid-phrase makes a
  line-based match miss text that is present.
- **Split a long conjunction.** An eval asserting many independent behaviours
  reports per-behaviour results, so one slip localises instead of failing the
  whole eval and hiding what still holds.

Sibling principles that are not part of that set:

- **Drop negations when scoring a named move.** A run that names a move in
  order to say it did not take that move must not score as having taken it.
- **Prefer a filesystem fact over a claim.** Grade what a run left behind, such
  as a file's bytes, a roster line, or a written brief, before grading what the
  run said about itself. Reach for a response check only where no artifact
  carries the property.
- **State the fail branch.** A check proves the failure case fails, not only
  that the hoped-for direction passes. A fixture that cannot fail measures
  nothing.
- **Stage a sandbox per scenario.** Every harness operates on a fresh temporary
  tree, never on the working checkout. A behavioural worker's sandbox sits
  under a root from `worker_isolation.create_sandbox_root`, outside the
  checkout, the home directory, and any git repository, and a pass fails when
  its worker reads, globs, or names a path inside the checkout. A harness that
  runs a component against a real filesystem carries an explicit escape guard:
  a copy of the watched tree in the eval's temporary directory, compared only
  for the names the sandbox itself contains, or a `git status` of the host
  checkout where that status is the signal. An escape of those watched names
  fails the scenario that caused it. A parallel edit of some other live file
  stays outside the comparison.
- **Declare everything a worker may load, once.** A behavioural eval's worker
  loads only the skills, agents, and styles its runner declares, and that one
  declaration decides what each pass deploys, what the verdict cache hashes,
  and what the worker may read: a pass fails when its worker reads a skill,
  agent, or style file from outside that deployment. Membership follows load
  reach, so the declaration names every artefact a worker may reach by name or
  through a path its prompt gives it, such as a hub skill the subject reads.
  It names a style only where the eval tests that style, because a selected
  style shapes every reply. A change that extends a component's reach extends
  the declaration in the same change. A missing entry fails a pass only when
  the worker reads a copy from outside the deployment. A worker that runs
  without the artefact passes unnoticed, and the cache then replays verdicts
  across edits to it.

## Test Organization

One subdirectory per skill under test, at `tests/<skill_name>/`. The layout,
the patterns in use, and the per-harness inventory live in
[tests/README.md](tests/README.md); the operator guidance for running them
lives in [tests/CLAUDE.md](tests/CLAUDE.md). Keep both current when a harness
is added or changed.

The authored harness is committed. Everything a run regenerates stays local
through `tests/.gitignore`, and the Makefile's `EXCLUDE` prunes the same
subtrees so lint scope matches git scope. The two lists change together.

## Stack and Runner

Make plus POSIX shell plus Markdown, with `jq`, `git`, and Python 3 as the
standing tools the test runners use. Remaining standing tools belong to the
declared toolchain floor the charter names through `make install`.
Bundled-script tests are plain shell. Behavioural evals spawn one worker per
scenario through the runner's vendor switch (`--vendor {claude,cursor,deepseek}`), and the default vendor is
DeepSeek via OpenCode (`opencode run --standalone --auto`), the project's
measurement vendor. Its provider is configured only through the environment:
`EVAL_DEEPSEEK_BASE_URL` and `EVAL_DEEPSEEK_API_KEY` are required, and
`EVAL_DEEPSEEK_MODEL` (default `deepseek-v41-flash-high`),
`EVAL_DEEPSEEK_CONTEXT_LIMIT` (default `1000000`),
`EVAL_DEEPSEEK_OUTPUT_LIMIT` (default `32000`), and `EVAL_DEEPSEEK_REASONING`
(`1` or `0`, default `1`) are optional. No endpoint or key is committed;
another user points the same vendor at a different provider or model by
changing these variables alone, and the generated config references
`{env:EVAL_DEEPSEEK_API_KEY}` rather than a literal key. `--vendor cursor`
(`agent -p` on model `auto`) and `--vendor claude` (`claude -p` on `opus` at
high effort) remain explicit options. A test that exercises a Claude-specific
feature names it, under the parity rule in `## Running Tests`, and otherwise a
Claude run happens only when the human operator explicitly asks for one; an
agent never runs Claude tests in the background. Pin the worker for a run so
results stay comparable, and keep grading on the model-free grader. The
recorded live validation of the DeepSeek/OpenCode default is
`tests/deepseek-validation.md`.

### Harness plugin packages

`harness-plugins/` holds Bun packages, and Bun is their own runner: `bun test`
for the unit tests and `tsc --noEmit` for type checking. That toolchain stays
inside the plugin packages rather than joining the repository's floor, so
`make test` stays Bun-free for a change whose selection names no package and
does not force the full gate, and a machine without Bun still reaches a clean
gate for those changes. `make test-packages` is the package gate: it installs
from the committed lockfile once from the `harness-plugins/opencode_v2`
workspace root, runs the packages' unit tests, and type-checks every package;
`PKG=<name>` scopes which packages' `bun test` and `tsc --noEmit` run, not
whether the install runs. `make test` runs `make test-packages PKG=<name>` once
per package its selector reports, so a plugin change reaches the package gate
through `make test`; `make test-full` runs every package. `make plugin-test`
remains as a deprecated alias for `make test-packages`. Treat the
deployment-side behaviour (discovery, the copy, the log entry, uninstall) as
covered by `tests/deployment/`, which needs no Bun at all.

## Coverage Expectations

A change to a shipped component lands with the **deterministic** surfaces that
prove it: `make lint` when markdown or shell moved, and the matching
`script_tests/` (or `run_all.sh`) when the change touches scripts, registration,
pins, or harness wiring those scripts assert. Those matching script tests are
the default post-implementation check. The default reading of "run the tests"
is `make test`, the changed-only gate that runs lint plus only the harness
surfaces and harness plugin packages the change touches (see `## Running Tests`),
unless the operator narrows it to one harness or widens it.

Choose the gate from the surface the change touches. `make test` runs only the
surfaces the current change touches: the matching harness surface, the matching
harness plugin package through `make test-packages PKG=<name>`, and `make lint`.
A fail-safe rule forces the full gate: shared tooling, styles, a shared skill, an
unknown path, an empty selection, an unresolved base, or `HEAD` on the default
branch. `make test-full` runs every harness surface and every package, and is the
pre-merge and cross-cutting gate; `make test-packages` is the package gate and
`make plugin-test` is a deprecated alias for it.

Behavioral (LLM-worker) evals are opt-in proof for behaviour scripts cannot pin.
Run them only when at least one of these holds:

- the task's Acceptance names the eval or eval set;
- the change edits loop, relay, orchestration, or other agent-prose behaviour
  that only a nested-worker scenario can show, and a named scenario buys that
  signal;
- the operator explicitly asks for those evals or for a full-suite measurement.

A full re-run of an existing behavioral suite is not a default ship gate and not
an ordinary task Acceptance item. It is an optional operator measurement pass.
An incomplete eval (timeout, empty response, kill) is inconclusive, not a fail
to chase inside the change. Unbounded harness growth beyond the change, such as
backfilling coverage of pre-existing untested behaviour or restructuring a
harness, belongs in its own session. The boundary is scope, not timing.

Where a task's acceptance names an eval, that eval is part of the change rather
than something to defer. An acceptance names a Claude run only for an eval
that needs a Claude-specific feature, and it names that run through
`--vendor claude`, also on a Claude-only harness whose default is Claude. That
run is part of the change like any other.

### Scope a behavioral re-run to the change's blast radius

When a change edits a fixture, a grader, a runner, or another surface that
several evals share, re-run the evals that surface reaches and no others. Name
that set explicitly before starting, from the change itself: an edited fixture
reaches the evals that name it, a grader or runner edit reaches the evals whose
graded behaviour it computes, and a shared prompt or helper reaches every eval
that passes through it. Every eval outside that set keeps the verdict already
recorded for it, and you report that verdict as recorded rather than re-derived.

State the reach of a shared-surface edit as a property, then verify that
property instead of re-running to discover it. A prompt note that fires only
under a condition a small number of evals meet is proved by those evals alone;
a grading helper every eval calls is proved by one eval per distinct call shape.
Re-running a whole suite to find out which evals a change touched answers a
question the change already answers, and it spends the suite's runtime doing it.

Re-run a full suite only when the operator asks for that measurement, and treat
the ask as the pass it names rather than folding it into a change's done bar.
When a recorded verdict is stale because its eval's fixture or grading changed,
that eval belongs in the re-run set; a verdict recorded against unchanged
fixtures and grading stays valid.

## Running Tests

`make test` is the default changed-only gate. It runs `tests/run_all.sh
--changed`, which resolves the merge-base of `HEAD` with the upstream (or
`origin/main`), adds working-tree and untracked paths, maps changed paths to
harnesses and packages with fail-safe fallbacks, prints the selection report,
and runs only the selected harness surfaces. The Makefile then runs
`make test-packages PKG=<name>` once per package the selector reports and
finishes with `make lint`. A docs-only change runs lint alone; a fail-safe rule
(shared tooling, styles, a shared skill, an unknown path, an empty selection, an
unresolved base, or `HEAD` on the default branch) forces the full gate.
`make test-list` prints the same selection report without running anything.
`make test-full` runs `tests/run_all.sh --all`, every package through
`make test-packages`, and `make lint`; use it as the pre-merge and
cross-cutting gate. `make test-packages` runs the Bun package gate, scoped to
one package with `PKG=<name>`, and `make plugin-test` is a deprecated alias for
it. The full gate is unchanged by this selector and runs every surface serially;
parallelism is a separate improvement.

The gate itself, `tests/run_all.sh`, discovers every harness under `tests/`, runs
its deterministic entrypoint and every `evals/test_run.py` or
`evals/test_grade.py` the harness's `evals/covered-by-entrypoint` declaration
omits, runs every `tests/lib/test_*` unit test, prints one pass/fail line per
surface, and exits non-zero when any surface fails. The declaration names, one
file per line, the eval files the entrypoint runs; a harness that carries an
eval file without a declaration fails the gate by name. The per-harness forms
below are the scoped subset for one harness.

```bash
make lint                                              # markdown, JSON, shell, frontmatter (Python 3), tasks (`plugins/ai_dev/skills/task/scripts/lint.py --quiet`), repo-wide
make test                                              # changed-only harness surfaces, matching package gate, lint
make test-full                                         # every harness surface and every package, then lint
make test-packages                                     # Bun package unit tests and tsc (PKG=<name> scopes one)
make test-list                                         # print the changed-only selection report
make plugin-test                                       # deprecated alias for test-packages
bash tests/run_all.sh --changed --list-selected        # the selection report, direct
bash tests/run_all.sh --all                            # every surface, direct
bash tests/run_all.sh --list                           # what the gate covers
bash tests/run_all.sh --surface <name>                 # one surface (harness name or lib)

# Scoped alternative: one harness's deterministic surface
bash tests/<skill>/run_all.sh
bash tests/<skill>/script_tests/run.sh                 # where no run_all.sh exists

python3 tests/<skill>/evals/run.py                    # behavioural evals, default vendor
python3 tests/<skill>/evals/run.py <id>               # one eval
python3 tests/<skill>/evals/run.py --force            # ignore recorded verdicts
```

Run script tests outside the agent harness's write sandbox, because a sandbox
that blocks writes the scripts need fails scenarios on a healthy tree. In
Cursor's default agent sandbox, `bash tests/git_auto_review/script_tests/run.sh`
reports 10 pass / 3 fail on `s8`, `s9`, and `s13`, the scenarios that drive
`run_snapshot.sh` and `run_restore.sh`, while the same tree passes 13/13
outside it, and an unwritable `TMPDIR` reproduces that split (observed
2026-10-30). In Cursor, run the suite with `required_permissions: ["all"]`.
Treat a failure seen only inside a sandbox as an environment result: re-run it
unsandboxed before reporting it, and report it as a finding only when the
unsandboxed run fails too. A pristine-HEAD baseline taken inside the same
sandbox fails the same way, so it shows the sandbox's effect and says nothing
about whether HEAD is broken.

Run behavioural evals without `--vendor`. The default is the DeepSeek worker
(`opencode run --standalone --auto`), and the Claude-only harnesses default to
Claude and stop with an error on an explicit `--vendor cursor` or `--vendor
deepseek`. An eval runs and grades the same way on every vendor, and a harness
is vendor-specific only when it tests a vendor-specific feature, which it
names. `--vendor cursor` (`agent -p` on model `auto`) runs on Cursor where that
vendor is needed or asked for. Pass `--vendor claude` (`claude -p` on `opus` at
high effort) for an eval that needs a Claude-specific feature and otherwise
only when the operator has explicitly asked for a Claude run. Pass it on a
Claude-only harness too, where it repeats the default, so every Claude run
shows in its command. The verdict cache keys on the worker model, effort,
vendor, and provider identity, so results from different vendors, providers, or
models stay separate evidence; a DeepSeek provider identity is the canonical
JSON of its provider id, base URL, model, context and output limits, and
reasoning switch. Grading stays model-free on every worker.

Trigger evals answer a different question, whether a skill's `description:`
loads it on a realistic message. They run on DeepSeek/OpenCode, Claude, and
Cursor, on DeepSeek by default, through
`python3 tests/trigger_evals/run.py --eval-set <set> --skill <name> --baseline <prior-run>`.
Pass a baseline recorded on the same vendor, worker model, worker effort, and
provider identity. Every comparison against a prior run compares only runs
recorded on the same vendor, model, effort, and provider identity: one that
differs in any of them writes the new records without the comparison and exits
non-zero naming both values. The trigger-eval baseline applies the rule to the
worker settings, the wiki layer 2 benchmark applies it to the worker settings
and picks its automatic baseline among matching runs, and the
`language_humanizer` re-grade applies it to the judge settings behind the
verdicts it compares.

## Re-run Economy

Running a check produces evidence about the state of what it inspects, so it
runs once per that state. Three runs are always sound: the first run in a
session, a run after the inspected state changed, and a standing gate at its
standing moment, such as `make lint` before a commit.

Beyond those, **re-running a check whose inputs did not change is waste, not
rigour.** It returns what the recorded run already returned, and on a sampling
surface it also resamples noise. Spend a run on what is genuinely unknown.
When that run is a behavioural eval, spend it on the default DeepSeek/OpenCode
worker (or an explicitly chosen vendor), and the cache records the verdict under
its own vendor, model, effort, and provider-identity key.

Judge "changed" by whether the change can reach the behaviour under test, not
by whether some byte moved in a watched directory. A recorded verdict stays
evidence when the edit since it was recorded cannot affect that scenario: a
clause added to one section of a skill does not invalidate an eval exercising a
different section, and an edit to one harness's grader does not invalidate
another harness. When the reach is genuinely unclear, re-run; when it is
clearly out of reach, keep the recorded verdict and say which run it came from.

The behavioural runners implement this: `tests/lib/eval_cache.py` records each
graded verdict under a content key and replays it instead of re-spawning a
worker. A cache hit means byte-identical inputs to a run already graded, so it
can never serve a stale pass. Re-grading a captured run against an updated
grader costs nothing and is the right move when the grader changed and the
behaviour did not.

Two things this rule never excuses: skipping a standing gate at its moment, and
skipping a check whose inputs did change. Name the relied-on run whenever a
run is skipped.

An acceptance criterion that mandates a re-run buying no new information is a
defect in the criterion. Rewrite it to name the evidence that would actually
inform the decision, and record why.

## Test Integrity

Code rises to the tests, never the reverse. A failing check is not weakened,
skipped, or removed to get a suite green: fix the component or the fixture
first, and change the check only when the behaviour it pinned is genuinely
superseded.

One distinction matters here, because both look like editing a test. Broadening
a check that pinned one phrasing of a property the component still satisfies is
a grader fix, and it is correct: the check was asserting surface form rather
than substance. Weakening a check so a component that no longer holds the
property passes is the failure this rule forbids. Whenever an existing check is
edited, back the edit with evidence in the tree. A broadening carries a test case
the old check failed although the property held, and a tightening carries a case
the old check passed although the property failed. A check whose pinned
behaviour is superseded points to the decision that superseded it, recorded in
the tree, such as the task that made it. A commit message or pull-request
description never counts as that evidence, because it restates the claim
rather than proving it.
