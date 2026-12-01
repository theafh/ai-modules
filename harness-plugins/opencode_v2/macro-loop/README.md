# macro-loop

A durable, session-independent macro runner for OpenCode 2. The operator writes a
declarative `.macro` spec, starts it once, and the runtime keeps working through a
work list by driving **one fresh agent session per step** with its whole state on
disk, so a run survives a crash, a restart, a context-limit rejection, and a
compaction without losing its place.

The package ships three surfaces:

- a server plugin that hosts the 30-second tick and the `macro` RPC surface;
- a `macro` CLI (`bin/macro.ts`) that starts and controls a run from any terminal;
- the macro language (`src/language/`) that parses a spec into the AST the runtime
  executes.

## Install

The deployer copies this package into the OpenCode global plugin directory without
linking an executable, so put `macro` on `PATH` once:

```bash
cd harness-plugins/opencode_v2/macro-loop
bun link
```

## Commands

```text
macro run <spec> --agent NAME [--repo DIR] [--server URL] [--dry-run]
macro status [<run>] [--repo DIR] [--json]
macro list [--repo DIR] [--json]
macro resume <run> [--repo DIR] [--server URL]
macro pause <run> [--repo DIR]
macro stop <run> [--repo DIR]
macro answer <run> <step> TEXT [--repo DIR]
macro logs <run> [--repo DIR] [--tail N]
```

A macro stored in `<repo>/.opencode/macros/` runs only against that repository; a
worktree of the repository counts as the same repository. A macro in the user
store, the shipped `specs/`, or an explicit path outside a store runs anywhere.
`run` refuses a foreign repository with one `macro run: …` line before any run
directory exists, and `--dry-run` stays an unrestricted preview.

## Run directory

One directory per run at `.macro-loop/<run-id>/` in the repository root. It holds
`spec.json`, `state.json`, the child mailbox, checkpoints, the operator inbox, and
an append-only `log.jsonl`. The runtime writes `.macro-loop/.gitignore` holding `*`,
so run state never enters a commit.

## Specs

The `specs/` directory ships the operator's canonical loops:

| Specs | Loop |
| --- | --- |
| `stacked-task-loop.macro` | The stacked backlog loop: select, auto-check, implement/commit/audit repeat, finish, review, push. |
| `afk-backlog.macro` | The stacked loop with skip-and-continue on implement, audit, and the implement/audit repeat. |
| `single-task-implement-audit.macro` | A single-task template: edit its `files(glob=…)` target, then implement/audit until audited. |
| `git-review-loop.macro` | The git review-and-fix loop: review, commit, push, repeat until clean. |

## Development

```bash
bun test
bun run typecheck
```

`make plugin-test` at the repository root runs both across the workspace.

## License

MIT. See the repository [LICENSE](../../../LICENSE).
