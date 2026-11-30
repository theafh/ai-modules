---
description: "macro-loop control surface: a `macro` CLI and plugin RPC (run, status, resume, pause, stop, answer, list, logs) that reads and controls a run directory without being inside the run's session."
scope: harness-plugins/opencode_v2
created: 2026-11-29T22:34:57Z
updated: 2026-11-30T16:00:00Z
status: implemented
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: true
---

# macro-loop control surface (CLI and RPC)

## Goal

Deliver the interface to `macro-loop`: a `macro` command-line program and a plugin RPC surface that
start a run, report its state, and control it (`resume`, `pause`, `stop`, `answer`) from any session
or terminal, reading only the run directory. The control surface is how the operator drives and
directs a loop "outside a single session": a run is a directory the operator can inspect and steer,
not a conversation that must stay open.

## Context

The runtime owns the run directory and the tick ([the core runtime](archive/macro-loop_core-runtime.md)); the
question flow is [the operator inbox](macro-loop_operator-inbox.md); the language and the selector
resolver are [the macro language](macro-loop_language-and-parser.md). The sibling plugin
`request-concurrency-queue` is the precedent for a plugin RPC surface: it registers `statusRpc` with
`ctx.rpc.register` and serves `status`, `config`, and `save` through it. The control CLI must work
even when the run's original session is gone. Every command except `run` and `resume` reads the run's
state, mailbox, inbox, and log files directly and never assumes a live session; `run` reaches the
runtime's `startRun` and `resume` reaches the runtime's re-registration through the plugin RPC, so
both require a running OpenCode server and neither depends on the run's original session either.

[The test harness](macro-loop_test-harness.md) is the single owner of every `test/*.test.ts` file:
this task writes no test file, and each Acceptance item below names a behaviour that the harness's
`test/cli.test.ts` proves.

## Approach

### CLI entry and install

The package declares a `bin` entry `macro` → `./bin/macro.ts`, and `bin/macro.ts` starts with
`#!/usr/bin/env bun` and hands off to `src/cli.ts`. `make deploy` copies the plugin package into the
OpenCode global plugin directory without linking an executable, so the package README documents
`bun link`, run once in `harness-plugins/opencode_v2/macro-loop/`, as the install step that puts
`macro` on PATH. The CLI then runs from any directory, and every command resolves its run root once
by the rule in **Run selection and run root** (`--repo`, else the git toplevel of the cwd, else the
cwd), never from the package location. The `bin` field and the
`@opencode/client` dependency are package-manifest entries the core-runtime scaffold supplies; this
task adds `bin/macro.ts`, `src/cli.ts`, and the shared module.

### Commands

```text
macro run <spec> --agent NAME [--repo DIR] [--server URL] [--dry-run]   parse, init .macro-loop/<run-id>/, start the tick; print the run id
macro status [<run>] [--repo DIR] [--json]               status, cursor, budget, current step and attempts, open questions
macro list [--repo DIR] [--json]                         every run with its status and next step
macro resume <run> [--repo DIR] [--server URL]           resume a paused run
macro pause <run> [--repo DIR]                           pause dispatch after the current step
macro stop <run> [--repo DIR]                            abandon the in-flight step at once
macro answer <run> <step> TEXT [--repo DIR]              record an answer to a parked question
macro logs <run> [--repo DIR] [--tail N]                 print the event log (default: last 50 lines)
```

### `run` and the tick

`run` is one method of the `macro` RPC surface and the only path to `startRun(specPath, repo,
agent, originSessionID)`. The CLI process calls the registered method over `@opencode/client`, the client half of the
sibling's `ctx.rpc.register` pattern, rather than importing the runtime, because the tick lives in
the plugin server process: a CLI that called `startRun` in its own process would write the run
directory and exit with nothing ticking it. The client connects to the OpenCode server URL resolved
from `--server URL` when given, otherwise from the OpenCode background-service record
(`opencode service status`, falling back to the service record's `url` field via
`@opencode/client`'s `Service.discover()`), and the no-server
branch is exercised by pointing `--server` at a closed endpoint. The core-runtime package spec gains
`@opencode/client` in
its dependencies and the `bin` field, so the scaffold and this task agree on the manifest. The CLI
supplies the child agent as `--agent NAME`, required on `run` and passed as `startRun`'s third
argument, and passes its own `OPENCODE_SESSION_ID` as the fourth (`originSessionID`); the runtime
resolves the agent with `ctx.agent.get` before the first dispatch and records the origin session id
for the inbox route. When no server answers, `run` exits non-zero naming the running-server
requirement.

`run --dry-run` runs entirely in the CLI process: it imports the parser and
`src/language/selector.ts`, parses and validates the spec, resolves each selector against the repo,
prints the resolved plan, and creates no run directory, contacting no server, so an operator can
check a spec before starting it. `--agent NAME` is required on `run` in both modes, so the printed
plan names the agent the run would use.

### Selector expansion

The selector resolver lives with the macro language in `src/language/selector.ts`, which resolves a
`{kind, args}` selector to its work set; both `run --dry-run` and the runtime tick call it, so the
printed plan and the run's work set come from one implementation. The language task gains the
resolver beside its selector parser.

### Run selection and run root

The run root is resolved once and every command uses it: `--repo DIR` when given, otherwise the git
toplevel of the caller's cwd (falling back to the cwd outside a repo), with the run directory at
`<root>/.macro-loop/`. A bare `status` names the run whose `state.json` carries the latest
`run.startedAt`.
`<run>` is the exact run id or an unambiguous id prefix: a prefix matching no run or more than one
run exits non-zero naming the candidates, and a run outside the resolved root is not found.
`status` exits non-zero for a `failed` or `stopped` run and zero otherwise, so a script can branch on
it.

### State, control, and inbox files

`status` renders from `state.json`: run status, the step cursor, the budget consumed against the
budget total, the current step and its attempt count, and every open question with its id. `--json`
on `status` and `list` prints the shared module's snapshot as one JSON object; the text rendering is
produced from that same snapshot.

The control file is one file, `<run>/control`, holding a single verb as
`{"verb": "pause"|"stop"|"resume", "at": <ISO-8601>}`. The tick reads it, applies the transition,
and deletes it, so a verb is consumed once and never re-read on a later tick; the transition table
(`pause`→`paused`, `stop`→`stopped`, `resume`→`running`) and its reader are a core-runtime edit.
`pause`, `stop`, and `resume` write that file and nothing else in the run directory; they never
mutate `state.json`, so the runtime stays the single writer of run state. `answer` writes
`inbox/<step-id>.answer.json` with
`{id, answer, by, at}`, where `by` is the operating-system user name (`os.userInfo().username`), and
the inbox consumes an answer only for the question with the same id.

A run whose `state.json` says `paused` is not re-registered by the plugin at setup (setup
re-registers `running` and `awaiting_operator` runs), so `resume` also calls the `macro` RPC
`resume` method over the same server-URL resolution as `run`, which re-registers the run with the
ticker before the tick reads the control file. Without that call a `resume` written after a server
restart would sit in a control file no tick reads. `answer` stays a direct file write: the run it
targets is `awaiting_operator`, which setup already re-registers, so the answer file is consumed on
the next tick even when the write happens while no server is running.

`pause` takes effect at the next dispatch boundary: the in-flight step returns, the tick records
`paused`, and no new step dispatches. `stop` abandons the in-flight step at once, per
[the error policy](macro-loop_error-policy-and-backoff.md) table row "Operator stop or interrupt |
abandon the in-flight child; do not advance when it later returns; preserve its partial work".
`resume` applies to a `paused` run only; an `awaiting_operator` run resumes only through `answer`,
because an unanswered question holds the run and the runtime never falls back to a default answer on
its own.

`logs` reads `log.jsonl`; `--tail N` prints the last N lines and defaults to 50.

### RPC surface

Register the `macro` RPC through `ctx.rpc.register` (the sibling's pattern) with the methods `run`,
`status`, `list`, `pause`, `stop`, `resume`, `answer`, and `logs`, so a TUI or desktop client can
drive the same operations without shelling out. The RPC and the CLI call one shared implementation
module in `src/`, so the snapshot a client receives and the snapshot the CLI renders cannot drift.

## Acceptance

- After `bun link`, `macro` runs from a directory outside the package: `macro --help` prints the
  command list and `macro status` resolves its run root from that directory, proven by the harness
  invoking the linked bin from a temp cwd; the package README documents the `bun link` install step.
- `macro run` on a valid spec creates `.macro-loop/<run-id>/` with `spec.json`, `state.json`, and
  `log.jsonl`, prints the run id, and starts the tick in the plugin server process; on an invalid
  spec it exits non-zero with the parser's line-numbered error and creates no run directory.
- `macro run` requires `--agent NAME` and passes it to `startRun`; a missing `--agent` exits non-zero
  with usage, and no server answering exits non-zero naming the running-server requirement. `run`
  connects to the server URL from `--server URL` when given and otherwise from the OpenCode
  background-service record; the no-server branch is proven by pointing `--server` at a closed
  endpoint. With `OPENCODE_SESSION_ID` set in the CLI environment, `state.json` records it as
  `origin.sessionID`; with the variable unset the field is null, proven by `cli.test.ts` reading
  `state.json` after a `run` against the fixture.
- `macro status` on a fixture run prints the run status, the cursor, the budget consumed and the
  budget total, the current step with its attempt count, and each open question with its id, and
  exits non-zero for a `failed` or `stopped` run and zero otherwise.
- A bare `macro status` names the most recently started run; `<run>` accepts an exact id and an
  unambiguous prefix; an ambiguous or unknown prefix exits non-zero naming the candidates; `status`
  and `list` find the root from a subdirectory cwd and from `--repo DIR`.
- `macro list` lists every run under the resolved root with its status and next step, and
  `list --json` prints the shared module's snapshot.
- `macro pause` writes one `control` file, the next tick deletes it and records `paused`, and the
  in-flight step finishes; `state.json` is byte-identical immediately after the CLI call.
- `macro stop` abandons the in-flight step at once: the step is recorded `abandoned`, a later return
  from its child does not advance the run, and the `control` file is consumed and deleted.
- `macro resume` moves a `paused` run back to `running` and dispatches the next step; it refuses an
  `awaiting_operator` run with a non-zero exit naming `answer`, and an `awaiting_operator` run
  resumes only through `macro answer`. After a plugin restart, `macro resume` on a `paused` run
  re-registers it through the RPC `resume` method, so the tick consumes the control file and the run
  leaves `paused` instead of stalling.
- `macro answer` writes `inbox/<step-id>.answer.json` with `{id, answer, by, at}`, `by` set to the OS
  user name, and the next tick consumes the matching answer and resumes from the asking step.
- `macro logs` prints `log.jsonl`; `--tail N` limits the output to N lines and defaults to 50.
- `macro run --dry-run` runs in the CLI process with no server contact, prints the resolved plan
  from the language resolver, and creates no `.macro-loop/`; the printed work set equals the tick's
  expansion of the same spec and repo.
- The RPC surface and the CLI agree for every method — `run`, `status`, `list`, `pause`, `stop`,
  `resume`, `answer`, `logs`: `status` and `list` are proven by comparing the shared module's
  structured snapshot from the RPC call with the CLI's `--json` output for the same run directory,
  and the remaining methods are proven by driving each surface against the same fixture repo and spec
  (`run`) or the same fixture run directory (the rest) and asserting the same observable effect
  behind: `run` creates the run directory with `spec.json` and `log.jsonl`; `pause`, `stop`, and
  `resume` leave the same `control` file; `answer` leaves the same `inbox/<step-id>.answer.json`;
  `logs` prints the same `log.jsonl` tail.
- This task writes no test file: the test harness owns `test/cli.test.ts`, and that suite proves
  status, pause, stop, answer, list, resume, logs, `run --dry-run`, and RPC/CLI parity.
