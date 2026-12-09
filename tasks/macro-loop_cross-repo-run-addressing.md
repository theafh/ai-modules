---
description: "Give every macro run tool a repo argument and make an empty run list name the repository it searched, so an agent reaches a run in another checkout."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-09T11:35:40Z
updated: 2026-12-09T12:34:28Z
status: checked
reported-by: Andreas Hoffmann
---

# Reach a macro run in any checkout from the tool surface

## Goal

Every macro run tool accepts an optional `repo` argument, so an agent inspects, logs, answers, stops, or starts a run in a checkout other than the one its session opened in. An empty result names the repository the tool searched and names the tool that answers the cross-repository question, so `no runs found` stops reading as a true negative when the run exists elsewhere.

## Context

- `src/tool.ts` builds every tool in `macroTools`. Its run verbs declare `object({ run: string })` and call the shared service with `ctx.repo`.
- `src/service.ts` accepts `repo?` on `run`, `status`, `pause`, `stop`, `resume`, `answer`, `logs`, and `stats`, so the capability exists below the tool layer and only the tool layer drops it.
- `src/snapshot.ts`'s `resolveRun` resolves an exact id or a unique prefix only inside the run root of the repository it is handed, so a repository-scoped lookup cannot see another checkout or a sibling worktree.
- `src/command.ts` threads `--repo` through its `repoFor` helper for every run verb, and `src/cli.ts` through `resolveRepoPath`, so the command and the CLI already do what this task adds to the tools.
- The `macro_status` description states that a run living in another worktree is invisible to it and names `macro_registry` as the finder, yet no tool can then act on the run that was found.
- Observed in real use: three sessions titled around checking macros by repository ran from the home directory, called `macro_status` then `macro_runs`, received `no runs found` and `no runs`, and recovered only by invoking the deployed `bin/macro.ts` through `bun` in the shell. The runs they asked about lived in other checkouts.

## Approach

Add an optional `repo` property to every run tool in `macroTools` and pass it through to the service call, resolving a relative value against `ctx.baseDir` the way `macro_registry` already resolves its `repo` filter. No new code path is needed below the tool layer.

Make the empty answer disclose its scope. `src/service.ts`'s `status` returns the `no runs found` error when no run is named, and `src/snapshot.ts`'s `formatRunList` returns its empty text for a repository with no runs; both name the repository searched and name `macro_registry` as the cross-repository answer. The command and the CLI share these renderers, so they gain the same sentence without a second implementation.

Rewrite the `macro_status` description so it states that the lookup is repository-scoped and that `repo` widens it, replacing the sentence that sends the reader to `macro_registry` with no follow-up.

**Out of scope:** consolidating `macro_runs` into `macro_registry`, owned by [the run-list consolidation task](macro-loop_run-list-consolidation.md); and adding a `repo` argument to `macro_return`, whose target is derived from the calling child session rather than supplied by an operator.

## Acceptance

- Each run tool in `macroTools` accepts `repo`, proven in `test/tool.test.ts` by driving the tools against a run placed in a second temporary repository.
- `macro_status`, `macro_logs`, `macro_stats`, `macro_stop`, and `macro_answer` each report or act on that run with `repo` set, proven one row per tool.
- `macro_run` with `repo` set creates the run directory under that repository's run root, proven by asserting the created path.
- The `macro_status` empty answer names the repository searched and names `macro_registry`, proven by asserting both strings in `test/tool.test.ts`.
- With `repo` omitted, the tool keeps its repository scope and the empty answer names that scope, proven by a test over a run that lives in a second repository.
- The command and the CLI render the same empty-answer sentence as the tools, proven by their existing parity assertions.
- The `macro_status` description states that `repo` widens the lookup, proven by asserting the description text.
