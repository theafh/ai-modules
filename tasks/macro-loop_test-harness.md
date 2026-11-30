---
description: "macro-loop test harness: deterministic bun tests for parser, state machine, resume, error policy, inbox, CLI, and specs, over fixtures with a fake clock and fake child, plus a gated live eval."
scope: harness-plugins/opencode_v2
created: 2026-11-29T22:34:57Z
updated: 2026-11-30T16:05:00Z
status: implemented
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# macro-loop test harness

## Goal

Deliver the test harness that proves the macro runtime's behaviour without a model: a fake child
that writes a mailbox return on cue, a fake clock, fixture run directories, and deterministic
`bun test` suites for the parser, the state machine, resume, the error policy, the inbox, and the
CLI. One optional live eval exercises a real subagent end to end. The harness is what lets the
runtime be changed safely and what lets `make plugin-test` gate the package.

## Context

The repo's testing rules live in the standing `TESTING.md` and the Harness plugin packages rules;
`make plugin-test` runs each package's `test` and `typecheck` scripts, so a new package must register
both in the workspace `harness-plugins/opencode_v2/package.json`. The built sibling package
`request-concurrency-queue` is the layout precedent; `smart-compacting` is a sibling task, not a
built package. This task is the single owner of every `test/*.test.ts` file: the runtime tasks
describe behaviours and this task writes the tests that prove them, so a sibling's acceptance names a
behaviour this suite covers rather than a test file the sibling writes.

The behaviour under test is specified by the sibling `macro-loop_*` behaviour tasks: [the core runtime](archive/macro-loop_core-runtime.md),
[the macro language and parser](macro-loop_language-and-parser.md), [the error policy and backoff](macro-loop_error-policy-and-backoff.md),
[the operator inbox](macro-loop_operator-inbox.md), [the control surface](macro-loop_control-cli.md),
and [the canonical specs](macro-loop_canonical-specs.md). Build order follows what each one creates:
the core runtime creates the package at `harness-plugins/opencode_v2/macro-loop/` (its
`package.json`, workspace registration, `bun.lock`, and README row) and exposes the `Clock`,
`ChildSpawner`, and `RuntimeDeps` seam; the language adds `src/language/`; the error policy, the
inbox, and the control CLI add their own `src/*.ts`; the canonical specs add `specs/*.macro`; this
harness adds `test/` and its fixtures last. The core runtime's Acceptance names harness tests ("The
harness suite's state-machine test ...") that this task writes, so that circular pair resolves one
way: core-runtime ships the package and the seam, and the Acceptance below verifies those behaviours
against them. This task lands after every sibling task it links above and touches no file outside
`test/` and its fixtures.

## Approach

### Seam: fake clock and fake child

The core runtime exposes the seam this harness injects: `Clock` supplies `now`, `ChildSpawner` wraps
`ctx.session.create`, `ctx.session.prompt`, and `ctx.session.interrupt`, and `RuntimeDeps` bundles
the clock, the spawner, and run-root access. The tick takes a `RuntimeDeps` value as an argument;
the plugin's `setup` wires the real implementations and is the only place the real `setInterval`
(the 30-second `macro_tick`) and the real time source (`Date.now`) are constructed. This harness
passes a fake `RuntimeDeps` into every tick, so no deterministic suite calls `ctx.session.create`,
`ctx.session.prompt`, `ctx.session.interrupt`, `setInterval`, or `Date.now`; the gated
`live.test.ts` is the one exception, using the real wiring behind `MACRO_LOOP_LIVE`.

A fake child is a `ChildSpawner` that, given a step prompt and a run directory, writes
`mailbox/<step-id>.json` after a configurable number of fake-clock advances or not at all (to
simulate a lost child). The fake clock advances only when a test advances it, so backoff, bounds, and
the AFK reminder are tested without real waiting. The seam ships with core-runtime before this task
starts; when the runtime does not yet expose it, this task stops and reports the gap instead of
editing the runtime.

### Fixtures

Under `harness-plugins/opencode_v2/macro-loop/test/fixtures/`:

- a fixture task tree of `tasks/*.md` files, each carrying the frontmatter the `tasks(...)` selector
  reads, covering every `tasks(...)` selector form;
- a fixture git repo for `git(ahead_of=)`, generated in a temp directory at test time and deleted
  after, so no nested `.git` is tracked and no test touches the working checkout;
- run directories, one per axis: step-state fixtures for `dispatched`, `returned`, and `failed`, and
  `run.status` fixtures for `running`, `paused`, `awaiting_operator`, `stopped`, `failed`, and
  `done`. Budget exhaustion is the `paused` fixture with `stop_reason: budget` and its budget
  counters consumed.

Every tracked fixture is lint-clean: the task-tree `.md` files pass markdownlint and the frontmatter
gate, and every `state.json` is valid JSON, so `make lint` scans them without a prune. A fixture that
must hold malformed content is written into a temp directory at test time instead of the tracked
tree.

The canonical specs at `harness-plugins/opencode_v2/macro-loop/specs/*.macro` are the inputs the
specs suite loads; the canonical-specs task owns those files and this task owns `specs.test.ts`.

### Suites

The suites are a file grouping, not the behaviour set: the behaviours come from the sibling
`macro-loop_*` tasks' `## Acceptance`, and the mapping below is a starting index that names the
suite for most of them. An implementer re-reads those sections and adds a test for any behaviour
present there that this mapping does not name.

- `parser.test.ts` — parser, AST, selectors, validation, render round-trip.
- `state-machine.test.ts` — transitions, atomic write, lost child, verification mapping, fresh
  session, compaction survival, tick idempotency, completion outcome, operator stop.
- `resume.test.ts` — kill/restart resume, wind-down checkpoint record.
- `error-policy.test.ts` — classifier, backoff, restart schedule, budget, fresh-session recovery,
  spawn rejection, completion, stop.
- `inbox.test.ts` — park, AFK restart, scoped answer, no-guess, child question, repeated-tick
  idempotency.
- `cli.test.ts` — run, status, pause, stop, resume, answer, list, logs, `run --dry-run`, RPC parity.
- `specs.test.ts` — every canonical spec shape.
- `live.test.ts` — the gated live eval.

Each test asserts a behaviour a mutation would break, not that a function was called.

### Behaviour-to-suite mapping

| Behaviour | Owner | Suite |
| --- | --- | --- |
| Step advances `pending -> dispatched -> returned -> verified -> done` from a mailbox file | core runtime | `state-machine.test.ts` |
| Atomic `state.json` write keeps the pre-transition file byte-identical and readable | core runtime | `state-machine.test.ts` |
| Lost child re-dispatches once then fails; a spec `bound` other than the default is honoured | core runtime | `state-machine.test.ts` |
| `status: ok` advances to `done`; `status: failed` follows the error policy and never reaches `done` | core runtime | `state-machine.test.ts` |
| Each dispatch creates a new session; no dispatch prompts an earlier step's session | core runtime | `state-machine.test.ts` |
| A return arriving after a simulated compaction advances from the mailbox, not the transcript | core runtime | `state-machine.test.ts` |
| Two ticks over unchanged state dispatch no second child for a `dispatched` step | core runtime | `state-machine.test.ts` |
| A finished run writes `run.result` and one per-item outcome to `log.jsonl` | core runtime | `state-machine.test.ts` |
| A stopped run does not advance when the in-flight child later writes its mailbox file | core runtime | `state-machine.test.ts` |
| Wind-down records HEAD, porcelain status, and changed paths; the step stays `abandoned` with no re-dispatch | core runtime | `resume.test.ts` |
| `startRun` writes `spec.json` (AST + source hash) and `state.json` with the run id, child agent, `run.startedAt`, `origin.sessionID`, and the budget copy, plus the work set and expanded step-instance sequence | core runtime | `state-machine.test.ts` |
| Kill and restart resumes at the first non-terminal step with no duplicate dispatch | core runtime | `resume.test.ts` |
| A `foreach` walk dispatches one child per work item under its own `@t<n>` step id | core runtime | `state-machine.test.ts` |
| A `repeat` second round dispatches under a new `@r2` step id with its own mailbox, a round-one `done` instance never blocks round two, and the loop stops when `until` holds or the `max_rounds` bound applies the repeat's `on_unmet` policy | core runtime | `state-machine.test.ts` |
| A park prompts `origin.sessionID`; when that session is gone the failed route is logged and the question file remains | inbox | `inbox.test.ts` |
| A child's session id is persisted to interrupt that step past its bound and to reject a return from another session | core runtime | `state-machine.test.ts` |
| A budget re-arm on resume resets the counters, re-bases the wallclock origin, and clears `stop_reason` | error policy | `error-policy.test.ts` |
| One test per message-bearing classifier table entry maps each measured failure to its response class | error policy | `error-policy.test.ts` |
| The classifier's event- and state-driven rows (compaction, operator stop, lost child, no return) resolve through the state machine | error policy | `state-machine.test.ts` |
| A retryable failure backs off with a cap; a non-retryable failure consumes no attempt | error policy | `error-policy.test.ts` |
| A restart keeps the persisted backoff deadline instead of retrying immediately | error policy | `error-policy.test.ts` |
| Each budget dimension stops at a clean boundary and stays resumable; `skip` advances | error policy | `error-policy.test.ts` |
| A context-limit rejection recovers with a new child and a compacted brief | error policy | `error-policy.test.ts` |
| `agent: Missing key` surfaces as a driver error, not a child failure | error policy | `error-policy.test.ts` |
| A job left `running` with no mailbox file is not marked done | error policy | `error-policy.test.ts` |
| `fail_fast` and a step with `on_error stop` stop the run at the failing step | error policy | `error-policy.test.ts` |
| Circuit-open writes `backoffUntil`, keeps `run.status: running`, dispatches no child before the deadline, and re-evaluates after it | error policy | `error-policy.test.ts` |
| An `ask` step parks the run with a question file carrying `id`/`step`, the question text, `context`, and `created` (and no `options`/`default`) and dispatches no later step | inbox | `inbox.test.ts` |
| An unanswered question survives a restart with the run parked and resumable | inbox | `inbox.test.ts` |
| A scoped answer resumes the asking step, appends to the log, and does not re-ask | inbox | `inbox.test.ts` |
| An answer with the wrong id is rejected and the run stays parked | inbox | `inbox.test.ts` |
| Past the reminder interval the runtime re-routes a reminder and never applies `default` | inbox | `inbox.test.ts` |
| A child returning `question?` parks the run at that step through the same flow | inbox | `inbox.test.ts` |
| A consumed answer is marked `answered: true` so a repeated tick is a no-op | inbox | `inbox.test.ts` |
| The error policy's `escalate` outcome parks the run through the same question producer | inbox | `inbox.test.ts` |
| `run` creates the run directory, starts the tick, and prints the run id; an invalid spec exits non-zero and creates no directory | control CLI | `cli.test.ts` |
| `status` prints cursor, budget, current step, and open questions, with the status exit code | control CLI | `cli.test.ts` |
| `pause` and `stop` write the control file; the CLI leaves `state.json` byte-identical | control CLI | `cli.test.ts` |
| `resume` applies only to `paused`; `answer` resumes `awaiting_operator` | control CLI | `cli.test.ts` |
| `list` reports every run directory with its status and next step | control CLI | `cli.test.ts` |
| `logs --tail` prints the run's event log tail | control CLI | `cli.test.ts` |
| `run --dry-run` validates verbs and selectors, prints the plan, and creates no run directory | control CLI | `cli.test.ts` |
| After `bun link`, `macro` runs from outside the package: `--help` lists commands and `status` resolves its run root from that cwd | control CLI | `cli.test.ts` |
| `run` requires `--agent NAME` and, with no server answering, exits non-zero naming the running-server requirement | control CLI | `cli.test.ts` |
| A bare `status` names the latest `run.startedAt` run; `<run>` accepts an exact id or unambiguous prefix; `--repo DIR` sets the root | control CLI | `cli.test.ts` |
| The RPC surface and the CLI agree for every method — `run`, `status`, `list`, `pause`, `stop`, `resume`, `answer`, `logs` | control CLI | `cli.test.ts` |
| Parsing yields `{ast, sourceHash}` with the `foreach`, `repeat`, and `step` nodes and their values | language | `parser.test.ts` |
| `ask`, `checkpoint`, a `1h30m` duration, an omitted budget, and unbounded `tokens` take their shapes | language | `parser.test.ts` |
| Parsing the same source twice yields byte-identical AST JSON and an identical source hash | language | `parser.test.ts` |
| `repeat { implement; audit } until audit_stamped` records `until`, `max_rounds`, and `on_unmet` | language | `parser.test.ts` |
| Validation rejects each unknown verb, predicate, and policy, an unbalanced block, a missing selector, an out-of-scope `$<var>`, and a step-less spec, each line-numbered | language | `parser.test.ts` |
| A selector is stored as `{kind, args}` and never expanded to a frozen file list | language | `parser.test.ts` |
| Every verb's `skill` mapping (including `push`→null and `custom <name>`→name) is asserted | language | `parser.test.ts` |
| `selector.ts` resolves every selector form to an ordered work set against the fixture task tree and fixture git repo | language | `parser.test.ts` |
| The `bound` and `on_error` defaults, and document-order ids on block and step nodes, are asserted | language | `parser.test.ts` |
| Rendering the AST and re-parsing yields an equal AST | language | `parser.test.ts` |
| Every spec file under `harness-plugins/opencode_v2/macro-loop/specs/` parses to a non-empty AST | canonical specs | `specs.test.ts` |
| `stacked-task-loop.macro` carries the select, task_auto_check, implement/commit/audit repeat, finish, commit, review, commit, and push nodes | canonical specs | `specs.test.ts` |
| The single-task spec carries its foreach, implement/audit repeat, and finish nodes | canonical specs | `specs.test.ts` |
| The git-review spec carries its review/commit/push repeat with `until review_clean` | canonical specs | `specs.test.ts` |
| Every spec's per-step `on_error` and per-repeat `on_unmet` match the canonical policy table | canonical specs | `specs.test.ts` |
| The package `files` allowlist includes `specs/*.macro` and the README carries a specs row | canonical specs | `specs.test.ts` |
| The rendered `select` prompt carries the `needs_operator_decision` instruction and `on_error skip` advances past a task with an unresolved decision | canonical specs | `state-machine.test.ts` |
| The rendered `commit` prompt carries the "nothing to commit" instruction so a clean-tree commit returns `status: ok` and the loop reaches `until review_clean` | canonical specs | `state-machine.test.ts` |
| `afk-backlog.macro` differs from the stacked spec only in `on_error skip` on implement and audit and `on_unmet skip` on the implement/audit repeat | canonical specs | `specs.test.ts` |
| Every `foreach` carries a selector and no spec embeds a frozen work list | canonical specs | `specs.test.ts` |
| `run --dry-run` on each spec validates its verbs and selectors and creates no run directory | canonical specs | `cli.test.ts` |

## Acceptance

- **Build order and ownership.** The package already carries the core runtime's `src/`, the
  language's `src/language/`, the error policy's, inbox's, and control CLI's `src/*.ts`, and
  `specs/*.macro` before the suites that import them are written; this task's diff touches only
  `test/` and its fixtures. Core-runtime's Acceptance items that name harness tests — including
  state machine,
  atomic write, verification mapping, fresh session, compaction survival, tick idempotency,
  completion outcome, operator stop, and wind-down — are proven by the suites here, and core-runtime
  ships the package and the `RuntimeDeps` seam.
- **Seam.** Every suite that constructs `RuntimeDeps` builds it from a fake `Clock` and a fake
  `ChildSpawner`; a search of `test/` excluding `live.test.ts` finds `ctx.session.create`,
  `ctx.session.prompt`, `ctx.session.interrupt`, `setInterval`, and `Date.now` with no occurrence
  outside the fake definitions, and no deterministic test constructs the plugin's real wiring or
  imports the plugin's `setup`/entry module. The
  gated `live.test.ts` is the one exception: it uses the real wiring behind `MACRO_LOOP_LIVE`.
- **Determinism.** `bun test` over the deterministic suites finishes under 60 seconds on a clean
  checkout with no network and no model provider, and the suites wait only on fake-clock advances:
  a suite needing time calls the fake clock, and no deterministic suite reads real elapsed time.
- **Parser suite.** `parser.test.ts` covers every language row of the mapping above and fails when a
  selector is expanded to a file list, a duration or budget default is dropped, a validation class
  is accepted, or the render round-trip diverges.
- **State-machine suite.** `state-machine.test.ts` covers every core-runtime row of the mapping mapped
  to it plus the canonical-specs rows mapped to it (the `select` exclusion and the `commit` no-op),
  and fails against a runtime that advances on dispatch, writes non-atomically, retries a lost child
  forever, marks a failed return done, reuses a session, advances from a transcript, dispatches
  twice on one state, completes on an idle turn, or advances after a stop.
- **Resume suite.** `resume.test.ts` kills and restarts the runtime over a fixture run directory,
  asserts it resumes at the first non-terminal step with no duplicate dispatch, and asserts a
  wind-down checkpoint's HEAD, porcelain status, and changed paths are recorded while the working
  tree is unchanged and the step stays `abandoned` with no re-dispatch on a later tick.
- **Error-policy suite.** `error-policy.test.ts` covers every error-policy row of the mapping, one
  test per message-bearing classifier table entry, and fails against a classifier keyed on log
  level; the event- and state-driven rows are covered by `state-machine.test.ts`.
- **Inbox suite.** `inbox.test.ts` covers every inbox row of the mapping: park, AFK restart, scoped
  answer, wrong-id rejection, no-guess reminder, child question, repeated-tick idempotency, and the
  `escalate` producer.
- **CLI suite.** `cli.test.ts` covers every control-cli row of the mapping, asserts `state.json` is
  byte-identical after each control CLI call (`pause`, `stop`, `resume`, `answer`; `run` instead
  creates it), and asserts an invalid spec exits non-zero and creates no run directory.
- **Specs suite.** `specs.test.ts` covers every canonical-specs row of the mapping mapped to it,
  including the stacked, single-task, git-review, and AFK node lists, the per-step policy assertions,
  the every-`foreach`-has-selector check, and the package `files`/README row. The canonical-specs
  task's parse claim is verified here rather than re-tested there; the `run --dry-run` row is proven
  by `cli.test.ts`, and the `select`-exclusion and `commit`-no-op rows by `state-machine.test.ts`.
- **Sibling behaviour coverage.** Every behaviour a sibling `macro-loop_*` task's `## Acceptance`
  attributes to a test file is proven by a suite here. The behaviour-to-suite mapping above is a
  starting index, not the full set: the implementer re-reads each sibling `## Acceptance` and adds a
  suite test for any behaviour the mapping omits, so a behaviour named there is never left untested
  because the mapping is incomplete.
- **Fixtures.** The three fixture kinds exist and drive the suites: the fixture task tree exercises
  every `tasks(...)` selector form, the fixture git repo is generated in a temp directory at test
  time and absent from the tracked tree, and the run directories cover one per axis enumerated in
  `### Fixtures`, with budget exhaustion as a `paused` run carrying `stop_reason: budget`; every
  tracked fixture is lint-clean under `make lint`.
- **Workspace registration (verify-only).** `make plugin-test` runs macro-loop's `test` and
  `typecheck` after core-runtime registers the package in the workspace `package.json` and refreshes
  `bun.lock`; this task changes no workspace manifest and no lockfile.
- **Live eval.** `test/live.test.ts` carries `test.skipIf(!process.env.MACRO_LOOP_LIVE)`; `bun test`
  discovers and skips it with no flag set, and `MACRO_LOOP_LIVE=1 bun test test/live.test.ts` drives
  one macro step through a real subagent and asserts the mailbox return advances the run.
