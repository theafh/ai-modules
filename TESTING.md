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
scenario through the runner's vendor switch. The Cursor worker is the default
for those runs because Cursor tests are cheaper and faster: development and
iteration happen on it (`agent -p` on model `auto`), and its results stand on
their own without a matching Claude run. The Claude worker (`claude -p` on
`opus` at high effort) runs where a test exercises a Claude-specific feature,
which the test names, under the parity rule in `## Running Tests`, and otherwise
only when the human operator explicitly asks for a Claude run, which happens
from time to time; an agent never runs Claude tests in the background. Pin the
worker for a run so results stay comparable, and keep grading on the model-free
grader.

### Harness plugin packages

`harness-plugins/` holds Bun packages, and Bun is their own runner: `bun test`
for the unit tests and `tsc --noEmit` for type checking. That toolchain stays
inside the plugin packages rather than joining the repository's floor, so
`make test` keeps running on Make, shell, and Python alone and a machine
without Bun still reaches a clean gate. `make plugin-test` is the one entry
point: it installs from the committed lockfile, runs the packages' unit tests,
and type-checks every package. It is a required gate rather than an optional
extra, because `make test` never reaches the Bun suites: a plugin change that
runs only `make test` has not exercised the code it edited. Run
`make plugin-test` for every change under `harness-plugins/`, and run `make
test` as well when the change also touches a harness, a script, or repo
tooling. Treat the deployment-side behaviour (discovery, the copy, the log
entry, uninstall) as covered by `tests/deployment/`, which needs no Bun at all.

## Coverage Expectations

A change to a shipped component lands with the **deterministic** surfaces that
prove it: `make lint` when markdown or shell moved, and the matching
`script_tests/` (or `run_all.sh`) when the change touches scripts, registration,
pins, or harness wiring those scripts assert. Those matching script tests are
the default post-implementation check. The default reading of "run the tests"
is `make test`, the aggregate gate over every Make, shell, and Python surface
(see `## Running Tests`), unless the operator narrows it to one harness or
widens it.

Choose the gate from the surface the change touches, because `make test` is not
a superset of every gate. A change under `harness-plugins/` requires `make
plugin-test`, the Bun unit suites and `tsc`, which `make test` never runs; a
plugin change reported with only `make test` has not exercised the code it
edited. A change that touches a plugin package and also a harness, a script, or
repo tooling runs both gates. A plugin-only change runs `make plugin-test` and
`make lint`, and adds `make test` when a repo-level script or harness moved too.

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

`make test` runs `tests/run_all.sh`, the one command that covers the whole
Make, shell, and Python deterministic surface: the gate discovers every harness under `tests/`, runs
its deterministic entrypoint and every `evals/test_run.py` or
`evals/test_grade.py` the harness's `evals/covered-by-entrypoint` declaration
omits, runs every `tests/lib/test_*` unit test, prints one pass/fail line per
surface, and exits non-zero when any surface fails. The declaration names, one
file per line, the eval files the entrypoint runs; a harness that carries an
eval file without a declaration fails the gate by name. The per-harness forms
below it are the scoped subset for one harness. `make test` does not include
`make plugin-test`, so a change that reaches both surfaces runs both.

```bash
make lint                                              # markdown, JSON, shell, frontmatter (Python 3), repo-wide
make test                                              # every Make, shell, and Python surface, one gate
make plugin-test                                       # Bun package unit tests and tsc, outside make test
bash tests/run_all.sh                                  # the same gate, direct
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

Run behavioural evals without `--vendor`. The default is the Cursor worker
(`agent -p` with model `auto`), because Cursor tests are cheaper and faster than
the Claude worker; the Claude-only harnesses default to Claude and stop with an
error on an explicit `--vendor cursor`. An eval runs and grades the same way on
Claude and Cursor, and a harness is vendor-specific only when it tests a
vendor-specific feature, which it names. Pass `--vendor claude` (`claude -p` on
`opus` at high effort) for an eval that needs such a feature and otherwise only
when the operator has explicitly asked for a Claude run. Pass it on a
Claude-only harness too, where it repeats the default, so every Claude run shows
in its command. The verdict cache keys on the worker model and effort, so a
Cursor result, a Claude result, and Claude results at different efforts stay
separate evidence. Grading stays model-free on either worker.

Trigger evals answer a different question, whether a skill's `description:`
loads it on a realistic message. They run on both vendors, on Cursor by
default, through
`python3 tests/trigger_evals/run.py --eval-set <set> --skill <name> --baseline <prior-run>`.
Pass a baseline recorded on the same vendor, worker model, and worker effort.
Every comparison against a prior run compares only runs recorded on the same
vendor, model, and effort: one that differs in any of them writes the new
records without the comparison and exits non-zero naming both values. The
trigger-eval baseline applies the rule to the worker settings, the wiki layer 2
benchmark applies it to the worker settings and picks its automatic baseline
among matching runs, and the `language_humanizer` re-grade applies it to the
judge settings behind the verdicts it compares.

## Re-run Economy

Running a check produces evidence about the state of what it inspects, so it
runs once per that state. Three runs are always sound: the first run in a
session, a run after the inspected state changed, and a standing gate at its
standing moment, such as `make lint` before a commit.

Beyond those, **re-running a check whose inputs did not change is waste, not
rigour.** It returns what the recorded run already returned, and on a sampling
surface it also resamples noise. Spend a run on what is genuinely unknown.
When that run is a behavioural eval, spend it on the Cursor worker (the
default vendor): Cursor tests are cheaper and faster, and the cache
records them under their own model key.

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
