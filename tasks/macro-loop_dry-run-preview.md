---
description: "Add a dry-run preview to the in-session run surface so a parameterized macro's work set can be inspected before any run directory exists."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-09T11:35:40Z
updated: 2026-12-09T13:21:01Z
status: checked
reported-by: Andreas Hoffmann
---

# Add a dry-run preview to the in-session run surface

## Goal

An agent previews a macro's parameterized work set before a run exists, through a `dry_run` flag on `macro_run` and a `--dry-run` flag on the `/macro run` verb, matching the preview the CLI already offers.

## Context

- `src/run.ts` exports `dryRun`, which parses the spec, resolves the parameters with the same refusal a real run applies, and expands the work set without touching disk.
- `src/cli.ts` accepts `--dry-run` on `run` and prints the macro name, the agent, the step count, and each work item id.
- `src/command.ts`'s `run` verb has no dry-run flag, so the `/macro` command cannot preview, and `src/tool.ts`'s `macro_run` cannot either.
- Observed in real use: no in-session dry-run call appears across the sampled sessions, and the flag is reachable only from a terminal.

## Approach

Add a valueless `--dry-run` flag to the command's `run` verb and render the plan through one shared formatter that both the command and the CLI call, so the two surfaces print the same text. Add a `dry_run` boolean to `macro_run`'s input. Its dry-run branch calls `dryRun` directly with the spec path `resolveMacro` already returned and the `params` map as given, then renders through the same shared formatter, so the tool and the command return one text.

Keep the CLI's existing `--agent` requirement for a preview, so the two surfaces refuse the same invocation shape.

**Out of scope:** the CLI's existing `--dry-run` output text, which stays as it is.

## Acceptance

- `/macro run <ref> --agent NAME --dry-run` prints the macro name, the agent, the step count, and each work item id, proven by asserting the text.
- The command prints the same dry-run text as the CLI over one fixture, proven by a `test/cli.test.ts` case that runs the shipped `single-task-implement-audit.macro` with `task_file=a_task` through `cli([...])` and `executeCommand(...)` over one temp repo and asserts `command.text` equals the CLI's trimmed stdout, the way `the stats command and macro_stats tool print the same text as the CLI` does.
- The preview creates no run directory, proven by asserting the run root is empty after the call.
- `macro_run` with `dry_run` true returns the same text the command returns, proven by the parity test.
- `--dry-run` with a missing required parameter returns the parameter refusal and creates no run directory, proven by one row.
- The CLI's `--dry-run` output is unchanged, proven by an exact multi-line equality assertion in `test/cli.test.ts` over the `single-task-implement-audit.macro` fixture, whose expected text is recorded from the CLI before the shared formatter lands, covering the `macro <name> agent <agent>` line, the `steps N` line, and each `item <id>` line in that order, so a formatter that drops the `agent <agent>` token or reorders the parts fails the test.
