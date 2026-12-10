---
description: "Make the dry-run preview resolve a do loop's selector and print its work items, so a do-based macro previews the tasks it would drive instead of an empty set."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-10T14:16:02Z
updated: 2026-12-10T19:19:46Z
status: implemented
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Preview a do loop's work set

## Goal

The dry-run preview prints the work items a `do`-based macro would drive, so `macro run --dry-run`, `/macro run … --dry-run`, and `macro_run` with `dry_run` true answer "which tasks would this run take" for a `do` macro the way they already answer it for a `foreach` macro. A `do` selector that matches nothing keeps printing no item line, so an empty work set and a resolved one stay distinguishable.

## Context

- `src/run.ts`'s `dryRun` parses the spec, resolves the parameter set, and calls `expand`; `formatDryRun` then prints `macro <name> agent <agent>`, `steps N`, and one `item <id>` line per entry of `expansion.workSet`.
- `src/expander.ts`'s `collectDrafts` resolves a `foreach` selector while expanding (the `resolveSelector` call in its `foreach` branch) and records the items in `workSet`. Its `do` branch pushes the loop placeholder and returns without resolving, because a `do` re-resolves its selector once per iteration at run time, in `src/do-loop.ts`.
- The consequence: for a `do`-based macro the preview prints `steps 1` and no item line whatever the selector matches. Observed on `.opencode/macros/macro-backlog-driver.macro`, whose `tasks(scope=harness-plugins/opencode_v2/macro-loop)` selector matched six live tasks while the preview listed none.
- The shipped preview was proven only over a `foreach` fixture: [the dry-run preview task](archive/macro-loop_dry-run-preview.md) builds its acceptance on `single-task-implement-audit.macro`, whose work set comes from a `foreach`.

## Approach

1. **Resolve the preview's `do` selectors.** In `dryRun`, after `expand` has run, read each top-level `do` placeholder instance's `do.selector` from `expansion.instances` and resolve it against the repo with `resolveSelector`. The top-level placeholder is the one whose `frames` is empty: a `do` inside a `repeat` carries the enclosing round frame (`r1`, `r2`) and a `do` inside a `foreach` carries the item frame (`t1`), so the `frames.length === 0` predicate selects the outermost `do` and only it. That is the same substituted selector `src/do-loop.ts`'s `doItems` resolves at run time for a repository selector, because `collectDrafts` stores it as `substituteSelector(node.selector, ctx)`; resolving the parsed AST's raw selector instead leaves `$name` unexpanded, so `do tasks(scope=$scope_arg)` would print no item line while the run drives N. A `picked()` selector is the exception: `doItems` reads the task a `pick` step stored in `state.picked` instead of calling `resolveSelector`, so at preview time no `pick` has run and the preview prints no item line for it. Leave the real run untouched: a run still re-resolves its selector per iteration, and the preview is a snapshot of the work set at preview time.
2. **Render the resolved items through the one formatter.** Extend `formatDryRun` to take the previewed items, and pass them from `dryRun`, so `src/cli.ts`, `src/command.ts`, and `src/tool.ts` keep printing one identical text. Keep the existing `item <id>` line shape and the repo-relative path order `resolveSelector` already returns.
3. **Keep the preview side-effect free.** The preview continues to create no run directory and write no state; resolving the selector reads the repository and writes nothing.
4. **Keep the existing `foreach` output byte-identical**, so the text the shipped preview pinned does not move.

**Out of scope:** resolving a `do` selector nested inside another loop, whose selector can reference the enclosing item and so needs that item's binding; the preview prints the outermost work set. The `steps N` line keeps its expanded-instance meaning, so a `do` macro still reports one placeholder step beside its item list.

## Acceptance

- A test previews a `do`-based macro over a temporary repository whose `tasks/` holds task files matching the selector, and asserts one item line per matching task in the `item <id>` shape `## Approach` step 2 fixes (the task stem for a `tasks(...)` selector), in repo-relative path order, after the `steps` line.
- A test previews the same `do`-based macro over a temporary repository with no matching task and asserts the text carries the `steps` line and no `item` line, so the resolved and empty cases are distinguishable.
- A test previews a `do`-based macro whose selector takes its scope from a declared parameter (`do tasks(scope=$scope_arg)`), passes that parameter, and asserts one `item <id>` line per matching task, so a parameterized `do` selector resolves in the preview the way the run resolves it.
- A test previews a `do`-based macro whose selector is `do files(glob=…)`, over a temporary repository holding two matching files, and asserts one `item <path>` line per matching file in repo-relative path order after the `steps` line, so a `do` selector other than `tasks(...)` previews its work set instead of an empty one.
- A test asserts the preview leaves no `.macro-loop` run root behind, in the `expect(existsSync(join(repo, ".macro-loop"))).toBe(false)` form the shipped preview tests already use.
- A test asserts the `foreach` preview text is unchanged against the fixture the shipped preview recorded, so the new resolution path adds a `do` case without moving the `foreach` output.
- A test pins the `stacked-task-loop.macro` preview text over a temporary repository holding two matching task files, recorded from the unchanged preview before the change, and asserts it byte-for-byte — the `steps` line plus one `item a_task` and one `item b_task` line — so the `tasks(...)` foreach shape, where the printed id is the task stem, is proven not to move.
- A test previews a macro whose only loop is a `do` inside `repeat max_rounds=2` and asserts the preview carries the `steps` line and no `item` line, so the `frames.length === 0` predicate leaves a repeat-nested `do` out of the outermost work set instead of adding one item line per expanded round.
- A test asserts `macro_run` with `dry_run` true and the `/macro run … --dry-run` command return the same text as the CLI for a `do`-based macro, the parity shape the shipped preview's command-versus-CLI test uses.
