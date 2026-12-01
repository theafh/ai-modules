---
description: "Register a `/macro` slash command in the macro-loop plugin so an operator authors, runs, inspects, and controls user-store, repo-store, and shipped macros from inside an OpenCode session."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-01T08:19:16Z
updated: 2026-12-01T14:52:38Z
status: implemented
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: true
---

# macro-loop OpenCode command surface

## Goal

Ship a `/macro` slash command registered by the macro-loop plugin's server part, so an operator covers
the whole macro lifecycle from inside an OpenCode session instead of leaving it for a terminal: author
a macro (create, read, validate, list, update), start a run, and inspect or control it. A macro is a
**job type** stored once for the user and available in every repository, while a macro that belongs to
one repository lives in that repository's `.opencode/macros/` and ships with it. Deterministic verbs
answer in the
invoking session with the text the CLI prints for the same run verb, while the authoring verbs define
their own text; the one authoring verb that needs an editor hands the work to the agent in that same
session.

## Context

The plugin's server part is `harness-plugins/opencode_v2/macro-loop/src/index.ts`; its `Plugin.define`
setup registers the `macro` RPC and the 30-second tick and builds one `createService` instance.
`src/service.ts` already carries every run verb the command needs (`run`, `status`, `list`, `resume`,
`pause`, `stop`, `answer`, `logs`), `src/snapshot.ts` builds the structured snapshot, which `src/cli.ts` renders today through its private `printSnapshot` function, and the
language module already exposes the authoring primitives: `parse` throws a line-numbered
`MacroParseError`, `validate` returns the error list, and `render` round-trips an AST.

The archived [macro-loop control surface](archive/macro-loop_control-cli.md) owns the shipped CLI and
RPC design: the two surfaces call one shared implementation, and the command inherits that parity by
calling the same service instead of adding a new code path.

The macro stores live in OpenCode's own configuration trees, whose two roots the wiki's
**Configuration tree** section records: the global tree is `~/.config/opencode/` and the project tree
is `.opencode/`. This task adds a `macros/` subdirectory under each root, so the user store is
`~/.config/opencode/macros/` and the project store is `<repo>/.opencode/macros/`. The package's
`specs/` directory stays the shipped, read-only default set. A repo-stored macro's execution scope,
meaning it runs only against the repository that owns it, is owned by
[the run-scope task](archive/macro-loop_macro-run-scope.md), which `run` inherits at run creation.

The OpenCode plugin API this targets is the promise `Context` exported by `@opencode/plugin`:
`ctx.command.transform((editor) => editor.add({ name, description, execute }))` registers a command
and returns a disposable registration, `CommandInvocation` carries the invoking `sessionID`,
`prompt`, and `delivery`, `ctx.session.synthetic({ sessionID, text })` posts a message into a session
without a model turn, and `ctx.session.prompt({ sessionID, text })` starts one. No shipped skill is
named `macro`, so the command name is free.

## Approach

This task ships after the run-scope task, which adds the `startRun` refusal this command surfaces. Add `src/macros.ts` and `src/command.ts`. `src/macros.ts` owns the three
tiers: it takes the store roots as arguments, resolves a reference, lists macros with their origin,
reads one, and creates one. `src/command.ts` reads its verb and arguments from
`CommandInvocation.prompt.text`, which carries the text after the command name with the head stripped.
`src/command.ts` receives `<verb> [args]` with the `/macro` head already stripped, so its first token is
the verb; it calls the store or the service and returns a response
carrying the text and the delivery kind (`synthetic` for a deterministic answer, `prompt` for delegated
authoring). That deterministic text is produced by one `formatSnapshot(snapshot): string` plus a `formatRunList` sibling, which move from `src/cli.ts`'s private `printSnapshot` and its inline `list` loop into `src/snapshot.ts`, so `printSnapshot` and the command both call the one formatter and the two surfaces cannot drift.

**One parity rule.** For the run verbs, the command returns the CLI's text where the CLI prints one: `status` prints `formatSnapshot`, `list` prints `formatRunList`, `logs` prints the log lines after resolving the run through `service.status` (because `service.logs` returns an empty array for an unresolved run), and `run` prints the run id followed by `check with macro status <run>` plus `--repo <resolved absolute repo>` when the run used one. The CLI gains the same `run` hint, the same `logs` resolution, and one confirmation line per control verb: `paused <run>`, `stop requested for <run>; the next tick applies it`, `resumed <run>`, `answered <run>`. `pause`, `stop`, and `answer` queue their change and `resume` applies immediately; only the `stop` line carries the next-tick phrase. The authoring verbs have no CLI counterpart; their text is defined by the Acceptance rows below. `run` passes the invoking `sessionID` as the run's `originSessionID`; `answer` records the same `by`
value the CLI uses. The repo passed to every service call is the `--repo DIR` target when the verb carries one, and otherwise the git toplevel of `ctx.location.directory` (falling back to that directory); every path reference resolves against `ctx.location.directory` to an absolute path. A `service.run` or `service.resume` throw is caught and returned as one actionable line. The hint occupies a second output line, so `test/cli.test.ts` is an edit site: its `run --server local` case currently trims the whole stdout and must read the first line instead.

**One identifier, three tiers.** A macro reference is either a path (it contains `/` or ends with
`.macro`) or a macro name. A name resolves to `<repo>/.opencode/macros/<name>.macro` first, to
`~/.config/opencode/macros/<name>.macro` second, and to the package's `specs/<name>.macro` third, so
the most specific store wins: a repo macro shadows the user macro and the shipped default of the same
name, and a user macro shadows the shipped default. The repo tier's `<repo>` is the `--repo DIR` target when the verb carries one, and otherwise the git toplevel of the plugin server's `ctx.location.directory` — the same resolution the CLI's `resolveRepoPath` performs — falling back to that directory when it lies outside git; The authoring verbs take no `--repo` flag, so `show`, `validate`, `specs`, `update`, and `new` always use the server directory's tier. A job-type macro lives once in the user store and
runs in any repository; a macro that belongs to one repository lives in that repository's
`.opencode/macros/` and is committed with it. `new` writes `<name>.macro` into the user store by
default and into `<repo>/.opencode/macros/` with `--local`, with the same name in its `macro <name>`
line, so the file name and the declared name never diverge through this command.

The store roots come from an optional `deps.macroRoots(repo)` returning `{ user, repo, shipped }`,
defaulting to `~/.config/opencode/macros`, `<repo>/.opencode/macros`, and the package `specs/`; tests
inject temporary roots, so no test touches the real stores. `src/deps.ts`, `src/index.ts`, and `test/fake.ts`'s `makeDeps` are the edit sites, and
`test/seam.test.ts` adds `command.test.ts` to its `DETERMINISTIC` list, so the determinism guard covers the new suite rather than skipping it.

At setup the command reads `ctx.command.list()`'s `.data` array and skips registration with one logged
warning when `macro` is already taken. Wire the command in `setup` through `ctx.command.transform`, reusing the `createService` instance the
plugin already builds, and deliver each response by its kind: `ctx.session.synthetic({ sessionID, text, resume: false })` for a
deterministic answer, which posts the text without resuming a model turn, and `ctx.session.prompt` for
a delegated one. Return the command registration's
dispose from the existing cleanup beside the RPC registration and the tick timer.

Authoring verbs:

```text
/macro new <name> [--from <ref>] [--local]   scaffold <name>.macro in the user store, or the repo store
/macro show <ref>                             print the macro source
/macro validate <ref>                         report parse errors, or "valid"
/macro specs                                  list repo, user, and shipped macros with their origin
/macro update <ref> <instruction>     ask the agent to edit that macro in this session
```

`new` defaults to the shipped `single-task-implement-audit` template, creates the target store
directory when missing, refuses to overwrite an existing file, and refuses `--local` outside a
repository, which overrides the outside-git fallback for a write.
A name must match `^[a-z0-9][a-z0-9-]*$`; any other name is refused with one actionable line, so the
store file is always `<name>.macro` and the declared name never diverges. `--from` parses its source,
refuses a broken one with the line-numbered error before writing anything, and rewrites the copied
`macro` line to `<name>`. `update` refuses any reference whose resolved absolute path lies under the shipped root with one
actionable line, because that tier is read-only, whether the reference was a name or a path. `specs` prints one line per macro as
`<origin> <name> <path>`, with origin `repo`, `user`, or `shipped`. The shipped `specs/` root is
resolved relative to the package with `import.meta.url`, never `process.cwd()`. `--local` writes into that same repo tier's `.opencode/macros/`, so a macro created there is resolvable by every verb, and it refuses with one actionable line when the server directory lies outside git. The run-scope task separately identifies the repository by its shared git directory when it decides where a stored macro may run. `update` is the one verb that starts a model turn: it posts a prompt naming the resolved
absolute path and the instruction, forwarding `invocation.delivery`, because a slash command cannot edit text interactively and the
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
/macro logs <run> [--repo DIR] [--tail N]
```

An unknown verb, a `run` without `--agent`, an unknown run, an unresolvable macro name, and `new` over
an existing file each answer with one actionable line and change nothing. `run` and `resume` need no
RPC hop because the command executes inside the server that owns the service.

**Out of scope:** an agent-callable tool surface, which
[the tool task](macro-loop_opencode-tool-surface.md) owns, since this task delivers the operator
command.

## Acceptance

- Every run verb, flag, and named error is proven by `test/command.test.ts` over a fake service and a temporary store, one row per case:

  | Invocation | Proves (in `test/command.test.ts`) |
  | --- | --- |
  | `run <ref> --agent NAME` | returns the run id with a `macro status <run>` hint, carrying `--repo <absolute repo>` whenever a repo was resolved, and passes `NAME` plus `originSessionID: invocation.sessionID` to `service.run` |
  | `run <ref>` without `--agent` | one actionable line, no service method called |
  | `--repo DIR` on any run verb | the verb takes the repo tier from `DIR` instead of the invoking directory |
  | `status` with no run | the latest run's `formatSnapshot` text, or the service's `no runs found` line as one message |
  | `status <run>` | that run's `formatSnapshot` text, and a test drives the CLI's `status` and compares its output to `formatSnapshot` |
  | `list` | the repo's runs, one line per run |
  | `resume <run>`, `pause <run>`, `stop <run>` | each calls its service method with the run id |
  | `answer <run> <step> TEXT` | parses flags out first, then passes the remainder after `<step>` as `TEXT`, including spaces, to `service.answer`; `answer r s1 hello there --repo DIR` answers with `hello there` against `DIR` |
  | `logs <run> [--repo DIR] [--tail N]` | returns the run's log lines, with `N` limiting the count, and answers an unknown run with the unknown-run line |
  | `macro run` in the CLI | `test/cli.test.ts` proves it prints the run id then the hint |
  | `status`, `list`, `logs`, `pause`, `stop`, `resume`, `answer` | the command prints the same text the CLI prints for that verb, proven by driving both; `run`'s format is proven by asserting the run id plus hint shape |
  | `pause`, `stop`, `resume`, `answer` | each prints its exact confirmation line — `paused <run>`, `stop requested for <run>; the next tick applies it`, `resumed <run>`, `answered <run>` — never an empty message |
  | `run` against a repo macro owned by another repository | the command surfaces `startRun`'s rejection as one actionable line and creates no run |
  | unknown verb | one actionable line, no service method called |
  | unknown run | one actionable line, nothing changed |
  | unresolvable macro name | one actionable line, nothing changed |

- Every authoring verb, flag, and named error is proven against temporary stores by the same suite, one row per case:

  | Invocation | Proves (in `test/command.test.ts`) |
  | --- | --- |
  | `new <name>` | writes `<name>.macro` with the requested `macro <name>` line, built from the default `single-task-implement-audit` template |
  | `new <name> --from <ref>` | scaffolds from the referenced macro's source and rewrites its `macro` line to `<name>`, and a broken source is refused with its line-numbered error and no file written |
  | `new <name>` with a name outside `^[a-z0-9][a-z0-9-]*$` (`../x`, `Foo`, `a b`, `a#b`, `.x`, `x.macro`) | refuses with one actionable line and writes nothing; `my-macro-2` is accepted |
  | `new <name>` over an existing file | refuses with one actionable line |
  | `new <name> --local` | writes into the temporary repo's `.opencode/macros/` once the fixture initialises that directory as a git repository |
  | `new <name> --local` outside a repository | refuses with one actionable line and writes nothing |
  | `show <ref>` | returns the file source; a relative path resolves against `ctx.location.directory` |
  | `validate <ref>` | a line-numbered error for a broken macro and `valid` for a shipped one |
  | `specs` | prints one line per `*.macro` file in each root as `<origin> <name> <path>`, ordered repo, user, shipped, with `<name>` the file stem |
  | default roots | `macroRoots(repo)` returns the user and repo defaults, and the shipped root stays under the package directory when called from a different cwd |
  | `update <ref> <instruction>` | returns a `prompt` delivery whose text names the resolved absolute path and the instruction; a shipped ref or an unresolvable ref answers one line and returns a `synthetic` delivery |

- A name resolves repo before user before shipped, proven with the same name present in all three
  tiers, and a path reference bypasses resolution; a `run --repo DIR` takes the repo tier from `DIR`,
  and `specs` takes it from the server directory.
- A setup test whose `command.list()` returns `macro` proves the registration is skipped with one
  logged warning.
- The setup/cleanup test in `test/ticker.test.ts` extends its fake context with `command.list`,
  `command.transform`, and `session.synthetic`, and asserts the `macro` command is registered once,
  disposed on cleanup, and registered again on a second setup.
- A wiring test in `test/ticker.test.ts` proves a deterministic verb's response reaches
  `ctx.session.synthetic` with `{ sessionID, text, resume: false }`, and that `update` reaches
  `ctx.session.prompt` with the resolved path and the instruction while making no synthetic call;
  the `command.test.ts` `update` row proves the returned kind and text instead.
- The package README's `## Commands` section lists both verb groups beside the CLI, states both store
  locations and the resolution order, states which verbs answer inline and which hand the work to the
  agent, and keeps the CLI block as the terminal surface; the harness README's plugin row names the
  `/macro` command beside the CLI and RPC surfaces.
