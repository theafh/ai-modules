---
description: "Add a dry-run preview to the in-session run surface so a parameterized macro's work set can be inspected before any run directory exists."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-09T11:35:40Z
updated: 2026-12-10T05:16:07Z
status: implemented
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Add a dry-run preview to the in-session run surface

## Goal

An agent previews a macro's parameterized work set before a run exists, through a `dry_run` flag on `macro_run` and a `--dry-run` flag on the `/macro run` verb, matching the preview the CLI already offers.

## Context

- `src/run.ts` exports `dryRun`, which parses the spec, resolves the parameters with the same refusal a real run applies, and expands the work set without writing to disk.
- `src/cli.ts` accepts `--dry-run` on `run` and prints the macro name, the agent, the step count, and each work item id.
- `src/command.ts`'s `run` verb has no dry-run flag, so the `/macro` command cannot preview, and `src/tool.ts`'s `macro_run` cannot either.
- Observed in real use: no in-session dry-run call appears across the sampled sessions, and the flag is reachable only from a terminal.

## Approach

Add a valueless `--dry-run` flag to the command's `run` verb and render the plan through one shared formatter that both the command and the CLI call, so the two surfaces print the same text. Add a `dry_run` boolean to `macro_run`'s input. Its dry-run branch calls `dryRun` directly with the spec path `resolveMacro` already returned and the `params` map as given, then renders through the same shared formatter, so the tool and the command return one text.

Keep the CLI's existing `--agent` requirement for a preview, so the two surfaces refuse the same invocation shape. The shared formatter reproduces the CLI's existing `--dry-run` output text exactly, and the last Acceptance item is the check that it does.

**Missing-parameter refusal.** A preview refuses a missing required parameter with the one message `resolveParamValues` throws, `missing required parameter '<name>' (pass --param <name>=…)`, on every surface, each through the error channel it already uses. The CLI keeps printing `Error:` plus that message to stderr with exit 1, unchanged and pinned by `test/params.test.ts`'s `--dry-run refuses a missing required parameter and accepts a supplied one`. Both surfaces this task adds return `macro run:` plus that same message: the command returns it as its answer text, the prefix it already puts on a refused `run`, and `macro_run` with `dry_run` true returns that identical text, the prefix the tool already puts on a refused run.

**Out of scope:** a change to the CLI's existing `--dry-run` output text, since this task adds the in-session surfaces and leaves that text standing.

## Acceptance

Every check below that asserts the preview's text runs over one fixture repo built as `tempRepo({ "a_task.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n" })` — the fixture keys are file names written under `tasks/`, so this seeds `tasks/a_task.md` — using the shipped `single-task-implement-audit.macro` and `task_file=a_task`. That work set is exactly one work item, so each expected text below carries one `item tasks/a_task.md` line; the same checks over a bare temp repo print `steps 0` with no item line and prove nothing about the formatter.

- `/macro run <ref> --agent NAME --dry-run` prints the macro name, the agent, the step count, and each work item id, proven by asserting the text.
- The command prints the same dry-run text as the CLI over one fixture, proven by a `test/cli.test.ts` case that runs the shipped `single-task-implement-audit.macro` with `task_file=a_task` through `cli([...])` and `executeCommand(...)` over one temp repo and asserts `command.text` equals the CLI's trimmed stdout, the way `the stats command and macro_stats tool print the same text as the CLI` does.
- The preview creates no run directory, proven by asserting the repo's `.macro-loop` run root does not exist after each preview call, in the form `expect(existsSync(join(repo, ".macro-loop"))).toBe(false)` the neighbouring preview tests already use.
- `macro_run` with `dry_run` true returns the same text the command returns, proven by the parity test.
- A missing required parameter refuses on the two surfaces this task changes with the exact text `macro run: missing required parameter 'task_file' (pass --param task_file=…)`, proven by one row per surface: `/macro run <ref> --agent NAME --dry-run` without `--param task_file=…` returns that text, and `macro_run` with `dry_run` true and the same missing parameter returns that identical text, each over a temp repo whose `.macro-loop` run root does not exist afterwards. The CLI's own refusal stays as it is, already pinned by `test/params.test.ts`'s `--dry-run refuses a missing required parameter and accepts a supplied one`.
- The CLI's `--dry-run` output is unchanged, proven by an exact multi-line equality assertion in `test/cli.test.ts` over the `single-task-implement-audit.macro` fixture, whose expected text is recorded from the CLI before the shared formatter lands, covering the `macro <name> agent <agent>` line, the `steps N` line, and each `item <id>` line in that order, so a formatter that drops the `agent <agent>` token or reorders the parts fails the test.
