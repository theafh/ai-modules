---
title: Macro-loop cross-repository run registry
created: 2026-12-07
updated: 2026-12-11
type: concept
tags: [opencode, plugin]
confidence: high
---

# Macro-loop cross-repository run registry

Run discovery used to be repository-scoped: [`state.ts`](../../harness-plugins/opencode_v2/macro-loop/src/state.ts) derives a run root by joining the checkout it is given with `.macro-loop`, so a worktree or a second clone holds its own runs and no surface in another repository can see them. The registry fixes that by having every tick publish one small file per run into a directory outside any checkout, so a single read answers "what macros are running" from anywhere. This page records the mechanism: what the store holds, when it is written, and how a reader decides a run is live, stalled, or gone.

## The store

[`registry.ts`](../../harness-plugins/opencode_v2/macro-loop/src/registry.ts) keeps one JSON file per run at `<registry-dir>/<runId>.json`, written through `writeJsonAtomic`. Per-run files rather than one index file mean two servers never overwrite each other's runs and a reader never sees a torn entry. `defaultRegistryDir()` returns `~/.local/share/opencode/macro-loop/registry` and reads `MACRO_LOOP_REGISTRY_DIR` at call time, which is how tests and an operator with a different store location redirect it. A missing directory reads as an empty list; a corrupt, unreadable, or unknown-version file is skipped, and the directory is created on first publish.

An entry carries identifiers, paths, statuses, counts, and timings only: the run id and status, the run's checkout and its main worktree, whether that checkout is a worktree, the run directory, spec path and spec name, agent, start time, heartbeat, pid, origin session, position and current step, current work item id, open-question ids, the four budgets, spent tokens, and whether the run is still tickable. It never holds prompts, message text, question text, task descriptions, or tool arguments, so a report built from it cannot leak a run's content.

## Publishing and pruning

[`run.ts`](../../harness-plugins/opencode_v2/macro-loop/src/run.ts) publishes once `startRun` has written `state.json` and the `run_start` log line, so an entry never names a run a reader cannot yet find on disk. [`tick.ts`](../../harness-plugins/opencode_v2/macro-loop/src/tick.ts) publishes after its final `writeState`, which makes every 30-second tick a heartbeat and a position refresh, including the tick that turns a run terminal.

Both paths go through `publishSafely`, which swallows every error: a read-only or full store never changes a run's control flow and never stops a tick. The same posture governs cleanup. [`ticker.ts`](../../harness-plugins/opencode_v2/macro-loop/src/ticker.ts) calls `pruneSafely` once per ticker cycle, and a terminal entry older than seven days is removed. Both helpers skip when no registry is wired, which is how the dependency stays optional in `RuntimeDeps`.

## Liveness is computed at read time

Nothing in the store decides whether a run is alive; the reader does, from `active` and the heartbeat age. A run whose `active` is false is `terminal`. A disk-discovered entry is `unregistered`. Otherwise the entry is `live` while its heartbeat is at most `STALE_MS` old and `stalled` past it. `STALE_MS` is two minutes, four missed 30-second ticks, so a stalled run is distinguishable from a live one without reading its process. The report sorts live first, then stalled, unregistered, and terminal, and its `total`, `active`, and `stalled` counters are computed from the same labels rather than summed from the per-entry flag.

A `stalled` entry whose status is `running` or `paused` also carries a recovery hint from `recoveryHintOf`, keyed on the entry's own published `pid` and whether that process still runs rather than on the rendering process. A live pid gets the resume-first recipe, with a plugin reload named only as the fallback when `resume` refuses with `run is running`; a dead or absent pid gets the adopt recipe. A stalled `awaiting_operator` entry with a readable open question carries the answer-then-resume recipe instead: the `macro answer` command for its open question, followed by the `macro resume` command that adopts the run. When no open question is readable, the hint drops the `macro answer` clause and keeps the `macro resume` step alone, because `openQuestions` is the only set of step ids the entry publishes that `macro answer` is guaranteed to accept: `answer` takes any parked record's id, while `currentStep` may name a sibling step still in flight. Every non-stalled entry carries no hint. `macro status` renders the same label and hint through `livenessOf` and `recoveryHintOf`.

The archived `macro-loop_recovery-recipe` task pinned a no-hint assertion on a parked entry; the answered-parked adoption supersedes that rejection, so the current account of a parked entry's hint lives on this page rather than in that task's Acceptance.

## The published position is display-only

`stepIndex` on an entry and on the status snapshot names the step a reader should see, not the flat scheduling index. `positionOf` in [`state.ts`](../../harness-plugins/opencode_v2/macro-loop/src/state.ts) still returns the lowest instance index whose record is not terminal, and that value drives dispatch and settlement. A `do` placeholder stays pending for the life of its loop, so the flat index would sit on it while inner iterations run; `displayStepOf` walks from that index into the lowest-index non-terminal instance of each live `do` iteration (`state.doLoops[placeholderId]` with `iterations > 0`), recursing past a nested placeholder and picking the lowest-index instance when a parallel body has several in flight. `snapshotOf` publishes the walked index as `stepIndex` and carries the innermost iteration as `currentStep.loopIteration`; `entryOf` and `overlaySnapshot` copy that field onto the registry entry. `formatSnapshot`, the registry overview, and the registry detail block render `iteration K` when the field is present and the `step N/M` count otherwise, while `formatRunList` and the flyout keep the compact count.

## Repository and worktree identity

`repoRootOf(repo)` takes the first `worktree` path from `git -C <repo> worktree list --porcelain`, falling back to the absolute path when git is unavailable, and caches the answer per path for the process lifetime. A run started in a lane worktree therefore records its own checkout as `repo` and the main checkout as `repoRoot`, with `worktree: true`, and a query for the main repository matches it. The `repo` filter is a path rather than a search term: it keeps entries whose `repoRoot` equals the queried repository's root, so the main checkout and each of its worktrees answer together while every other repository is excluded. Search is a separate case-insensitive substring over repository root and path, spec path and name, run id, agent, and current work item.

## The disk fallback

A run started before the registry existed, or one whose store write failed, still shows up. `discoverRepoRuns` scans the requested repository's run root and every worktree run root git reports, builds entries from `state.json`, and marks them `source: "disk"` with no heartbeat and no pid. The service merges those with the published entries, deduplicating by run id with the registry entry winning, and labels each disk entry `unregistered`. That label says the run was found on disk rather than published, which is why it cannot be called live.

## Surfaces

One service method backs every surface, so the tool, the command, the CLI, and the RPC share one formatter and one filter path: `macro_registry` in [`tool.ts`](../../harness-plugins/opencode_v2/macro-loop/src/tool.ts), the `registry` verb in [`command.ts`](../../harness-plugins/opencode_v2/macro-loop/src/command.ts), `macro registry` with `--json` in [`cli.ts`](../../harness-plugins/opencode_v2/macro-loop/src/cli.ts), and the `registry` RPC method in [`rpc.ts`](../../harness-plugins/opencode_v2/macro-loop/src/rpc.ts). A query with no `repo`, `search`, or `run` renders the overview: one line per run with id, liveness, repository and worktree, position, verb, elapsed against the bound, and heartbeat age. A query carrying one of them renders the detail block: spec, agent, start, heartbeat, pid, current step, child session, work item, budgets, and open questions. The `run` filter resolves exactly first and then by unique prefix, and an ambiguous or unmatched query carries the resolution notice in the report's `notice` with no detail block; a miss names the `status` and `search` filter that narrowed the selection when either did, so it reports the filter that emptied the set rather than claiming the run is absent from the repository.

The registry is read-only across repositories on purpose. Control (`stop`, `pause`, `answer`) stays with the repository-scoped service, and a cross-machine store is out of scope because the store is the local user's runtime directory.

The desktop bar and flyout are the registry's newest read surface. [`gui.tsx`](../../harness-plugins/opencode_v2/macro-loop/src/gui.tsx) registers a `Slot` at `window.bottom` and a `Style`, and polls a `summary` RPC method that returns [`summaryFrom`](../../harness-plugins/opencode_v2/macro-loop/src/summary.ts)'s payload: the running count (entries labeled `live`), the stalled count (`stalled` plus `unregistered`, so a run with no live owner reads as stalled), a health state (green when every active run is live, amber when any is stalled, red for a failed fetch), and the `N running · M stalled` text. The bar never reads the full report. Clicking it opens a flyout whose `runs` method returns the structured report plus one `recoveryHintOf` value per run, and the flyout fetches each run's own `stats` under that run's `repo`, so a run in another repository or worktree resolves under its own checkout. `summaryFrom`, `barStateFrom`, and `flyoutRows` are pure, so the panel test drives them without a live server, and because macro-loop emits no `changed` event both surfaces poll every five seconds instead of subscribing.

`macro_registry` is the one tool that answers what runs exist: its `repo` filter scopes the answer to one repository and its worktrees, so a repository-scoped question reaches the same tool as the cross-repository one. The command's `list` verb and the CLI's `list` command keep the repository-scoped run list for human use, and they render through `formatRunList` rather than the registry report.

Acting on a run the registry found is the run tools' job, and each of them takes an optional `repo`. `repoOf` in [`tool.ts`](../../harness-plugins/opencode_v2/macro-loop/src/tool.ts) resolves a supplied value against the server's `baseDir` and hands the absolute path to the same `CommandContext.repo` or service call the tool would otherwise fill with the server's own checkout, so `macro_status`, `macro_logs`, `macro_stats`, `macro_stop`, `macro_pause`, `macro_resume`, `macro_answer`, and `macro_run` reach a run in a named checkout or worktree with no new path below the tool layer. The set is a rule rather than a list: every repository-scoped tool that reads, starts, or acts on a run declares `repo`, `macro_return` excepted because its target comes from the calling child session, so a run tool added later joins the set without an edit to the mechanism. `macro_run` additionally resolves the macro name against that repository's `.opencode/macros` store, so a project-tier macro of the target checkout starts as it does through `macro run --repo`. An omitted `repo` keeps the server's git toplevel as the scope.

The run answer's continuation sentence is the one place a tool answer and its command diverge. `macro_run`'s tool answer names `macro_status` with the run id and the run's repository, because the tool surface has no `macro` executable to run, while the `run` command and the CLI keep `check with macro status <run> --repo <dir>` for their terminal reader. The tool/command parity test compares the rendered body of each pair and exempts that continuation, so the shared renderers stay byte-equal while the audience split stays deliberate; a guard test fails any tool answer that carries a runnable `macro <verb>` invocation, so a later copy of the CLI hint into a tool surfaces as a test failure.

The empty answer discloses what it searched, because a bare `no runs found` reads as a true negative to an agent whose run lives elsewhere. `searchedRepo` in [`snapshot.ts`](../../harness-plugins/opencode_v2/macro-loop/src/snapshot.ts) appends `in <repo>; macro_registry lists runs across every repository` to the `no runs` text from `formatRunList`, the `no runs found` error from `service.ts`'s `status`, the `no run matches '<id>'` text from `resolveRun`, and the repository-filtered empty answer [`registry.ts`](../../harness-plugins/opencode_v2/macro-loop/src/registry.ts)'s `queryRegistry` sets on the report that `formatRegistryReport` renders. The tool, the command, and the CLI share those renderers, so the disclosure reaches all three from one implementation, and `macro_status`'s description states that the lookup is repository-scoped and that `repo` widens it.

## Related concepts

- [Macro-loop lane isolation](macro-loop-lane-isolation.md): the worktree and branch a lane runs in, which is what the registry's worktree-to-main-repository match reports.
- [Macro-loop step bounds and retry budget](macro-loop-bounds-and-retry-budget.md): the bound whose elapsed time the detail block renders.
- [OpenCode plugin loading](opencode-plugin-loading.md): how the harness package that hosts the registry is deployed.

## Derived from

- `harness-plugins/opencode_v2/macro-loop/src/registry.ts`: the store, entry shape, liveness labels, sorting, filters, and formatters.
- `harness-plugins/opencode_v2/macro-loop/src/run.ts` and `src/tick.ts`: the two publish points.
- `harness-plugins/opencode_v2/macro-loop/src/state.ts` and `src/snapshot.ts`: the flat scheduling position and the display walk into a live `do` iteration.
- `harness-plugins/opencode_v2/macro-loop/src/ticker.ts`: the per-cycle prune.
- `harness-plugins/opencode_v2/macro-loop/src/service.ts`: the registry query and its disk fallback merge.
- `harness-plugins/opencode_v2/macro-loop/src/gui.tsx`, `src/summary.ts`, and `src/rpc.ts`: the desktop bar and flyout, their pure builders, and the `summary` and `runs` RPC methods.
- `harness-plugins/opencode_v2/macro-loop/README.md`: the shipped description of the tool, command, and CLI.
