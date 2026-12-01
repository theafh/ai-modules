---
description: "Register agent-callable `macro_*` tools in the macro-loop plugin so an agent lists macros, reports a run's state, creates a macro, and drives or answers a run without the operator typing commands."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-01T08:59:45Z
updated: 2026-12-01T15:26:26Z
status: implemented
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: true
---

# macro-loop OpenCode tool surface

## Goal

Register an agent-callable tool surface on the macro-loop plugin, so a user can say "show me all
macros", "what is the state of the running macro x", "create a new macro for the backlog", or "update
that macro", and the agent answers by calling a tool instead of the operator typing a slash command.
Each tool returns the same text the `/macro` command and the CLI produce for the same operation.

## Context

This task builds on [the operator command surface](archive/macro-loop_opencode-command-surface.md), which is
this task's build prerequisite and ships first: it adds the shared `src/command.ts` and `src/macros.ts`
operations modules and the one-identifier resolution rule (a macro name resolves to
`<repo>/.opencode/macros/<name>.macro`, then `~/.config/opencode/macros/<name>.macro`, then the
package's `specs/<name>.macro`, with a path reference bypassing resolution). Read it before starting,
because the tools add a registration layer over those operations rather than a second implementation.

The plugin's server part is `harness-plugins/opencode_v2/macro-loop/src/index.ts`; its `Plugin.define`
setup builds one `createService` instance and already registers the `macro` RPC and the 30-second
tick. `src/service.ts` carries the run verbs and `src/snapshot.ts` renders the snapshot text.

The OpenCode plugin API this targets is the promise `Context` exported by `@opencode/plugin`,
pinned at `2.2.5` in `package.json`. Registration goes through `ctx.tool.transform`; the tool's
descriptor, its input-schema type, and its `execute` result type all come from the `Tool` types that
package exports, so the implementer types against the installed declarations rather than a
hand-copied shape. Treat the tool editor's add method as a fact to confirm against those
declarations before relying on it: in this repo `ctx.command.transform`'s editor has `add`
(the `editor.add({` line inside the `context.command.transform` callback of
`harness-plugins/opencode_v2/slash-skill-autocomplete/server.ts`), while the one existing
`ctx.tool.transform` call only uses `editor.get`/`editor.update` (the
`await ctx.tool.transform((editor) => {` line and the `editor.update("subagent"` call in
`harness-plugins/opencode_v2/request-concurrency-queue/src/index.ts`), so the tool editor's `add`
is unverified here and recorded as a verification gap per the charter's Intentional Constraints;
`make plugin-test`'s `bun install` supplies the types to confirm it against. Tool names are
namespaced with the `macro_` prefix so they cannot collide with another plugin's tool.

## Approach

Add `src/tool.ts` beside `src/command.ts`. It defines the tools in the table below, each a thin wrapper that
parses its typed input, calls the same operations function the command calls, and returns the text as
tool content. It holds no session access, so `test/tool.test.ts` drives it over a fake service and a
temporary repo.

Tool set, covering the authoring and run questions a user asks in prose:

```text
macro_specs    {}                    list repo, user, and shipped macros with their origin
macro_show     { macro }             print the macro source
macro_create   { name, from?, scope? }  scaffold a macro into the user store or the repo store
macro_run      { macro, agent }      start a run and return its id
macro_status   { run? }              report one run's snapshot, or the latest
macro_runs     {}                    list runs with status and next step
macro_logs     { run, tail? }        return the run's log tail
macro_stop     { run }               write the stop control
macro_answer   { run, step, text }   answer a parked question
```

Updating a macro stays the agent's own file editing, guided by `macro_show`: a tool that rewrites a
spec would duplicate the edit tools the agent already has, so the tool surface exposes reading and
creating and lets the agent edit.

Wire the tools in `setup` through `ctx.tool.transform`, reusing the `createService` instance and the
operations module, and return the registration's dispose from the existing cleanup beside the command,
the RPC registration, and the tick timer. A tool that fails returns its actionable message as tool
content rather than throwing, so the agent reads "no macro named x" instead of a failed call.

**Out of scope:** a tool that edits a macro's source, since the agent's own edit tools already do that
once `macro_show` names the file; and `macro_pause` and `macro_resume` tools, since the table's run
tools already start, observe, stop, and answer a run, while pausing and resuming stay with the `/macro`
command.

## Acceptance

- `test/tool.test.ts` passes over a fake service and a temporary repo and proves each tool's happy
  path: `macro_specs` lists a repo, a user, and a shipped macro with their origins, `macro_show`
  returns the source, `macro_create` writes `<name>.macro` into the temporary user store, writes into
  the temporary repo's `.opencode/macros/` when `scope` is `project`, and refuses an existing path,
  `macro_run` returns the run id, `macro_status` returns the shared snapshot text for a named run and
  for the latest, `macro_runs` lists a run, `macro_logs` returns its tail, `macro_stop` writes the
  control file, and `macro_answer` passes its text through.
- The same suite proves each failure path returns its actionable message as content without throwing:
  an unknown macro name, an unknown run, `macro_create` over an existing file, and `macro_answer` for
  a step with no open question.
- A parity test in the same suite drives each tool and the `/macro` command's matching operation over
  the same fake service and temporary store, resetting the store and fake-service state to an
  identical fixture before each tool/command pair so a mutating tool's writes never reach the command
  run, and asserts the tool's returned text equals the command's response text for that operation, so
  no tool formats its own output; `macro_status` and `macro_runs`
  return the snapshot text the command renders and `macro_logs` returns the same log lines the command
  prints.
- The setup/cleanup test in `test/ticker.test.ts` extends its fake context with `tool.transform` and
  asserts every `macro_*` tool is registered once, disposed on cleanup, and registered again on a
  second setup.
- The package README's `## Commands` section gains a tool table naming each tool, its input, and the
  question it answers, states both store locations and the resolution order, and states that tool
  output matches the command text for the same operation.
