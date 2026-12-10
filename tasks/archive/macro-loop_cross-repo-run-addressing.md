---
description: "Give every macro run tool a repo argument and make an empty run list name the repository it searched, so an agent reaches a run in another checkout."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-09T11:35:40Z
updated: 2026-12-10T03:56:34Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Reach a macro run in any checkout from the tool surface

## Goal

Every macro run tool accepts an optional `repo` argument, so an agent inspects, logs, answers, stops, or starts a run in a checkout other than the one its session opened in. An empty result names the repository the tool searched and names the tool that answers the cross-repository question, so `no runs found` stops reading as a true negative when the run exists elsewhere.

## Context

- `src/tool.ts` builds every tool in `macroTools`, each with its own declared `input` object. Its run verbs reach the run store by two paths: `macro_run` and `macro_answer` call the shared service directly with `ctx.repo`, while the remaining run verbs build a `/macro` invocation and hand it to `executeCommand` through `viaCommand`, which pins `repo: ctx.repo`.
- `src/service.ts` accepts `repo?` on `run`, `status`, `pause`, `stop`, `resume`, `answer`, `logs`, and `stats`, so the capability exists below the tool layer and only the tool layer drops it.
- `src/snapshot.ts`'s `resolveRun` resolves an exact id or a unique prefix only inside the run root of the repository it is handed, so a repository-scoped lookup cannot see another checkout or a sibling worktree.
- `src/command.ts` threads `--repo` through its `repoFor` helper for every run verb, and `src/cli.ts` through `resolveRepoPath`, so the command and the CLI already do what this task adds to the tools.
- The `macro_status` description states that a run living in another worktree is invisible to it and names `macro_registry` as the finder, yet no tool can then act on the run that was found.
- Observed in real use: three sessions titled around checking macros by repository ran from the home directory, called `macro_status` then `macro_runs`, received `no runs found` and `no runs`, and recovered only by invoking the deployed `bin/macro.ts` through `bun` in the shell. The runs they asked about lived in other checkouts.

## Approach

Add an optional `repo` property to every run tool in `macroTools` and carry it through to the layer that resolves the run, resolving a relative value against `ctx.baseDir` the way `macro_registry` already resolves its `repo` filter. Resolution is proven against a repository holding no runs, where the disclosure prints the resolved path; reaching a run through a relative value is proven separately, with the run placed in the repository the relative value names. No new code path is needed below the tool layer.

**Repo carriage.** The tool resolves a supplied `repo` against `ctx.baseDir` into an absolute path and carries it below as data, never as synthesized command text: `viaCommand` takes an optional repo and passes it on the `CommandContext` it builds in place of `ctx.repo`, `repoFor` returns that value unchanged when the invocation carries no `--repo` flag, and the two tools that call the service directly (`macro_run`, `macro_answer`) pass it where they pass `ctx.repo`. `macro_run` resolves the macro name against the target repository's store, building its roots from the resolved repo as `{ ...ctx.roots, repo: join(repo, ".opencode", "macros") }` the way `src/command.ts`'s `runVerb` does, so a project-tier macro of the target repository starts through the tool as it does through `macro run --repo`. An omitted `repo` leaves every call on `ctx.repo`, so the default scope stays the server's git toplevel and never shifts to `ctx.location.directory`.

**In-scope set.** The tools this task gives `repo` are every tool in `macroTools` whose lookup is repository-scoped and that reads, starts, or acts on runs — `macro_return` excepted: its target is derived from the calling child session rather than supplied by the caller, per the **Out of scope** block below. `macro_registry` already accepts `repo` but reads the cross-repository registry, so it sits outside the set. The set is stated as this rule rather than a list of names, so a run tool added later falls inside it without an edit here, and it is the set the paragraph above means by `every run tool`.

`macro_run`'s continuation sentence names the repository the run was created in. Rewrite `src/tool.ts`'s `macro_run` answer in place so `check with macro status <run> --repo <path>` names the resolved `repo` when one is supplied and `ctx.repo` otherwise, matching the effective `repo` that `src/command.ts`'s `run` answer already interpolates.

Make the empty answer disclose its scope. `src/service.ts`'s `status` returns the `no runs found` error when no run is named, and `src/snapshot.ts`'s `formatRunList` returns its empty text for a repository with no runs; both name the repository searched and name `macro_registry` as the cross-repository answer. The command and the CLI share these renderers, so they gain the same sentence without a second implementation. `src/snapshot.ts`'s `resolveRun` answers an id that misses in the searched repository with `no run matches '<id>'`, so it carries the same two disclosures, and the exact `no run matches 'absent'` expectations in `test/cli.test.ts`'s logs and stats unknown-run tests move to the widened text with it.

Rewrite the `macro_status` description so it states that the lookup is repository-scoped and that `repo` widens it, replacing the sentence that sends the reader to `macro_registry` with no follow-up.

Ship this task after [the tool-surface completion task](../macro-loop_tool-surface-completion.md), whose `macro_pause` and `macro_resume` add two repository-scoped tools that address a run by a caller-supplied id, so the `repo` work here reaches them too. Ship it before [the run-list consolidation task](../macro-loop_run-list-consolidation.md), which consolidates `macro_runs` into `macro_registry`: the `## Acceptance` run-list parity leg drives that tool with `repo` set, so the tool is still in `macroTools` when this task lands, and the consolidation's sweep of every `macro_runs` site in the package's `test/` tree then retires the parity row this task adds.

**Out of scope:** consolidating `macro_runs` into `macro_registry`, owned by the run-list consolidation task; and adding a `repo` argument to `macro_return`, whose target is derived from the calling child session rather than supplied by an operator.

## Acceptance

- Each tool in the in-scope set stated in `## Approach` declares `repo` as an optional string property and honours it, proven in `test/tool.test.ts` by asserting `input.properties.repo` and that `required` omits `repo` on every such tool, then driving the tools against a run placed in a second temporary repository.
- Every tool in the in-scope set stated in `## Approach` that addresses a run by a caller-supplied id reports or acts on the run placed in the second repository with `repo` set, proven in `test/tool.test.ts` by a test that asserts one row per member of that set, enumerated from `macroTools` at implementation time.
- A relative `repo` value resolves against `ctx.baseDir` to the absolute path of the repository it names, proven in `test/tool.test.ts` by driving `macro_status` with no run against a second temporary repository that holds no runs, with a `baseDir` in the first temporary repository and `repo` set to the second repository's path relative to that `baseDir`: the empty answer names the second repository's absolute path and not the relative string.
- A relative `repo` value reaches a run placed in the repository it names, proven in `test/tool.test.ts` by placing a run in a second temporary repository and driving an in-scope tool that addresses a run by a caller-supplied id with a `baseDir` in the first temporary repository and `repo` set to the second repository's path relative to that `baseDir`, asserting the tool reports or acts on that run.
- `macro_run` with `repo` set creates the run directory under that repository's run root, proven by asserting the created path.
- `macro_run` with `repo` set resolves the macro name against that repository's `.opencode/macros` store, proven in `test/tool.test.ts` by writing a macro into a second temporary repository's `.opencode/macros` store and driving `macro_run` with that name and `repo` set to that repository, asserting the `spec` handed to `service.run` is that repository's `<name>.macro` path.
- `macro_run`'s continuation sentence names the repository the run was created in, proven in `test/tool.test.ts` by driving `macro_run` with `repo` set to a second temporary repository and asserting the answer carries exactly one `check with macro status` sentence and that sentence names that repository's path; the existing `check with macro status run-abc --repo <repo>` expectations in `macro_run returns the run id and passes the tool session as origin` and `macro_show and macro_run resolve a macro path containing a space` keep pinning the omitted-`repo` form.
- The `macro_status` empty answer names the repository searched and names `macro_registry`, proven by asserting both strings in `test/tool.test.ts`.
- `macro_status` with an id that misses in the searched repository answers with a message naming that repository and `macro_registry`, proven in `test/tool.test.ts` by a real lookup against a temporary repository, with the exact `no run matches 'absent'` expectations in `test/cli.test.ts`'s logs and stats unknown-run tests updated to the widened text.
- With `repo` omitted, the tool keeps its repository scope and the empty answer names that scope, proven by a test over a run that lives in a second repository.
- The command and the CLI render the same empty-answer sentences as the tools, proven by a parity test in `test/cli.test.ts` modelled on `the stats command and macro_stats tool print the same text as the CLI`: for `macro_status` with no run, and for the run-list tool with `repo` set to a second empty repository, the tool text, the `executeCommand` text, and the CLI's printed text (stderr for `status`, stdout for `list`) are asserted equal, and the run-list sentence is asserted to name that repository and `macro_registry`. `test/cli.test.ts`'s `list prints no runs for an empty repo` expectation is rewritten in place from the pinned `no runs` to that sentence.
- The `macro_status` description states that `repo` widens the lookup, proven by asserting the description text.
