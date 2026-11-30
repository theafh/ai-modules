---
description: "macro-loop control surface: a `macro` CLI and plugin RPC (run, status, resume, pause, stop, answer, list, logs) that reads and controls a run directory without being inside the run's session."
scope: harness-plugins/opencode_v2
created: 2026-11-29T22:34:57Z
updated: 2026-11-29T22:34:57Z
status: open
reported-by: Andreas Hoffmann
---

# macro-loop control surface (CLI and RPC)

## Goal

Deliver the interface to `macro-loop`: a `macro` command-line program and a plugin RPC surface that
start a run, report its state, and control it (`resume`, `pause`, `stop`, `answer`) from any session
or terminal, reading only the run directory. The control surface is how the operator drives and
directs a loop "outside a single session": a run is a directory the operator can inspect and steer,
not a conversation that must stay open.

## Context

The runtime owns the run directory and the tick ([the core runtime](macro-loop_core-runtime.md)); the
question flow is [the operator inbox](macro-loop_operator-inbox.md); the verbs are
[the macro language](macro-loop_language-and-parser.md). The sibling plugin
`request-concurrency-queue` is the precedent for a plugin RPC surface: it registers `statusRpc` with
`ctx.rpc.register` and serves `status`, `config`, and `save` through it. The control CLI must work
even when the run's original session is gone. Every command except `run` reads `state.json` and the
mailbox directly and never assumes a live session; `run` calls the runtime's `startRun` to create the
run directory and the stateful automation, and it too does not depend on a live session.

## Approach

### Commands

```text
macro run <spec> [--repo DIR] [--dry-run]   parse, init .macro-loop/<run-id>/, start the tick; print run id
macro status [<run>]             status, cursor, budget left, current step, open questions
macro list                       list runs with status and next step
macro resume <run>               resume a paused or awaiting run
macro pause <run>                pause dispatch after the current step
macro stop <run>                 stop at the next clean boundary
macro answer <run> <step> TEXT   record an answer to a parked question
macro logs <run> [--tail N]      print the event log
```

`run --dry-run` parses and validates the spec, resolves each selector against the repo, prints the
resolved plan, and creates no run directory, so an operator can check a spec before starting it.

### State and control files

`status` reads `state.json` and renders: run status, the step cursor, the budget consumed against
the budget total, the current step and its attempt count, and every open question with its id. It
exits non-zero when the run is `failed` or `stopped`, and zero otherwise, so a script can branch on
it. `pause`, `stop`, and `answer` write the control file or the inbox file the runtime reads on its
next tick; they never mutate `state.json` directly, so the runtime stays the single writer of run
state.

### RPC surface

Register a `macro` RPC through `ctx.rpc.register` (the sibling's pattern) so a TUI or desktop client
can call `status`, `list`, and the control verbs without shelling out. The RPC and the CLI share one
implementation module so they cannot drift.

## Acceptance

- `macro run` on a valid spec creates `.macro-loop/<run-id>/` with `spec.json`, `state.json`, and
  `log.jsonl`, starts the tick, and prints the run id; on an invalid spec it exits non-zero with the
  parser's line-numbered error and creates no run directory.
- `macro status` on a fixture run prints the cursor, the budget consumed, the current step, and each
  open question, and exits non-zero for a `failed` or `stopped` run and zero otherwise.
- `macro pause` and `macro stop` write the control file and cause the next tick to stop dispatching;
  a test asserts `state.json` is unchanged by the CLI call itself.
- `macro answer` records an answer file that the next tick consumes and resumes the run.
- `macro list` lists every run directory with its status and next step.
- The RPC surface and the CLI return identical status for the same run directory, proven by a test
  that calls both and compares their structured output.
