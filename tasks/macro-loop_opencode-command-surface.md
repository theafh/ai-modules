---
description: "Register a `/macro` slash command in the macro-loop plugin so an operator authors, runs, inspects, and controls job-type macros from inside an OpenCode session, each macro stored once for the user."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-01T08:19:16Z
updated: 2026-12-01T10:07:23Z
status: open
reported-by: Andreas Hoffmann
---

# macro-loop OpenCode command surface

## Goal

Ship a `/macro` slash command registered by the macro-loop plugin's server part, so an operator covers
the whole macro lifecycle from inside an OpenCode session instead of leaving it for a terminal: author
a macro (create, read, validate, list, update), start a run, and inspect or control it. A macro is a
**job type** stored once for the user and available in every repository, while a macro that belongs to
one repository lives in that repository's `.opencode/macros/` and ships with it. Deterministic verbs
answer in the
invoking session with the text the CLI prints for the same operation; the one authoring verb that needs
an editor hands the work to the agent in that same session.

## Context

The plugin's server part is `harness-plugins/opencode_v2/macro-loop/src/index.ts`; its `Plugin.define`
setup registers the `macro` RPC and the 30-second tick and builds one `createService` instance.
`src/service.ts` already carries every run verb the command needs (`run`, `status`, `list`, `resume`,
`pause`, `stop`, `answer`, `logs`), `src/snapshot.ts` renders the snapshot the CLI prints, and the
language module already exposes the authoring primitives: `parse` throws a line-numbered
`MacroParseError`, `validate` returns the error list, and `render` round-trips an AST.

The archived [macro-loop control surface](archive/macro-loop_control-cli.md) owns the shipped CLI and
RPC design: the two surfaces call one shared implementation, and the command inherits that parity by
calling the same service instead of adding a new code path.

The macro stores live in OpenCode's own configuration trees, whose layout the wiki's
**Configuration tree** section records: the global tree is `~/.config/opencode/` and the project tree
is `.opencode/`, each holding the plural subdirectories, so the user store is
`~/.config/opencode/macros/` and the project store is `<repo>/.opencode/macros/`. The package's
`specs/` directory stays the shipped, read-only default set. A repo-stored macro's execution scope,
meaning it runs only against the repository that owns it, is owned by
[the run-scope task](macro-loop_macro-run-scope.md), which `run` inherits at run creation.

The OpenCode plugin API this targets is the promise `Context` exported by `@opencode/plugin`:
`ctx.command.transform((editor) => editor.add({ name, description, execute }))` registers a command
and returns a disposable registration, `CommandInvocation` carries the invoking `sessionID`,
`prompt`, and `delivery`, `ctx.session.synthetic({ sessionID, text })` posts a message into a session
without a model turn, and `ctx.session.prompt({ sessionID, text })` starts one. No shipped skill is
named `macro`, so the command name is free.

## Approach

Add `src/macros.ts` and `src/command.ts` as pure modules. `src/macros.ts` owns the three tiers: it
takes the store roots as arguments, resolves a reference, lists macros with their origin, reads one, and
creates one.
`src/command.ts` parses `/macro <verb> [args]`, calls the store or the service, and returns a response
carrying the text and the delivery kind (`synthetic` for a deterministic answer, `prompt` for delegated
authoring). Both take their roots and service as inputs, so `test/command.test.ts` drives them over a
temporary store and a fake service.

**One identifier, three tiers.** A macro reference is either a path (it contains `/` or ends with
`.macro`) or a macro name. A name resolves to `<repo>/.opencode/macros/<name>.macro` first, to
`~/.config/opencode/macros/<name>.macro` second, and to the package's `specs/<name>.macro` third, so
the most specific store wins: a repo macro shadows the user macro and the shipped default of the same
name, and a user macro shadows the shipped default. A job-type macro lives once in the user store and
runs in any repository; a macro that belongs to one repository lives in that repository's
`.opencode/macros/` and is committed with it. `new` writes `<name>.macro` into the user store by
default and into `<repo>/.opencode/macros/` with `--local`, with the same name in its `macro <name>`
line, so the file name and the declared name never diverge through this command.

Both store roots come from `deps` like the clock and spawner do, defaulting to
`~/.config/opencode/macros` and `<repo>/.opencode/macros`; tests inject temporary roots, so no test
touches the real stores.

Wire the command in `setup` through `ctx.command.transform`, reusing the `createService` instance the
plugin already builds, and deliver each response by its kind: `ctx.session.synthetic` for a
deterministic answer, `ctx.session.prompt` for a delegated one. Return the command registration's
dispose from the existing cleanup beside the RPC registration and the tick timer.

Authoring verbs:

```text
/macro new <name> [--from <ref>] [--local]   scaffold <name>.macro in the user store, or the repo store
/macro show <ref>                             print the macro source
/macro validate <ref>                         report parse errors, or "valid"
/macro specs                                  list repo, user, and shipped macros with their origin
/macro update <ref> <instruction>     ask the agent to edit that macro in this session
```

`new` defaults to the shipped `single-task-implement-audit` template, refuses to overwrite an existing
file, and refuses `--local` outside a repository. `update` is the one verb that starts a model turn: it posts a prompt naming the resolved
absolute path and the instruction, because a slash command cannot edit text interactively and the
agent is the editor in this session.

Run verbs:

```text
/macro run <ref> --agent NAME [--repo DIR]
/macro status [<run>] [--repo DIR]
/macro list [--repo DIR]
/macro resume <run> [--repo DIR]
/macro pause <run> [--repo DIR]
/macro stop <run> [--repo DIR]
/macro answer <run> <step> TEXT [--repo DIR]
/macro logs <run> [--tail N]
```

An unknown verb, a `run` without `--agent`, an unknown run, an unresolvable macro name, and `new` over
an existing file each answer with one actionable line and change nothing. `run` and `resume` need no
RPC hop because the command executes inside the server that owns the service.

**Out of scope:** an agent-callable tool surface, which the sibling task owns, since this task delivers
the operator command.

## Acceptance

- `test/command.test.ts` passes over a fake service and a temporary store and proves the run verbs:
  `run` returns the run id with a `macro status <run>` hint, `status` returns the shared snapshot text,
  `answer` passes its text through, and an unknown verb and a `run` without `--agent` each return one
  actionable line while calling no service method.
- The same suite proves the authoring verbs against temporary stores: `new` writes `<name>.macro` with
  the requested `macro <name>` line and refuses an existing path, `new --local` writes into the
  temporary repo's `.opencode/macros/`, `show` returns the file source, `validate` returns a
  line-numbered error for a broken macro and `valid` for a shipped one, and `specs` lists repo, user,
  and shipped macros with their origin.
- A name resolves repo before user before shipped, proven with the same name present in all three
  tiers, and a path reference bypasses resolution.
- The setup/cleanup test in `test/ticker.test.ts` extends its fake context with `command.transform`
  and asserts the `macro` command is registered once, disposed on cleanup, and registered again on a
  second setup.
- A wiring test proves a deterministic verb's response reaches `ctx.session.synthetic` for the
  invoking `sessionID`, and that `update` reaches `ctx.session.prompt` with the resolved path and the
  instruction while making no synthetic call.
- The package README's `## Commands` section lists both verb groups beside the CLI, states both store
  locations and the resolution order, states which verbs answer inline and which hand the work to the
  agent, and keeps the CLI block as the terminal surface.
