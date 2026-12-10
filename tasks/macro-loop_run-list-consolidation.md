---
description: "Merge macro_runs into macro_registry so one tool answers what runs exist, and rewrite the registry description to carry the repository-scoped case."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-09T11:35:40Z
updated: 2026-12-10T09:18:08Z
status: implemented
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Consolidate the run-list tools into the registry

## Goal

One tool answers what runs exist: `macro_registry`, with its existing `repo`, `search`, `status`, and `run` filters. The `macro_runs` tool is removed, and the registry description carries the repository-scoped case directly instead of spending a clause distinguishing itself from a second list tool.

## Context

- `src/tool.ts` declares `macro_runs` over `{ repo: string }` and forwards it to the command's `list` verb as `{ repo: repoOf(ctx, input) }`, whose text is `formatRunList` in `src/snapshot.ts`.
- `src/registry.ts`'s `discoverRepoRuns` walks a repository and each of its worktrees, and the registry's `repo` filter matches on the repository root, so a `repo`-filtered registry is a superset of what `macro_runs` reports.
- A registry entry carries the run id, status, position, current step, agent, spec name, liveness, and budget, which covers the list line and adds liveness and repository identity.
- The `macro_registry` description spends a clause on its difference from `macro_runs`.
- `test/tool.test.ts` carries a parity table of tool-to-command rows that includes a `macro_runs` row, so the removal reaches that table.
- Observed in real use: across nine days the model called `macro_registry` 51 times and `macro_runs` 39 times, although `macro_registry` was introduced six days later; three sessions answering what is running reached for `macro_runs` first and never reached `macro_registry`.

## Approach

Remove the `macro_runs` entry from `macroTools`, and retire every test that exercises `macro_runs` as a live tool in the same change, finding the sites at implementation time by searching the package's `test/` tree for the name. One mixed case keeps its command and CLI legs: `test/cli.test.ts`'s "the run list empty answer matches the command and the CLI and names the repo" drops only its `macro_runs` lookup and the `tool?.execute` assertion that rides on it, and keeps the `command.text === cliText` comparison, the `in ${empty}` assertion, and the `macro_registry` assertion. The current sites, as illustration: delete the `macro_runs lists a run` case and the `formatRunList` import it alone uses from `test/tool.test.ts`, drop the `macro_runs` row from that file's parity table, and drop `"macro_runs"` from `expectedTools` in `test/ticker.test.ts`. Keep the command's `list` verb and the CLI's `list` command, which serve the human surfaces and keep `formatRunList` in `src/snapshot.ts`.

Rewrite the `macro_registry` description to lead with the question it answers, state that `repo` scopes it to one repository and its worktrees, and drop the comparison clause while keeping the documented `status` filter.

Point the remaining prose at the surviving tool: the README's tool table drops the `macro_runs` row, and `wiki/concepts/macro-loop-run-registry.md` drops `macro_runs` from the run tools it lists as each taking an optional `repo`.

**Out of scope:** the command's `list` verb and the CLI's `list` command, which stay unchanged; and the `repo` argument added to the run tools by [the cross-repo addressing task](archive/macro-loop_cross-repo-run-addressing.md).

## Acceptance

- `macroTools` returns no `macro_runs` entry, proven by a test asserting the tool names.
- `macro_registry` with `repo` reports a run that `macro_runs` reported, proven by a test that places a run in a temporary repository and asserts the registry detail names it.
- `macro_registry` with `repo` reports a run in a worktree of that repository, proven by the existing worktree fixture in `test/registry.test.ts`.
- The command's `list` verb and the CLI's `list` command still print the run list, including `test/cli.test.ts`'s "the run list empty answer matches the command and the CLI and names the repo", whose command and CLI legs stay, proven by their existing suites.
- The README tool table lists no `macro_runs` row, proven by asserting the table content.
- The wiki page `wiki/concepts/macro-loop-run-registry.md` no longer names `macro_runs`, proven by asserting the page text carries no occurrence of the tool name.
- No tool description names `macro_runs`, proven by asserting the assembled descriptions of `macroTools`.
- The `macro_registry` description leads with the question it answers and documents `repo` as the repository-and-worktree scope, proven by asserting its text.
- The `macro_registry` description still documents its `status` filter and its overview-versus-detail split for `search` and `run`, proven by asserting its text carries the `status: "active"` narrowing and the no-filter overview beside the per-match detail block.
- The parity table in `test/tool.test.ts` carries no `macro_runs` row, proven by the suite passing.
