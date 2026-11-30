---
description: "macro-loop core: a durable, session-independent runtime that drives one fresh agent session per macro step, checkpoints to disk, and resumes after a crash, restart, or compaction."
scope: harness-plugins/opencode_v2
created: 2026-11-29T22:34:57Z
updated: 2026-11-30T15:15:15Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: true
---

# macro-loop core runtime: durable fresh-session state machine

## Goal

Deliver the runtime half of `macro-loop`, an OpenCode V2 plugin/CLI that executes a declarative
macro over a work list by driving **one fresh agent session per step** and keeping its whole state
on disk, so the loop survives a crash, a process restart, a context-limit rejection, and a
compaction without losing its place. The runtime owns a run directory, a step state machine, a
mailbox for child returns, and an idempotent resume. The macro language, the error policy, the
operator inbox, and the control surface are separate tasks that this runtime hosts.

The user-visible outcome: the operator writes a macro file, starts it once, and the harness keeps
working through a large task list in fresh sessions — resuming by itself after an interruption —
instead of the loop dying with the one session that started it.

## Context

The operator's actual loops are a single stacked macro reused many times: "for all tasks that dont
nead an decision from me --> run a loop from task select ... then task implement ... then git
commit, then run task audit skill as subagent ... until thask is redy ... run git auto review ...
on any error you stop this loop ... iterate over all task files" (session store, 2026-11-28). The
loops already work when one session stays alive; the clean-end run that shipped a task and closed its
ledger cleanly is the proof (`ses_ddb9567b8ffejjmYSfBe43O6TI`). What fails is continuity: the
session store shows jobs stuck at `status running`, `subagent` calls rejected before any child
existed (`agent: Missing key`), provider circuit-open drain failures, and failed compactions. The
existing skills run a loop *inside* one session
(`agent_spinner`, `git_auto_review`, `task_auto_check`); none is a durable external program.

The harness's plugin API supplies the surface this runtime needs, verified against the installed
`@opencode/plugin` types: the setup `Context` carries `session`, `agent`, `rpc`, `tool`, `event`,
and `storage`, and no `automation` or `schedule` member, so the plugin cannot create a
platform-scheduled job; the separate `@opencode/client` API
does expose `experimental.schedule`, which this runtime does not use. `ctx.session.create({ agent, location: { directory } })`
returns a fresh child session, `ctx.session.prompt({ sessionID, text })` starts it, and
`ctx.session.interrupt({ sessionID })` stops a child past its bound; `ctx.agent.get` resolves the
child agent and `ctx.rpc.register` exposes the control surface. The tick therefore runs inside the
plugin process, and `setup` runs at every server start, which resumes a run
after a crash or a restart. The package follows the sibling plugin
layout under `harness-plugins/opencode_v2/` and the repo's Harness plugin packages rules
(`make plugin-test`, `bun test`, `tsc --noEmit`).

Read with the language and interface tasks: [the macro language and parser](../macro-loop_language-and-parser.md), [the error and retry policy](../macro-loop_error-policy-and-backoff.md), [the operator inbox](../macro-loop_operator-inbox.md), and [the control surface](../macro-loop_control-cli.md); the loop contracts are [the autonomous implement loop](../task-family_autonomous-implement-loop.md) and [smart compaction](../plugin_smart-compacting.md).

The deterministic tests these behaviours need are owned by [the test harness](../macro-loop_test-harness.md), the single owner of every `test/*.test.ts` file: this task writes no test file, and each `## Acceptance` item below names a behaviour that harness suite proves.

## Approach

Build the package at `harness-plugins/opencode_v2/macro-loop/` with the sibling layout: a root
`index.ts` default-exporting `./src/index.js`, `src/` for the runtime and domain modules (`src/tick.ts`
holds the tick engine the error policy's failure handling calls), `test/`,
`README.md`, `tsconfig.json` (with `include` covering `src/`, `bin/`, and `test/` so `tsc --noEmit`
type-checks the suites), and a `package.json` with `name: "macro-loop"`, `version: 1.0.0`,
`"type": "module"`, `exports`, `files`, `bin: { "macro": "./bin/macro.ts" }`,
`scripts.test: "bun test"`, `scripts.typecheck: "tsc --noEmit"`,
`dependencies["@opencode/plugin"]` at the sibling version, and `dependencies["@opencode/client"]` for
the control CLI's RPC transport. Register it in the workspace
`harness-plugins/opencode_v2/package.json` (`workspaces`, `scripts.test`, `scripts.typecheck`), add
its row to the workspace `README.md` `## Plugins` table, and refresh `bun.lock` so
`bun install --frozen-lockfile` succeeds.

### Run directory

One directory per run at `.macro-loop/<run-id>/` in the project root, git-ignored by the runtime's own `.gitignore` and kept out of the repo's lint scope by a `-name .macro-loop -prune` entry added to the `Makefile` `EXCLUDE` list beside the existing `.agent_spinner` and `.git_auto_review` prunes, with the `Makefile`'s "Two run-directory prunes" comment updated to name the third:

- `spec.json` — the parsed macro AST (from the language task) plus the source hash.
- `state.json` — the run state machine: `run.status`, optional `run.stop_reason`, `run.startedAt`,
  `cursor`, `run.workSet` and the step-instance sequence, per-step records, counters, the run budget
  (`reminder_minutes`, `budget.wallclockOrigin`, `budget.providerBackoffCount`), the budget consumed
  so far, `run.result`, and `origin.sessionID`. Written atomically (temp file then rename).
- `mailbox/<step-id>.json` — the return a child session writes as its last act; a re-dispatched
  step's prior return is moved aside to `<step-id>.<n>.json`.
- `checkpoint/<step-id>.json` — the wind-down record for an in-flight step.
- `inbox/` — operator questions and answers (owned by the inbox task).
- `log.jsonl` — an append-only event log: every dispatch, return, transition, retry, and stop, each
  record carrying identifiers, statuses, and counts only (step id, session id, status, timestamps,
  budget counters), never prompt, answer, summary, or question text.
- `control` — an optional control file holding one verb as
  `{"verb": "pause"|"stop"|"resume", "at": <ISO-8601>}` that the next tick consumes and deletes.

### Step state machine

Each step moves through `pending -> dispatched -> returned -> verified -> done`, with `failed`, `skipped`, and `abandoned` as terminals and `parked` as the resting state of a step that asked the operator a question; a `checkpoint` step advances without a child. An operator stop moves the in-flight step to `abandoned` immediately; `abandoned` is terminal, reconcile never promotes it, and a later mailbox return for that step changes nothing. A step record carries the step id, the work item, the prompt hash, the
dispatch time, the child session id returned by `ctx.session.create`, the attempt count, the retry count (`retries`), its bound, its `backoffUntil` (the earliest time a pending backoff lets the step retry, absent when no backoff is pending), the return path, and an `answered` flag (set once a parked step's answer has been consumed, so the answer file stays durable while a repeated tick is a no-op).
The bound is the step node's `bound` field in `spec.json` (a duration such as `45m`), which the
language parser fills, defaulting to `30m`. The runtime reads the AST value and carries no deadline of
its own. The runtime advances only on evidence: a `dispatched` step with a readable
`mailbox/<step-id>.json` from that step's current child is `returned`; a `dispatched` step past its
bound with no return is re-dispatched once and then `failed`. Any same-id re-dispatch (answer, retry,
run-level wait, lost child) first moves the prior return aside to `mailbox/<step-id>.<n>.json` and
records the new child's session id, so the tick never re-reads a stale return and ignores a return
whose session id is not the current child's.

A returned step is `verified` when its mailbox `status` is `ok`; a return with `status` `failed` routes to the error policy instead of advancing. Question detection precedes status verification: a return carrying `question` moves the step to `parked` for the operator inbox, whatever its `status`, and a `status: "ok"` return without `question` verifies as usual. The mailbox `status` vocabulary is exactly `ok` and `failed`. A `verified` step becomes `done` on the same tick once the transition is written to `state.json`, so no later tick re-runs it. The named predicates (`audit_stamped`, `status_is(...)`, `findings_zero`, `review_clean`, `no_bugs`) attach only to a `repeat ... until`, so a standalone step is verified by `status: "ok"` alone.

State is reconciled from the mailbox on every
tick, never assumed from a prior tick. `run.status` is one of `running`, `paused`,
`awaiting_operator`, `stopped`, `failed`, or `done`.

### Tick engine

Implement the tick as a function inside the plugin process. The plugin's `setup` registers a
`macro_tick` interval of 30 seconds and re-registers every run directory whose `state.json` says
`running` or `awaiting_operator`, so a server start resumes a crashed or restarted run and keeps a
parked run ready to consume its answer. The interval callback is single-flight: a module-level
in-flight flag makes a tick that starts while the previous one is still running return immediately,
so two ticks can never read the same state and dispatch twice, and a `finally` clears the flag so a throwing tick cannot wedge the ticker. `setup` returns the plugin `Cleanup`
that clears the `macro_tick` interval and disposes the `macro` RPC registration, so a reload leaves
one ticker and one RPC surface. Each tick runs in-process with the plugin's `node:fs` access:
it reads `state.json` and the mailbox, decides the next transition, writes `state.json` and
`log.jsonl` atomically, and dispatches the next child through `ctx.session.create` and
`ctx.session.prompt`. `state.json` is the single source of truth and the ticker keeps no cursor of
its own, so a restart reconciles from disk alone. A tick that overlaps a still-running child changes
nothing while that child is within its bound; a child past its bound is interrupted with
`ctx.session.interrupt` and its step re-dispatched under the lost-child rule. The tick takes its
inputs through the `RuntimeDeps` seam: a `Clock` that supplies `now`, a `ChildSpawner` that wraps
`ctx.session.create`, `ctx.session.prompt`, and `ctx.session.interrupt`, and `RuntimeDeps` bundling
the clock, the spawner, and run-root access. The plugin wires the real implementations in `setup`;
the harness injects fakes. Before deciding the next transition, the tick reads `<run>/control` if it
exists, applies the single verb it holds, deletes the file, and writes the result to `state.json`:
`pause` moves a `running` run to `paused` at the next dispatch boundary, `stop` moves it to
`stopped` with `run.stop_reason: operator` and abandons the in-flight step, and `resume` moves a `paused` run back to `running`. A
`resume` on a run whose `stop_reason` is `budget` also invokes the error policy's budget re-arm
before the run returns to `running`: it resets the counters, re-bases `budget.wallclockOrigin` to the
resume time, and clears `stop_reason`, so the first tick after the resume does not immediately
re-stop on a spent budget. A verb is therefore consumed once and never re-read on a later tick. The
tick also drives the operator
inbox, importing its module (`src/inbox.ts`) rather than duplicating it: on a `parked` step it routes
the question by calling `ctx.session.prompt({ sessionID: state.origin.sessionID, text })` with the
question and its `options`/`default`, and when that session is gone it logs the failed route and
leaves the durable `inbox/<step-id>.question.json` as the operator's record; on every tick it reads
`inbox/<step-id>.answer.json` and, when the answer's `id` equals the parked step id, marks the step
record `answered: true`, appends an answer event record (step id, answer id, timestamp) to
`log.jsonl`, sets `run.status: running`, and
re-dispatches that step once with the answer appended to its brief. An answer for any other id is
rejected with a `log.jsonl` record and the run stays parked. The runtime exposes
`startRun(specPath, repo, agent, originSessionID)` as the
single owner of run creation: it writes the run directory and `state.json`, records the run id, the
child agent, the run start time as `run.startedAt`, and `originSessionID` (the CLI's
`OPENCODE_SESSION_ID`, passed in the `run` RPC input; null when unset, so the inbox falls back to the
durable question file) as `origin.sessionID` there, copies the spec's budget
(including `reminder_minutes`) into the run budget, and registers the run with the ticker. The control CLI's `run` reaches
`startRun` through the plugin RPC (`ctx.rpc.register`), so it requires a running OpenCode server; no
other command creates a run. The control CLI's `resume` re-registers the `paused` run it resumes, so a
paused run is ticked as soon as its resume arrives; `answer` stays a direct file write because the
`awaiting_operator` run it targets is already re-registered at setup.

### Work set

At run start, `startRun` resolves each `foreach` selector once through the macro language's selector
resolver (`src/language/selector.ts`, owned by the language task) against the repo, materializes the
ordered work set under `run.workSet` in `state.json`, and never re-resolves a selector mid-run. The
control CLI's `run --dry-run` calls the same resolver on the same inputs, so its printed plan and the
run's work set cannot drift. The selector's order is the iteration order; a `select` step ranks
within the item the `foreach` yields, it does not replace it.

### Macro execution walk

`startRun` expands the AST into a flat, ordered sequence of step instances and records that sequence
in `state.json`: a top-level step becomes one instance, a `foreach` body is instantiated once per
work item, and a `repeat` body is instantiated once per round up to its `max_rounds`. `cursor` is the
index of the current instance, so resume and idempotency are reads of `cursor` rather than a re-walk.
The step id is the AST node id plus a frame suffix naming the instance: `s4` for a top-level step,
`s4@t3` for a `foreach` work item, `s4@r2` for a `repeat` round, and `s4@t3.r2` / `s4@r2.t3` when
they nest. Each instance owns its own `mailbox/<step-id>.json`, so a second repeat round dispatches a
fresh child and never reads round one's return. A `repeat` round's returns are evaluated against its
`until` predicate: when `until` holds, the loop advances past the repeat; when the round count reaches
`max_rounds` with `until` still false, the repeat's `on_unmet` policy applies. A `done` instance
inside an earlier round never blocks a later round, because the later round's instances carry
different ids.

### Fresh-session driver

Every child step is a brand-new session: the runtime calls
`ctx.session.create({ agent: agentName, location: { directory: repo } })`, then
`ctx.session.prompt({ sessionID, text: prompt })` on the returned session id, where `agentName` is
the run's configured child agent, passed to `startRun`, recorded in `state.json`, and resolved with
`ctx.agent.get` before the first dispatch. The prompt is rendered from the step's template, the work
item, and a fixed return contract that tells the child to write the absolute
`<run>/mailbox/<step-id>.json` (the run directory's full path, so the child does not resolve it
against the repo cwd) with `{step, session, status, summary, artifacts, question?, tokens?}` and then
stop, where `session` is the child's own session id (the dispatch already knows it, so the rendered
prompt carries it) and the tick accepts the return only when it matches the step's current child.
`question`, when present, is `{text, options?, default?, context?}`, and the operator inbox owns its
consumption. `ask` and `checkpoint` are not child steps: `ask` parks the run through the inbox module
with the node's question text, `checkpoint` writes `checkpoint/<step-id>.json` and advances, and
every other step dispatches a fresh child.
The prompt names the step's verb, `skill`, `args`, the work item, and the return contract,
plus a `select` instruction to return `status: failed` with summary `needs_operator_decision` for an
unresolved operator decision and a `commit` instruction to return `status: ok` with "nothing to
commit" on a clean tree. `tokens` is the optional token count the child reports for the budget; a
return without it contributes 0. The runtime never resumes a prior child session for a new step, so a
context-limit rejection or a compaction cannot poison a later step.

### Resume and idempotency

On startup and on every tick, read `state.json` and reconcile: a `dispatched` step whose mailbox
file exists from its current child becomes `returned`; a step with no such file past its bound is
retried once. A run
resumes from the first non-terminal step. A repeated tick, process restart, or plugin restart must
produce the same next transition for equal inputs, so every transition is a deterministic function
of the run directory (`state.json`, mailbox, `control`, answer files) and `now`. Every deadline is
persisted in `state.json` — a step's bound as its dispatch time plus bound, a pending backoff as its
`backoffUntil` — so two ticks over equal inputs under the same `now` produce the same transition.
Never re-run a `done` step.

### Completion records an outcome, not an idle turn

Every completed run writes a terminal outcome: `run.result` in `state.json` and one `log.jsonl`
record naming each work item's final state (`finished`, `audited`, `skipped`, or `failed`), so an
operator can tell whether the loop finished the work or merely stopped.

### Operator stop and wind-down

An operator `stop` settles the in-flight step: the runtime marks that step's child abandoned and does
not advance when the child later returns. A wind-down writes `checkpoint/<step-id>.json` recording
the step id, the work item, the repo HEAD commit, the `git status --porcelain` output, and every
changed path, and leaves the working tree untouched. The checkpoint preserves the abandoned step's
partial work; `stop` is terminal for that step, so the runtime never re-dispatches it.

**Out of scope:** a ticker that keeps dispatching while the OpenCode server is stopped; the plugin process hosts the tick, so a run resumes at the next server start from `state.json`.

## Acceptance

- `harness-plugins/opencode_v2/macro-loop/` exists with the sibling layout and a `package.json`
  carrying `exports`, `files`, `bin["macro"]`, the test/typecheck scripts, and the
  `@opencode/plugin` and `@opencode/client` dependencies; the workspace `package.json` lists it in
  `workspaces` and its scripts; `bun.lock` is refreshed so `bun install --frozen-lockfile` succeeds;
  `make plugin-test` runs it; and the workspace `README.md` `## Plugins` table carries a row.
- `make lint` never scans run state: the `Makefile` `EXCLUDE` list carries the `.macro-loop` prune
  beside `.agent_spinner` and `.git_auto_review`, and a malformed `.macro-loop/<run-id>/state.json`
  and a `.md` file left inside a run directory are excluded from `MD_FILES`, `JSON_FILES`, and
  `SH_FILES`, so `make lint` passes; the runtime writes `.macro-loop/.gitignore` containing `*`, and
  `git check-ignore .macro-loop/<run-id>/state.json` reports it ignored so run state never enters a
  `commit` step.
- The harness suite's state-machine test over a fixture run directory advances a step `pending ->
  dispatched -> returned -> verified -> done` from a mailbox file written by the step's current child
  with its `session` id, recording each transition in `state.json` and `log.jsonl`; it fails against a
  runtime that advances on a dispatch call, or accepts a return from another session.
- The harness suite's atomic-write test injects a failure into the `state.json` write path
  mid-transition and asserts the pre-transition `state.json` stays byte-identical and fully
  readable, so a resume reads the pre-transition state rather than a truncated or partial file.
- A resume test kills the runtime after a `dispatched` step, restarts it on the same run directory,
  and asserts the run resumes at that step without re-running any `done` step and without
  duplicating a dispatch.
- A lost-child test leaves a `dispatched` step with no mailbox file past its bound and asserts one
  re-dispatch and then a `failed` terminal, never an infinite retry; the same test runs a step whose
  spec node sets `bound` to a value other than the default and asserts the run expires at the spec
  value rather than at 30 minutes.
- The harness suite's verification-mapping test asserts a `status: "ok"` return advances `returned ->
  verified -> done`, and a `status: "failed"` return never reaches `done` but follows the error
  policy.
- The harness suite's fresh-session test asserts each dispatch creates a new session with the run's
  configured agent and a prompt carrying that step's `verb`, `skill`, `args`, the work item, the
  absolute `<run>/mailbox/<step-id>.json` path, the return contract, and the `select`/`commit`
  instructions, and that no dispatch prompts an earlier step's session; the runtime persists a
  child's session id to interrupt that step past its bound and to reject a return whose `session` is
  not the current child's. A non-child test asserts an `ask` step parks with the node's question and
  dispatches no child, and a `checkpoint` step writes `checkpoint/<step-id>.json` and advances
  without a child.
- A start-run test asserts `startRun` writes `spec.json` with the AST and source hash and
  `state.json` with the run id, the child agent, `run.startedAt`, `origin.sessionID`, and the budget
  copy (`reminder_minutes` from the spec and `budget.wallclockOrigin` equal to `run.startedAt`).
- A work-set test asserts `startRun` resolves a `foreach` selector once and records `run.workSet` and
  the expanded step-instance sequence in `state.json`; a `foreach` walk test over a fixture task tree
  dispatches one child per work item and records each under its own `@t<n>` step id.
- A repeat test drives a `repeat { … } until audit_stamped` to a second round and asserts round two
  dispatches a fresh child under a new `@r2` step id with its own `mailbox/<step-id>.json`, that a
  round-one `done` instance never blocks round two, and that the loop stops advancing once `until`
  holds or the `max_rounds` bound applies the repeat's `on_unmet` policy.
- An inbox-route test parks a step on a `question` return and asserts the tick prompts
  `origin.sessionID` with the question (or, when that id is null or the session is gone, logs the
  failed route and leaves the question file); an answer-intake test writes a matching `answer.json`
  and asserts the step record gains `answered: true`, an answer event record (ids and timestamp, no
  answer text) is logged, `run.status` returns to `running`, the step is re-dispatched once with the
  answer in its brief, and the stale question return is not re-read so the run advances on the new
  child's return, while a late return written by the prior child's session is ignored; an answer with
  a different id is rejected and the run stays parked.
- A compaction-survival test drives a step whose child return arrives after a simulated compaction
  event and asserts the run advances from the mailbox file rather than from the child's transcript.
- The tick is single-flight and idempotent: a tick invoked while the prior tick is still running
  returns without dispatching, and two consecutive ticks over an unchanged state produce the same
  next transition and dispatch no second child for a step already `dispatched`. A setup/cleanup/setup
  cycle leaves one `macro_tick` ticker and one `macro` RPC surface.
- A completion-outcome test asserts a finished run writes `run.result` and one per-item outcome to
  `log.jsonl`, and fails against a run that only ends on an idle turn.
- An operator-stop test stops a run with a step in flight and asserts the run does not advance when
  that child later writes its mailbox file.
- A wind-down test stops a run mid-step with uncommitted changes in the working tree, asserts
  `checkpoint/<step-id>.json` records the HEAD commit, the porcelain status, and the changed paths,
  that the working tree is unchanged, and that the step stays `abandoned` with no re-dispatch on a
  later tick.
