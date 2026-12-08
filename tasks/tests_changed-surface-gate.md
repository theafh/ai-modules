---
description: "Make make test run only the surfaces a change touches, add make test-full, fold the harness plugin packages in, rename plugin-test to test-packages, and prove the selector."
scope: tests
created: 2026-12-08T15:56:08Z
updated: 2026-12-08T21:10:00Z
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
   Print the base commit, the selection, and which of those conditions forced
   the full gate. Keep `--list` and `--surface` unchanged.

4. **Compose the gates in the Makefile.** Add `test-packages` with an optional
   `PKG=<name>` that runs that package's `bun test` and `tsc --noEmit`, and with
   no `PKG` runs the workspace. Rename `plugin-test` to `test-packages` and keep
   `plugin-test` as an alias that prints a one-line deprecation note. Define
   `test` as `tests/run_all.sh --changed` plus `test-packages --changed` plus
   `make lint`; `test-full` as `tests/run_all.sh --all` plus `test-packages`
   plus `make lint`; and `test-list` as the selection report.

5. **Install the hook only on request.** Add `make hooks-install` that writes
   `.git/hooks/pre-push` to run `make test`. It refuses to overwrite an existing
   hook unless `FORCE=1`, and it never installs implicitly.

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
   the Bun bullet in the repo rules to the new meanings. Rewrite the wiki page's
   `## The plugin-package surface` section, bump its `updated:`, and append one
   `update` entry to `wiki/log.md`.

8. **Do not parallelise the full gate here.** Record in `TESTING.md` that the
   full gate is unchanged and that parallelism is a separate improvement.

## Acceptance

1. With one file changed under `harness-plugins/opencode_v2/macro-loop/src/`,
   `make test-list` prints the base commit, `harness: none`,
   `packages: macro-loop`, `lint: yes`, and no forcing reason; `make test` runs
   only that package plus lint and completes in under three minutes.
2. With one file changed under `plugins/ai_dev/skills/git_review/`,
   `make test` selects the `git_review` harness and lint only.
3. With a file changed under `tests/lib/`, with an unknown path, with an empty
   changed set, with an unresolvable base, and with `HEAD` on `main`, `make test`
   selects the full gate and `make test-list` names the forcing condition.
4. With only markdown changed, `make test` runs `make lint` and no harness or
   package surface.
5. `make test-full` runs every harness surface and every package, and `make
   test-packages PKG=macro-loop` runs only that package's `bun test` and
   `tsc --noEmit`.
6. `make plugin-test` still runs the package gate and prints a deprecation note.
7. `tests/lib/test_run_all_gate.py` carries the selector cases with exact-set
   assertions, including the fail-safe rules, and fails when the map
   under-selects; the whole `tests/lib` surface stays green.
8. `make hooks-install` writes an opt-in `pre-push` hook that runs `make test`,
   refuses to overwrite an existing hook without `FORCE=1`, and installs no hook
   implicitly.
9. `TESTING.md`, the repo rules, and `wiki/concepts/verification-surfaces.md`
   state the changed-only and full gates, the package gate, the alias, and the
   narrowed Bun-free promise; the wiki `updated:` and `wiki/log.md` entry are
   present, and `make lint` is clean.
