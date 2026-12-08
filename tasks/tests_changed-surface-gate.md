---
description: "Make make test run only the surfaces a change touches, add make test-full, fold the harness plugin packages in, rename plugin-test to test-packages, and prove the selector."
scope: tests
created: 2026-12-08T15:56:08Z
updated: 2026-12-08T22:30:02Z
status: checked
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
  in one `while` loop through `run_file`. `bash tests/run_all.sh --list` shows
  about 25 harnesses plus the `lib` surface.
- The full gate was measured on 2026-12-08 during the macro review: it started
  at 15:17:11 and returned passing 27 of 27 surfaces around 15:35, so roughly 15
  to 18 minutes. Single surfaces are much cheaper: `lint_frontmatter` took 32s
  real with 4.5s user and 13s sys (fork-bound), and `git_commit` took 11s.
- [`Makefile`](../Makefile) has `test:` running `bash tests/run_all.sh` and
  `plugin-test:` running `cd harness-plugins/opencode_v2 && bun install
  --frozen-lockfile && bun run test && bun run typecheck`. The workspace script
  in [`harness-plugins/opencode_v2/package.json`](../harness-plugins/opencode_v2/package.json)
  chains all four packages, so `plugin-test` cannot scope to one package.
- `make test` is deliberately Bun-free today (`TESTING.md` `### Harness plugin
  packages`). Once it composes the package gate, that promise holds for changes
  that do not touch `harness-plugins/**`, and the docs must say so.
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

1. **Put the mapping in a pure helper.** A function under `tests/lib/` takes a
   list of changed paths and returns the selected harness names, package names,
   whether lint runs, whether the full gate is forced, and the forcing reason.
   Keep git and filesystem discovery in the caller so the helper tests need no
   repository.

2. **Map by path prefix, and fall back to full.** The rules are prefix-only and
   the first match wins; there is no reader discovery, glob matching, or
   per-fixture citation:
   - `tests/lib/**`, `tests/run_all.sh`, `Makefile`, `toolchain.conf`,
     `scripts/**` → full.
   - `tests/<name>/**` → the `<name>` harness.
   - `deployment/**` → the `deployment` harness.
   - `harness-plugins/<harness>/<package>/**` → that package.
   - `harness-plugins/<harness>/{package.json,bun.lock,tsconfig*.json}` → every
     package under that harness.
   - `plugins/<plugin>/skills/<skill>/**` → `tests/<skill>` when that harness
     exists, otherwise full.
   - `plugins/<plugin>/**` outside a skill directory → full.
   - Markdown and other docs → lint only.
   - Anything else → full.
   - Lint always runs. A selection with no harness and no package is full unless
     every changed path was docs, in which case it is lint only.

3. **Add the selector to the gate.** Extend `tests/run_all.sh` with
   `--changed [BASE]`, `--all`, and `--list-selected`. Resolve the base as the
   merge-base of `HEAD` with `origin/main` (or the upstream when set), add the
   working-tree and untracked files, and fall back to `--all` when the base is
   missing, when `HEAD` is the default branch, or when the selection is empty.
   Print the base commit, the changed paths, the selection, and which of those
   conditions forced the full gate. Keep `--list` and `--surface` unchanged.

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
   plus `make lint`; and `test-list` as the selection report. The selector's
   `--list-selected` output is the only channel from `tests/run_all.sh` to the
   package gate: it prints a `packages:` line naming the selected packages, and
   `test` reads the names after that prefix and invokes the package gate once
   per name, nothing when the list is empty. When a fail-safe rule forces the
   full gate, that line names every package, so `test` covers what `test-full`
   does.

5. **Install the hook only on request.** Add `make hooks-install` that writes a
   `pre-push` hook into the hooks directory `git rev-parse --git-common-dir`
   reports (`<common-dir>/hooks`) — the shared repository's hooks, which in a
   linked worktree sit outside the worktree's own tree — to run `make test`. It
   refuses to overwrite an existing hook unless `FORCE=1`, and it never installs
   implicitly.

6. **Test the selector.** Extend `tests/lib/test_run_all_gate.py` with exact-set
   unit cases for every rule in step 2, including the fail-safe rules
   (`tests/lib/**` → full, unknown path → full, empty selection → full), and
   with integration cases in a scratch git repository that prove the base
   resolution, the default-branch fallback, the untracked-file inclusion, and
   the `--list-selected` output. Assert the returned set exactly, so an
   under-selection fails.

7. **Rewrite the docs.** In `TESTING.md`, rewrite `### Harness plugin packages`,
   the gate-selection paragraph in `## Coverage Expectations`, and
   `## Running Tests` so they state: `make test` is changed-only and includes
   the matching package and lint, `make test-full` is the pre-merge and
   cross-cutting gate, `make test-packages` is the package gate, `plugin-test`
   is a deprecated alias, and the Bun-free promise holds for changes that do not
   touch `harness-plugins/**`. Update the "when the user says tests" bullet and
   the Bun bullet in the repo rules to the new meanings, and rewrite the
   `**Default / "run the tests"` bullet in place in `tests/AGENTS.md` and
   `tests/CLAUDE.md` — the twin operating guides under `tests/`, which both still
   say `make test` runs `tests/run_all.sh` over every harness — so each names the
   changed-only `make test`, `make test-full`, and `make test-packages`, with the
   bullet text identical in both files. Rewrite the wiki page's
   `## The plugin-package surface` section, bump its `updated:`, and append one
   `update` entry to `wiki/log.md`.

8. **Do not parallelise the full gate here.** Record in `TESTING.md` that the
   full gate is unchanged and that parallelism is a separate improvement.

## Acceptance

1. With one file changed under `harness-plugins/opencode_v2/macro-loop/src/`,
   `make test-list` prints the base commit, that changed path, `harness: none`,
   `packages: macro-loop`, `lint: yes`, and no forcing reason; `make test` runs
   only that package plus lint and completes in under three minutes, and every
   package-gate invocation it makes is `PKG=macro-loop` alone, with no
   workspace-wide `bun run test`.
2. With one file changed under `plugins/ai_dev/skills/git_review/`,
   `make test` selects the `git_review` harness and lint only.
3. With a file changed under `tests/lib/`, with an unknown path, with an empty
   changed set, with an unresolvable base, and with `HEAD` on `main`, `make test`
   selects the full gate and `make test-list` names the forcing condition.
4. With only markdown changed, `make test` runs `make lint` and no harness or
   package surface.
5. `make test-full` runs every harness surface and every package, and `make
   test-packages PKG=macro-loop` runs that package's `bun test` and
   `tsc --noEmit` and no other package's.
6. `make plugin-test` still runs the package gate and prints a deprecation note.
7. `tests/lib/test_run_all_gate.py` carries the selector cases with exact-set
   assertions, including the fail-safe rules, and fails when the map
   under-selects; the whole `tests/lib` surface stays green.
8. `make hooks-install` writes an opt-in `pre-push` hook under the hooks
   directory reported by `git rev-parse --git-common-dir` that runs `make test`,
   refuses to overwrite an existing hook without `FORCE=1`, and installs no hook
   implicitly; run from this linked worktree, the hook lands in the shared
   repository's hooks rather than at a `<worktree>/.git/hooks` path.
9. `TESTING.md`, the repo rules, `tests/AGENTS.md`, `tests/CLAUDE.md`, and
   `wiki/concepts/verification-surfaces.md` state the changed-only and full
   gates, the package gate, the alias, and the narrowed Bun-free promise; the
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
    both focused changes: three timed `make test` runs on the plugin change from
    item 1 and three on the skill change from item 2, each on a tree holding only
    that one changed file with dependencies already installed, and each recorded
    with its date, command, wall-clock duration, and selected surfaces beside the
    full-gate baseline in `## Context`. All three runs finish within the budget
    item 1 states for the plugin change and within the `## Goal`'s under-a-minute
    budget for the skill change. When a run exceeds its budget, the record keeps
    that duration, its selection, and the slowest surface, the run is repeated
    once, and a confirmed overrun is reported to the user as a miss against the
    `## Goal` budget, so the recorded numbers stand in place of the hoped-for
    ones.
