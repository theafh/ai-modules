---
description: "Make make test select only the surfaces a change touches, add make test-full, fold the harness plugin packages into the same entry point, rename plugin-test to test-packages, and prove the selector."
scope: tests
created: 2026-12-08T15:56:08Z
updated: 2026-12-08T17:24:56Z
status: checked
reported-by: Andreas Hoffmann
---

# Run only the changed surfaces from make test, with a full gate beside it

## Goal

`make test` runs only the surfaces the current change touches, including the
matching harness plugin package, and `make test-full` runs every surface. A
focused plugin change finishes in about two to three minutes instead of the
observed fifteen to eighteen, and a focused skill change finishes in under a
minute, because the gate no longer pays for 25 unrelated harnesses.

The selector is itself tested, and it fails safe: a change to a shared file, an
unresolvable base, the default branch, or an empty changed set runs the full
gate rather than nothing. `make test` prints the base commit and the selected
surfaces, so under-selection is visible. `make plugin-test` is renamed
`test-packages` and kept as an alias, and the docs and wiki record the new gate
semantics.

## Context

- [`tests/run_all.sh`](../tests/run_all.sh) discovers every harness under
  `tests/` and runs the surfaces one after another in a single `while` loop
  through `run_file`, with no parallelism. `bash tests/run_all.sh --list` shows
  about 25 harnesses plus the `lib` surface.
- The full gate was measured during the macro review on 2026-12-08: it started
  at 15:17:11 and the review subagent reported it returned and passed 27 of 27
  surfaces around 15:35, so roughly 15 to 18 minutes. A single surface is much
  cheaper: `lint_frontmatter` took 32s real with 4.5s user and 13s sys, which is
  fork-bound, and `git_commit` took 11s.
- The heaviest harnesses by authored file count are `agent_spinner` (134),
  `git_auto_review` (115), `task_auto_check` (70), `git_review` (61), and `task`
  (60).
- [`Makefile`](../Makefile) has `test:` running `bash tests/run_all.sh` and
  `plugin-test:` running `cd harness-plugins/opencode_v2 && bun install
  --frozen-lockfile && bun run test && bun run typecheck`. The workspace script
  in [`harness-plugins/opencode_v2/package.json`](../harness-plugins/opencode_v2/package.json)
  chains all four packages, so `plugin-test` never scopes to one package.
- `make test` is deliberately Bun-free today: `TESTING.md` `### Harness plugin
  packages` states that a machine without Bun still reaches a clean gate. Once
  `make test` composes the package gate, that promise holds only for changes
  that do not touch `harness-plugins/**`, and the text must say so.
- Many harnesses source the shared helpers under `tests/lib/` (for example
  `tests/agent_spinner/script_tests/run.sh`, `tests/deployment/script_tests/run.sh`,
  `tests/git_auto_review/script_tests/run.sh`, and
  `tests/git_review/script_tests/run.sh`), so a `tests/lib/**` change reaches
  far beyond the `lib` surface and must select the full gate.
- [`tests/lib/test_run_all_gate.py`](../tests/lib/test_run_all_gate.py) already
  checks the gate's `--list` coverage against the tree and stages synthetic
  harnesses; it is the natural home for the selector cases.
- The finished [single-gate task](archive/tests_single-deterministic-gate.md)
  created the aggregate gate this task extends; it is not re-opened here.
- No CI workflow exists in the repository (no tracked `.github/` file and no
  other CI configuration), so the local entry points are the only gate a
  reviewer can build from.
- The repo rules' test rule and `TESTING.md` both currently name `make test` as
  the default reading of "run the tests" and treat the plugin packages as a
  separate gate. The wiki page
  [`verification-surfaces.md`](../wiki/concepts/verification-surfaces.md) now
  carries a `## The plugin-package surface` section that this change rewrites.

## Approach

1. **Extract the mapping into a testable helper.** Put the path-to-surface
   decision in a pure helper under `tests/lib/` that takes a list of changed
   paths and returns the selected harness surfaces and package names, with no
   git or filesystem discovery inside it. Keep discovery in the caller so the
   helper tests need no repository.

2. **Map conservatively.** The helper implements these rules, and anything it
   does not recognise selects the full gate:
   - `tests/lib/**`, `tests/run_all.sh`, `Makefile`, `toolchain.conf` → full.
   - `tests/<name>/**` → the `<name>` surface.
   - `deployment/**` → the `deployment` surface; `scripts/**` → full.
   - `plugins/<plugin>/skills/<skill>/**` → `tests/<skill>` when that harness
     exists, otherwise lint only.
   - `plugins/<plugin>/**` outside a skill directory → every harness whose
     skill lives in that plugin.
   - `harness-plugins/<harness>/<package>/**` → that package.
   - `harness-plugins/<harness>/{package.json,bun.lock,tsconfig*.json}` → every
     package under that harness.
   - Markdown and other docs → lint only.
   - An empty selection is never a pass; it selects full.

3. **Add the selector to the gate.** Extend `tests/run_all.sh` with
   `--changed [BASE]`, `--all`, and a `--list-selected` mode that prints the
   base commit, the changed paths, and the selected surfaces without running
   them. Keep `--list` and `--surface` unchanged. Resolve the base as the
   merge-base of `HEAD` with `origin/main` (or the upstream when set), add the
   working-tree and untracked files, and fall back to `--all` when the base is
   missing, when `HEAD` is the default branch, or when the changed set is empty.
   Print the base commit and the selection before running.

4. **Compose the package gate in the Makefile.** Add `test-packages` with an
   optional `PKG=<name>` that runs `bun run --cwd <name> test` and
   `typecheck`, and with no `PKG` runs the whole workspace. Rename `plugin-test`
   to `test-packages` and keep `plugin-test` as an alias that prints a
   one-line deprecation note. Add `test` as the changed-only composition of
   `tests/run_all.sh --changed` and `test-packages --changed`, and `test-full`
   as `tests/run_all.sh --all` plus `test-packages --all`. `test-packages
   --changed` selects the packages from the same changed-path list the harness
   selector uses, so one diff produces one selection.

5. **Install the hook on request.** Add `make hooks-install` that writes
   `.git/hooks/pre-push` to run `make test` (changed-only) and is opt-in; never
   install it implicitly. Document that a push with a cross-cutting change
   therefore runs the full gate.

6. **Test the selector.** Extend `tests/lib/test_run_all_gate.py` with unit
   cases for every rule in step 2, including the wide cases (`tests/lib/**` →
   full, unknown path → full, empty list → full), and with integration cases in
   a scratch git repository that prove the base resolution, the default-branch
   fallback, the untracked-file inclusion, and `--list-selected` output. A case
   must fail if the map under-selects, so assert the returned set exactly rather
   than a count.

7. **Rewrite the docs.** In `TESTING.md`, rewrite `### Harness plugin packages`,
   the gate-selection paragraph in `## Coverage Expectations`, and
   `## Running Tests` so they state: `make test` is changed-only and includes
   the matching package, `make test-full` is the pre-merge and cross-cutting
   gate, `make test-packages` is the package gate, `plugin-test` is a
   deprecated alias, and the Bun-free promise holds for changes that do not
   touch `harness-plugins/**`. In the repo rules, update the "when the user says
   tests" bullet and the Bun bullet to name `make test` and `make test-full`
   with their new meanings. Rewrite the wiki page's `## The plugin-package
   surface` section and its `## Related concepts` pointer, bump its `updated:`,
   and append one `update` entry to `wiki/log.md`.

8. **State the runtime honestly.** Do not parallelise the full gate in this
   task; record in `TESTING.md` that the full gate is unchanged and that
   parallelism is a separate improvement.

## Acceptance

1. With one file changed under `harness-plugins/opencode_v2/macro-loop/src/`,
   `make test --list-selected` (or the equivalent `run_all.sh` mode) prints the
   base commit and selects the `macro-loop` package and lint only, with no
   `tests/` surface, and running `make test` completes in under three minutes.
2. With one file changed under `plugins/ai_dev/skills/git_review/`,
   `make test` selects the `git_review` surface and lint only.
3. With a file changed under `tests/lib/`, with an unknown path, with an empty
   changed set, with an unresolvable base, and with `HEAD` on `main`, `make
   test` selects the full gate and prints which of those conditions forced it.
4. `make test-full` runs every surface and every package, and `make
   test-packages PKG=macro-loop` runs only that package's `bun test` and
   `tsc --noEmit`.
5. `make plugin-test` still runs the package gate and prints a deprecation note.
6. `tests/lib/test_run_all_gate.py` carries the selector cases and fails when
   the map under-selects; the whole `tests/lib` surface stays green.
7. `make hooks-install` writes an opt-in `pre-push` hook that runs `make test`,
   and no hook is installed without that command.
8. `TESTING.md`, the repo rules, and `wiki/concepts/verification-surfaces.md`
   state the changed-only and full gates, the package gate, the alias, and the
   narrowed Bun-free promise; the wiki `updated:` and `wiki/log.md` entry are
   present, and `make lint` is clean.
