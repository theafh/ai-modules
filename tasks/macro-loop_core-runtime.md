---
description: "macro-loop core: a durable, session-independent runtime that drives one fresh agent session per macro step, checkpoints to disk, and resumes after a crash, restart, or compaction."
scope: harness-plugins/opencode_v2
created: 2026-11-29T22:34:57Z
updated: 2026-11-29T22:34:57Z
status: open
reported-by: Andreas Hoffmann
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
session store shows 3 jobs stuck at `status running` with empty error and recovery columns, 37
`subagent` calls rejected before any child existed (`agent: Missing key`), 63 provider circuit-open
drain failures, and 3 failed compactions. The existing skills run a loop *inside* one session
(`agent_spinner`, `git_auto_review`, `task_auto_check`); none is a durable external program.

The harness already exposes the one durable, session-independent primitive this runtime needs:
`automation.create` with a **stateful Code Mode `code` action** that persists JSON `state` across
runs, stops with `done: true`, and starts a child with `send: { prompt, to: { subagent } }`. The
`automation` table is empty today, so this is greenfield. The package follows the sibling plugin
layout under `harness-plugins/opencode_v2/` and the repo's Harness plugin packages rules
(`make plugin-test`, `bun test`, `tsc --noEmit`).

Read with the language and interface tasks: [the macro language and parser](macro-loop_language-and-parser.md),
[the error and retry policy](macro-loop_error-policy-and-backoff.md), [the operator inbox](macro-loop_operator-inbox.md),
and [the control surface](macro-loop_control-cli.md). The loop contracts the runtime drives are
[the autonomous implement loop](task-family_autonomous-implement-loop.md) and the compaction
policy in [smart compaction](plugin_smart-compacting.md).

## Approach

Build the package at `harness-plugins/opencode_v2/macro-loop/` with the sibling layout: a root
`index.ts` default-exporting `./src/index.js`, `src/` for the runtime and domain modules, `test/`,
`README.md`, `tsconfig.json`, and a `package.json` with `name: "macro-loop"`, `version: 1.0.0`,
`"type": "module"`, `exports`, `files`, `scripts.test: "bun test"`, `scripts.typecheck: "tsc --noEmit"`,
and `dependencies["@opencode/plugin"]` at the sibling version. Register it in the workspace
`harness-plugins/opencode_v2/package.json` (`workspaces`, `scripts.test`, `scripts.typecheck`), add
its row to the workspace `README.md` `## Plugins` table, and refresh `bun.lock` so
`bun install --frozen-lockfile` succeeds.

### Run directory

One directory per run at `.macro-loop/<run-id>/` in the project root, git-ignored by the runtime's
own `.gitignore`:

- `spec.json` — the parsed macro AST (from the language task) plus the source hash.
- `state.json` — the run state machine: `run.status`, `cursor`, per-step records, counters, and the
  budget consumed so far. Written atomically (temp file then rename) after every transition.
- `mailbox/<step-id>.json` — the return a child session writes as its last act.
- `inbox/` — operator questions and answers (owned by the inbox task).
- `log.jsonl` — an append-only event log: every dispatch, return, transition, retry, and stop.
- `control` — an optional control file the CLI writes (`pause`, `stop`) for a running tick to read.

### Step state machine

Each step moves through `pending -> dispatched -> returned -> verified -> done`, with `failed` and
`skipped` as terminals. A step record carries the step id, the work item, the prompt hash, the
dispatch time, the child session id when known, the attempt count, its bound (default 30 minutes,
overridable per spec), and the return path. The runtime advances only on evidence: a `dispatched`
step with a readable `mailbox/<step-id>.json` is `returned`; a `dispatched` step past its bound with
no return is re-dispatched once and then `failed`. State is reconciled from the mailbox on every
tick, never assumed from a prior tick. `run.status` is one of `running`, `paused`,
`awaiting_operator`, `stopped`, `failed`, or `done`.

### Tick engine

Implement the tick as a stateful `automation` code action (the recommended, lowest-risk path):
`input.state` carries the run directory and cursor, the action reads `state.json` and the mailbox,
decides the next transition, and returns `{ state, done?, send? }`. `send` starts the next fresh
child with the step prompt; `done: true` ends the run. The interval is short (for example 30s) and
the action is idempotent, so a tick that overlaps a still-running child changes nothing. The runtime
exposes `startRun(specPath, repo)` as the single owner of the `automation.create` call: it creates
the stateful code action with an `every 30s` trigger and records the automation id in `state.json`.
The control CLI's `run` calls `startRun`; no other command creates an automation.

### Fresh-session driver

Every step is a brand-new child session. The prompt is rendered from the step's template, the work
item, and a fixed return contract that tells the child to write `mailbox/<step-id>.json` with
`{step, status, summary, artifacts, question?}` and then stop. The runtime never resumes a prior
child session for a new step: a context-limit rejection or a compaction cannot poison a later step,
because no step depends on another step's transcript.

### Resume and idempotency

On startup and on every tick, read `state.json`, then reconcile: a `dispatched` step whose mailbox
file exists becomes `returned`; a step with no mailbox file past its bound is retried once. A run
resumes from the first non-terminal step. A repeated tick, a process restart, or a resumed
automation must produce the same next transition, so every transition is a pure function of
`state.json` plus the mailbox. Never re-run a `done` step.

### Completion records an outcome, not an idle turn

Every completed run writes a terminal outcome: `run.result` in `state.json` and one `log.jsonl`
record naming each work item's final state (`finished`, `audited`, `skipped`, or `failed`). This is
required because the session store shows every sampled loop root ending on `last_type idle` with no
task-outcome record, so an operator cannot tell from the transcript whether the loop finished the
work or merely stopped talking.

### Operator stop and wind-down

An operator `stop` settles the in-flight step: the runtime marks that step's child abandoned and does
not advance when the child later returns, because the store shows an operator stop at 07:35 followed
by an in-flight child completing at 07:51 and advancing the next task. A wind-down checkpoints the
in-flight work into the run directory so a partial build is resumed rather than discarded, because
the store shows a wind-down that reverted a just-started partial build and threw the work away.

**Out of scope:** an SDK driver that creates and awaits one session per step. The runtime uses the
automation code action, the one durable primitive the harness exposes; a session-create/await driver
is a rejection, not a deferral.

## Acceptance

- `harness-plugins/opencode_v2/macro-loop/` exists with the sibling layout and a `package.json`
  carrying `exports`, `files`, `scripts.test`, `scripts.typecheck`, and the `@opencode/plugin`
  dependency; the workspace `package.json` lists `macro-loop` in `workspaces`, `scripts.test`, and
  `scripts.typecheck`; `bun.lock` is refreshed so `bun install --frozen-lockfile` succeeds; and
  `make plugin-test` runs its test and typecheck scripts.
- A state-machine test over a fixture run directory advances a step `pending -> dispatched ->
  returned -> verified -> done` from a mailbox file and writes each transition atomically to
  `state.json` and `log.jsonl`; the test fails against a runtime that advances on a dispatch call
  instead of on a mailbox return.
- A resume test kills the runtime after a `dispatched` step, restarts it on the same run directory,
  and asserts the run resumes at that step without re-running any `done` step and without
  duplicating a dispatch.
- A lost-child test leaves a `dispatched` step with no mailbox file past its bound and asserts one
  re-dispatch and then a `failed` terminal, never an infinite retry.
- A fresh-session test asserts every step's prompt is rendered for a new child and no step reuses a
  prior step's session id.
- A compaction-survival test drives a step whose child return arrives after a simulated compaction
  event and asserts the run advances from the mailbox file rather than from the child's transcript.
- The `automation` code action is idempotent: two consecutive ticks over an unchanged state produce
  the same next transition and dispatch no second child for a step already `dispatched`.
- A completion-outcome test asserts a finished run writes `run.result` and one per-item outcome to
  `log.jsonl`, and fails against a run that only ends on an idle turn.
- An operator-stop test stops a run with a step in flight and asserts the run does not advance when
  that child later writes its mailbox file.
- A wind-down test checkpoints a partial step and asserts a resume continues it rather than
  discarding it.
