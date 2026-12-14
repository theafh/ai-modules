---
description: "Make make test run only the surfaces a change touches, add make test-full, fold the harness plugin packages in, rename plugin-test to test-packages, and prove the selector."
scope: tests
created: 2026-12-08T15:56:08Z
updated: 2026-12-14T02:04:48Z
status: ready
reported-by: Andreas Hoffmann
---

# Run only the changed surfaces from make test, with a full gate beside it

## Goal

`make test` runs the lint pass plus only the test surfaces the current change
touches: the matching `tests/` harness and the matching harness plugin package.
`make test-full` runs every surface. A focused plugin change finishes in about
two to three minutes instead of the measured fifteen to eighteen, and a focused
skill change in under a minute.

The selector is conservative and fail-safe: an unknown path, a shared file, an
unresolvable base, the default branch, or a selection with nothing in it runs
the full gate. `make test-list` prints the base commit, the changed paths, the
selected surfaces and packages, and which fail-safe rule fired. `make
plugin-test` is renamed `test-packages` and kept as an alias.

## Context

- [`tests/run_all.sh`](../tests/run_all.sh) runs every harness surface serially
  in one `while` loop through `run_file`. `bash tests/run_all.sh --list` lists
  every harness surface plus `lib`.
- The full gate was measured on 2026-12-08 during the macro review: it started
  at 15:17:11 and returned passing 27 of 27 surfaces around 15:35, so roughly 15
  to 18 minutes. Single surfaces are much cheaper: `lint_frontmatter` took 32s
  real with 4.5s user and 13s sys (fork-bound), and `git_commit` took 11s.
- [`Makefile`](../Makefile) has `test:` running `bash tests/run_all.sh` and
  `plugin-test:` running `cd harness-plugins/opencode_v2 && bun install
  --frozen-lockfile && bun run test && bun run typecheck`. The workspace script
  in [`harness-plugins/opencode_v2/package.json`](../harness-plugins/opencode_v2/package.json)
  chains every package in that file's `workspaces` list, so `plugin-test` cannot
  scope to one package.
- `make test` is deliberately Bun-free today (`TESTING.md` `### Harness plugin
  packages`). Once it composes the package gate, that promise holds for a change
  whose selection names no package and does not force the full gate, and the
  docs must say so.
- Many harnesses source the shared helpers under `tests/lib/` (for example
  `tests/agent_spinner/script_tests/run.sh` and
  `tests/git_review/script_tests/run.sh`), so a `tests/lib/**` change must select
  the full gate.
- [`tests/lib/test_run_all_gate.py`](../tests/lib/test_run_all_gate.py) already
  checks the gate's `--list` coverage and stages synthetic harnesses; it is the
  home for the selector cases.
- The finished [single-gate task](archive/tests_single-deterministic-gate.md)
  created the aggregate gate this task extends; it is not re-opened here.
- No CI workflow exists in the repository, so the local entry points are the
  only gate a reviewer can build from.
- The repo rules and `TESTING.md` name `make test` as the default reading of
  "run the tests"; the wiki page
  [`verification-surfaces.md`](../wiki/concepts/verification-surfaces.md) now
  carries a `## The plugin-package surface` section that this change rewrites.

## Approach

1. **Put the mapping in a pure helper.** A function under `tests/lib/` takes the
   changed paths, the discovered harness names, the harness-to-package map,
   and the skill→harnesses relation, and returns the selected harness names,
   package names, whether lint runs, whether the full gate is forced, and the
   forcing reason. The caller supplies the discovery, so the helper tests need
   no repository. The caller builds the skill→harnesses relation in that same
   discovery pass: one scan over each harness's tracked files — the paths
   `git ls-files` reports under that harness's `script_tests/` and `evals/` —
   records which `plugins/<plugin>/skills/<skill>/` paths it references, so the
   helper still reads no repository and the relation is measured rather than
   hardcoded. The scan reads tracked files only, so the gitignored run-output
   trees a harness regenerates — `workspace/`, `scratch/`, `.eval_cache/`, and
   `results/` — stay out of the relation.

2. **Map by path prefix, and fall back to full.** The rules are prefix-only and
   the first match wins; there is no per-path reader discovery, glob matching, or
   per-fixture citation (the step-1 skill→harnesses scan is the one permitted
   read):
   - `tests/lib/**`, `tests/run_all.sh`, `Makefile`, `toolchain.conf`,
     `scripts/**` → full.
   - `tests/<name>/**` → the `<name>` harness.
   - `deployment/**` → the `deployment` harness.
   - `harness-plugins/<harness>/<package>/**` → that package.
   - `harness-plugins/<harness>/{package.json,bun.lock,tsconfig*.json}` → every
     package under that harness.
   - `plugins/<plugin>/skills/<skill>/**` → the skill→harnesses relation is
     checked inside this rule before `tests/<skill>` is selected: full when the
     supplied relation lists more than one harness for that skill, because the
     skill's own harness alone does not prove the shared behaviour; otherwise
     `tests/<skill>` when that harness exists, otherwise full. The relation is
     measured, not illustrated: `git_review` is exercised by `tests/git_review`
     and by `tests/git_auto_review`, which asserts on `git_review/SKILL.md`'s
     headings and tag set; `task` is exercised by `tests/task`,
     `tests/task_auto_check`, and `tests/update_features`.
   - `plugins/<plugin>/**` outside a skill directory → full.
   - `styles/**` → full. A style's proof is its behavioral eval, which the
     deterministic gate never runs, so no harness selection proves it. Keep it
     on the fail-safe path instead of letting the docs catch-all silently drop
     it.
   - Markdown and other docs → lint only.
   - Anything else → full.
   - Lint always runs. A selection with no harness and no package is full unless
     every changed path was docs, in which case it is lint only.

3. **Add the selector to the gate.** Extend `tests/run_all.sh` with
   `--changed [BASE]`, `--all`, and `--list-selected`. Resolve the base as the
   merge-base of `HEAD` with `origin/main` (or the upstream when set), add the
   working-tree and untracked files, and fall back to `--all` when the base is
   missing, when `HEAD` is the default branch, or when the changed-path set is
   empty (a docs-only change is not an empty changed-path set; step 2's docs
   carve-out governs it).
   Print the selection report on every `--changed` and `--all` run, before any
   surface runs, and again under `--list-selected`, whose only difference is that
   it prints the report and exits 0 without running a surface; the selection it
   resolves is identical to the plain `--changed` run's, so the two never
   disagree. `--list-selected` without `--changed` or `--all` is a usage error,
   which keeps a standalone invocation from resolving an empty changed set and
   forcing the full gate. The report lines are fixed: `base: <commit>` (or
   `base: unresolved`), one `changed: <path>` line per changed path, `harness:
   <name>[,<name>…]` or `harness: none`, `packages: <name>[,<name>…]` or
   `packages: none`, `lint: yes`, and `forced: <reason>` or `forced: none` when no
   fail-safe rule fired. Keep `--list` and `--surface` unchanged.

4. **Compose the gates in the Makefile.** Add `test-packages` with an optional
   `PKG=<name>` that runs that package's `bun test` and `tsc --noEmit`, and with
   no `PKG` runs the workspace. Every `test-packages` run, scoped or
   workspace-wide, first runs `bun install --frozen-lockfile` once from the
   `harness-plugins/opencode_v2` workspace root, so a clean checkout resolves each
   package's `typescript`, `@types/bun`, and `@opencode/*` dependencies before any
   test runs; `PKG` scopes which packages' `bun test` and `tsc --noEmit` run, not
   whether the install runs. `test-packages` takes no selector flag and never
   resolves the changed set itself. Rename `plugin-test` to `test-packages` and
   keep `plugin-test` as an alias that prints a one-line deprecation note. Define
   `test` as `bash tests/run_all.sh --changed` for the harness side, then one
   `$(MAKE) test-packages PKG=<name>` per package the selector reports, then
   `$(MAKE) lint`; `test-full` as `tests/run_all.sh --all` plus `test-packages`
   plus `make lint`; and `test-list` as `bash tests/run_all.sh --changed --list-selected`, the same report `test`'s own `--changed` run prints. The selector's
   `--list-selected` output is the only channel from `tests/run_all.sh` to the
   package gate: it prints a `packages:` line naming the selected packages, and
   `test` reads the names after that prefix and invokes the package gate once
   per name, nothing when the list is empty. When a fail-safe rule forces the
   full gate, that line names every package, so `test` covers what `test-full`
   does. In the same Makefile edit, update the file's own surfaces: the target
   header comment block (the `make test` line, the `make plugin-test` line, and
   the `Tooling required for plugin-test: bun.` line), the `##` help strings on
   the `test` and `plugin-test` recipe lines, and the `##` help strings on the
   new `test-full`, `test-packages`, and `test-list` targets, and add `test-full`, `test-packages`, and `test-list` to the existing
   `.PHONY` block while keeping every current entry, so no new target is left
   unlisted and shadowable by a same-named file.

5. **Test the selector.** Extend `tests/lib/test_run_all_gate.py` with exact-set
   unit cases for every rule in step 2, including the fail-safe rules
   (`tests/lib/**` → full, unknown path → full, empty selection → full), and
   with integration cases in a scratch git repository that prove the base
   resolution, the default-branch fallback, the untracked-file inclusion, and
   the `--list-selected` output. Assert the returned set exactly, so an
   under-selection fails. Stage the selector helper in the synthetic scratch
   trees: `synthetic_listing` and `fail_closed_tree` copy the gate with
   `shutil.copy(SCRATCH_GATE, tests / "run_all.sh")` and create an empty
   `tests/lib`, so also copy the helper file the gate loads into that scratch
   `tests/lib/`, the same way the gate is copied, so the synthetic and
   fail-closed cases keep loading it.

6. **Rewrite the docs.** In `TESTING.md`, rewrite `### Harness plugin packages`,
   the first paragraph and the gate-selection paragraph in `## Coverage
   Expectations`, and `## Running Tests` so they state: `make test` is changed-only and includes
   the matching package and lint, `make test-full` is the pre-merge and
   cross-cutting gate, `make test-packages` is the package gate, `plugin-test`
   is a deprecated alias, and the Bun-free promise holds for a change whose
   selection names no package and does not force the full gate. Update the "when
   the user says tests" bullet and
   the Bun bullet in the repo rules to the new meanings, and rewrite the
   `**Default / "run the tests"` bullet in place in `tests/AGENTS.md` and
   `tests/CLAUDE.md` — the twin operating guides under `tests/`, which both still
   say `make test` runs `tests/run_all.sh` over every harness — so each names the
   changed-only `make test`, `make test-full`, and `make test-packages`, with the
   bullet text identical in both files. Rewrite the wiki page's
   `## The plugin-package surface` section, bump its `updated:`, and append one
   `update` entry to `wiki/log.md`. Also rewrite the `make test` lines in the
   repo-root `README.md` (the `### Tests` paragraph and the Makefile-target
   comment block's `make test` line) and the `run_all.sh` layout comment in
   `tests/README.md`, which still call `make test` the aggregate gate, so they
   state the changed-only meaning and name `test-full` and `test-packages`.
   Rewrite every per-harness `README.md` whose text states that `make test`
   runs every deterministic surface. The files measured at freeze time are the
   ones named below: in
   `tests/ai_instruction_formatting/README.md` replace "`tests/run_all.sh`
   discovers this harness at run time, so `make test` runs it with every other
   deterministic surface" with a sentence saying `make test` runs this harness
   when a change touches it and `make test-full` runs every surface; in
   `tests/update_features/README.md` change the layout comment "deterministic
   entrypoint (`make test` runs it)" to "(`make test` runs it when a change
   touches this harness)" and the "the aggregate `tests/run_all.sh` gate
   discovers" line to "the `tests/run_all.sh` gate discovers".

7. **Do not parallelise the full gate here.** Record in `TESTING.md` that the
   full gate is unchanged and that parallelism is a separate improvement.

8. **Build the measurement tree in a throwaway clone.** Produce the
   implementation commit the timing record needs without writing to this
   repository: `git clone` this checkout into a temporary directory outside the
   repo, copy the working-tree implementation over the clone's files (`Makefile`,
   `tests/run_all.sh`, `tests/lib/**`, and the docs edits), commit it there,
   create the local branch `measure-base` at that commit, branch `measure-run`
   from it, and set `measure-base` as `measure-run`'s upstream. Every timed run
   happens in that clone, so no commit, branch, or ref lands in this repository
   and `git_commit` stays user-gated. That clone is also the proof venue for the
   changed-only selection items. `measure-run` is checked out (not the default
   branch) with `measure-base` as its upstream, while this checkout's `HEAD` on
   `main` would force the full gate and prove nothing about the selector.
   Acceptance items 1, 2, 4 and 5 are therefore proven in that clone, one case at
   a time, each with exactly one file changed in its working tree and each
   labelled with the selection report it must produce: the file under
   `harness-plugins/opencode_v2/macro-loop/src/` for item 1, a change touching
   one package, so `make test-list` reports a focused selection with no forcing
   reason; the file under `plugins/ai_dev/skills/git_commit/` for item 2,
   likewise focused with no forcing reason; one root-level documentation file for
   item 4, reporting lint only with no forcing reason; and
   `styles/natural-language.md` for item 5, reporting `forced: styles` and a
   full-gate run, which proves the styles fail-safe fires with its reason;
   each case returns the tree to `measure-base` before the next, and the plugin
   case is the same tree and run item 11 times.

**Out of scope:** The `make hooks-install` pre-push hook is dropped by the operator and is not delivered by this task; no sibling task carries it.

## Acceptance

1. With one file changed under `harness-plugins/opencode_v2/macro-loop/src/`,
   `make test-list` prints the base commit, that changed path, `harness: none`,
   `packages: macro-loop`, `lint: yes`, and no forcing reason; `make test` runs
   only that package plus lint and completes in under three minutes, and every
   package-gate invocation it makes is `PKG=macro-loop` alone, with no
   workspace-wide `bun run test`.
2. With one file changed under `plugins/ai_dev/skills/git_commit/` (a skill
   exactly one harness exercises), `make test` selects the `git_commit` harness
   and lint only.
3. With a file changed under `tests/lib/`, with an unknown path, with an empty
   changed set, with an unresolvable base, and with `HEAD` on `main`, `make test`
   selects the full gate and `make test-list` names the forcing condition.
   The `tests/lib/`, unknown-path, and empty-changed-set cases are the unit
   cases step 5 adds; the unresolvable-base and `HEAD`-on-`main` cases run in
   the scratch git repository that step 5's integration cases stage, so no
   commit, branch, or ref is created in this checkout. With a file changed under
   `plugins/ai_dev/skills/git_review/` (exercised by both `tests/git_review` and
   `tests/git_auto_review`), `make test` selects the full gate and `make
   test-list` names the shared-skill forcing reason.
4. With only a root-level documentation file that no prefix rule matches (for
   example `README.md`) changed, `make test` runs `make lint` and no harness or
   package surface.
5. With only `styles/natural-language.md` changed, `make test` selects the full
   gate and `make test-list` names the styles rule.
6. `make test-full` runs every harness surface and every package, and `make
   test-packages PKG=macro-loop` runs that package's `bun test` and
   `tsc --noEmit` and no other package's.
7. `make plugin-test` still runs the package gate and prints a deprecation note.
8. `tests/lib/test_run_all_gate.py` carries the selector cases with exact-set
   assertions, including the fail-safe rules, and fails when the map
   under-selects; the whole `tests/lib` surface stays green.
9. `TESTING.md`, the repo rules, `README.md`, `tests/README.md`,
   `tests/ai_instruction_formatting/README.md`,
   `tests/update_features/README.md`, `tests/AGENTS.md`,
   `tests/CLAUDE.md`, and
   `wiki/concepts/verification-surfaces.md` state the changed-only and full
   gates, the package gate, the alias, and the narrowed Bun-free promise; the
   `make test` / `aggregate deterministic gate` / "runs it with every other
   deterministic surface" wording in `README.md`, `tests/README.md`,
   `tests/ai_instruction_formatting/README.md`, and
   `tests/update_features/README.md` is gone; no aggregate-gate wording remains
   in `TESTING.md`; the
   `Default / "run the tests"` bullet in `tests/AGENTS.md` and
   `tests/CLAUDE.md` names `make test`, `make test-full`, and `make
   test-packages`, its stale `over every harness` wording is gone from both, and
   the bullet text is identical in the two files; the wiki `updated:` and
   `wiki/log.md` entry are present, and `make lint` is clean.
10. With `harness-plugins/opencode_v2/node_modules` removed, `make test-packages
    PKG=macro-loop` reinstalls from the committed lockfile and then completes
    `bun test` and `tsc --noEmit` for `macro-loop` alone; the same run on that
    tree without the install step fails to resolve `typescript`.
11. `wiki/concepts/verification-surfaces.md` records the timing measurement for
    both focused changes. Each timed run uses the throwaway clone that
    `## Approach`'s **Build the measurement tree in a throwaway clone** step
    builds: its commit already contains the whole implementation (`Makefile`,
    `tests/run_all.sh`, and `tests/lib/**` included), `measure-base` names that
    commit, the checked-out `measure-run` branch (not the default branch) has
    `measure-base` as its upstream, dependencies are installed, and exactly one
    file is changed in the working tree: the
    file named in item 1 for the three plugin runs and the file named in item 2
    for the three skill runs. The selector's base is the merge-base of `HEAD`
    with the upstream, which is `measure-base`, so the changed set is that one
    file; run `make test-list` first and confirm it reports that base commit,
    that single changed path, the focused selection, and no forcing reason. Run
    `make test` three times on the plugin tree and three times on the skill
    tree, recording for each run its date, the `make test-list` base commit, the
    exact command `make test`, its wall-clock duration, and its selected
    surfaces beside the full-gate baseline in `## Context`. All three runs
    finish within the budget
    item 1 states for the plugin change and within the `## Goal`'s under-a-minute
    budget for the skill change. When a run exceeds its budget, the record keeps
    that duration and its selection, the run is repeated once, and a confirmed
    overrun is reported to the user as a miss against the `## Goal` budget, so
    the recorded numbers stand in place of the hoped-for ones.

12. `make help` lists `test-full`, `test-packages`, and `test-list`, each with its
    help text, and the `test` and `plugin-test` help strings state the
    changed-only and deprecated-alias meanings; the `Makefile` header comment
    block's `make test` line no longer calls it the every-surface gate, its
    `make plugin-test` line names `test-packages` and the alias, and its
    `Tooling required for plugin-test: bun.` line is updated to match; and
    `.PHONY` names `test`, `test-full`, `test-packages`, `test-list`, and
    `plugin-test` beside every target the block named before this change.
