---
description: "Make make test select only the surfaces a change touches, add make test-full, fold the harness plugin packages into the same entry point, rename plugin-test to test-packages, and prove the selector."
scope: tests
created: 2026-12-08T15:56:08Z
updated: 2026-12-08T20:37:41Z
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
   paths plus the discovered surface set, package names, and reader set from the
   caller, and returns the selected harness surfaces, the selected package names,
   and whether `make lint` is selected, with no git or filesystem discovery
   inside it. Keep discovery in the caller so the
   helper tests need no repository.

2. **Map conservatively.** The helper implements these rules, and anything it
   does not recognise selects the full gate:
   - `tests/lib/**`, `tests/run_all.sh`, `Makefile`, `toolchain.conf` → full.
   - `tests/<name>/**` → the `<name>` surface.
   - `scripts/**`, `deployment/**`, `plugins/<plugin>/.claude-plugin/**`,
     `plugins/<plugin>/.codex-plugin/**`, and both marketplace registrations
     (`.agents/plugins/marketplace.json`, `.claude-plugin/marketplace.json`) →
     full, because harnesses outside the owning surface read those paths:
     `tests/lib/micro_deploy.py`, `tests/charter_guardrail/script_tests/run.sh`,
     and the `tests/deployment/script_tests/*` runners read
     `deployment/deployment.sh`; `tests/lib/plugin_version.sh`,
     `tests/deployment/script_tests/style_run.sh`,
     `tests/guardrail_audit/script_tests/run.sh`,
     `tests/charter_guardrail/script_tests/run.sh`,
     `tests/task_auto_check/script_tests/run.sh`, and
     `tests/agent_spinner/script_tests/run.sh` read a plugin manifest or a
     marketplace registration.
   - `plugins/<plugin>/skills/<skill>/scripts/**` → full, because harnesses
     beyond the skill's own read a bundled script: `tests/ai_instruction_formatting`,
     `tests/language_humanizer`, `tests/git_auto_review`, `tests/task_auto_check`,
     `tests/agent_spinner`, and `tests/wiki/layer1/family_inheritance_contract.py`
     read `plugins/ai_dev/skills/ai_instruction_formatting/scripts/lint_pseudo_xml.py`.
   - `plugins/<plugin>/skills/<skill>/**` outside `scripts/` → the `tests/<skill>`
     surface when that harness exists, plus every harness that reads or asserts
     the changed path itself. The caller builds that reader set in the same
     discovery pass that finds the surfaces and packages, and passes it to the
     helper, which keeps no filesystem discovery of its own. A harness reads a
     changed path when one of its authored files names that path as a literal
     string or as a glob that matches it; a change to one file of a skill does
     not select a harness that reads a different file of the same skill. Root
     discovery counts only for a `SKILL.md` change: a harness that walks the
     repository root for skills (`tests/skill_doctor`) is selected for every
     `SKILL.md` change, while `tests/lib/micro_deploy.py`'s dynamic skill walk
     is not a reader of each `SKILL.md` and does not select the full gate. A
     `tests/lib/` file that names the changed path selects the full gate,
     because that helper reaches every harness that sources it. A skill file
     with neither its own harness nor any reader selects lint only.
   - `plugins/<plugin>/**` outside a skill directory, other than the manifest and
     registration paths above → every harness whose skill lives in that plugin.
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
   Print the base commit and the selection before running, and when the selection
   is the full gate, print which rule forced it: the matched full-gate path rule
   (a shared path or an unrecognised path) or the fallback condition (a missing
   base, `HEAD` on the default branch, or an empty changed set).

4. **Compose the package gate in the Makefile.** Add `test-packages` with an
   optional `PKG=<name>` that runs `bun run --cwd <name> test` and
   `typecheck`, and with no `PKG` runs the whole workspace. Rename `plugin-test`
   to `test-packages` and keep `plugin-test` as an alias that prints a
   one-line deprecation note. Add `test` as the changed-only composition of
   `make lint`, `tests/run_all.sh --changed`, and the package half Make resolves
   from that same changed-path list, and `test-full` as `make lint` plus
   `tests/run_all.sh --all` plus the whole-workspace package gate
   (`test-packages` with no `PKG`). `make lint` is a selected surface: a docs-only change
   runs `make lint` alone and no harness or package surface, and that run is a
   pass, so step 2's "lint only" is a non-empty selection rather than the empty
   set that forces the full gate. When the selector resolves the change to the
   full gate (a shared-file change, an unresolvable base, `HEAD` on the default
   branch, or an empty changed set), `make test` runs the `test-full`
   composition, so the package half escalates with the harness half instead of
   being skipped. `test-packages` takes only `PKG=<name>`: the `test` recipe
   resolves the selected packages from the same changed-path list the harness
   selector uses and calls `test-packages PKG=<name>` once per selected package,
   calling bare `test-packages` (whole workspace) when the selection is the full
   gate, so one diff produces one selection. Add a `test-list` target that prints that one selection — the base
   commit, the changed paths, whether `make lint` is selected, the selected
   `tests/` surfaces, and the selected package names — and exits without running
   either sub-gate;
   `tests/run_all.sh --list-selected` prints only the harness half, so
   `make test-list` is the listing that shows both halves.

5. **Install the hook on request.** Add `make hooks-install` that writes
   `$$(git rev-parse --git-path hooks)/pre-push` in its recipe to run `make test`
   (changed-only)
   and is opt-in; never install it implicitly. A hook this target writes carries
   an `# installed by make hooks-install` marker, so a re-run replaces only its
   own hook: when a `pre-push` hook already exists without that marker, the
   target prints its path and stops without touching it. The `--git-path hooks`
   resolution
   targets the shared hooks directory, so an install from a linked worktree
   (where `.git` is a file) succeeds and serves the main checkout and every
   worktree. Document that a push with a cross-cutting change therefore runs the
   full gate.

6. **Test the selector.** Extend `tests/lib/test_run_all_gate.py` with unit
   cases for every rule in step 2, including the wide cases (`tests/lib/**` →
   full, unknown path → full, empty list → full), and with integration cases in
   a scratch git repository that prove the base resolution, the default-branch
   fallback, the untracked-file inclusion, and `--list-selected` output. A case
   must fail if the map under-selects, so assert the returned set exactly rather
   than a count.

7. **Rewrite every tracked doc that states the gate.** Discover the full set
   with `git ls-files -z | xargs -0 rg -n 'make test|make plugin-test|plugin-test'`
   and rewrite every hit that states the old gate semantics, not a fixed list.
   The set already includes `Makefile` (target comments, help text, and the
   `.PHONY`/tooling notes), `README.md`, root `AGENTS.md` and `CLAUDE.md`,
   `tests/AGENTS.md` and `tests/CLAUDE.md` (a declared lockstep pair — update
   both together), `tests/README.md`, and
   `harness-plugins/opencode_v2/macro-loop/README.md`. In `TESTING.md`, rewrite
   `### Harness plugin packages`, the gate-selection paragraph in
   `## Coverage Expectations`, and `## Running Tests` so they state: `make test`
   is changed-only and includes the matching package, `make test-full` is the
   pre-merge and cross-cutting gate, `make test-packages` is the package gate,
   `plugin-test` is a deprecated alias, and the Bun-free promise holds for
   changes that do not touch `harness-plugins/**`. In the repo rules (root
   `AGENTS.md` and `CLAUDE.md`), update the "when the user says tests" bullet and
   the Bun bullet to name `make test` and `make test-full` with their new
   meanings. Rewrite the wiki page's `## The plugin-package surface` section and
   its `## Related concepts` pointer, bump its `updated:`, and append one
   `update` entry to `wiki/log.md`.

8. **State the runtime honestly.** Do not parallelise the full gate in this
   task; record in `TESTING.md` that the full gate is unchanged and that
   parallelism is a separate improvement.

## Acceptance

Items 1, 2, 4, 5, 7, and 11 run in a scratch clone that carries the
implementation with exactly one subject file changed against its parent commit,
so the paths this work itself edits (`Makefile`, `tests/run_all.sh`,
`tests/lib/**`) do not force the full gate and mask the selection under test;
each of those items captures that clone's command output. Items 3, 9, and 10
stage each of their conditions in its own clone, one clone per changed path or
fallback condition: item 3's five conditions including the empty changed set
that requires zero changed files, item 9's one clone per changed prefix, and
item 10's separate docs-only and `tests/lib/` clones. Items 6 and 8 read the
repository directly and need no scratch clone.

1. With one file changed under `harness-plugins/opencode_v2/macro-loop/src/`,
   `make test-list` prints the base commit and selects the `macro-loop` package
   and lint only, with no `tests/` surface, and running `make test` completes in
   under three minutes.
2. With one file changed under `plugins/ai_dev/skills/git_review/references/`
   (a skill file no other harness reads), `make test` selects the `git_review`
   surface and lint only, and a timed run
   of that selection on the proof setup named at the top of this section
   finishes in under one minute.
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
   and no hook is installed without that command. With a foreign `pre-push` hook
   already present, a run leaves that file byte-identical and exits non-zero.
8. A search over tracked files
   (`git ls-files -z | xargs -0 rg -n 'make test|make plugin-test|plugin-test'`)
   finds no file still stating the old gate semantics: `TESTING.md`, the root
   repo rules (`AGENTS.md` and `CLAUDE.md`), `tests/AGENTS.md` and
   `tests/CLAUDE.md` (kept in lockstep), `tests/README.md`, `README.md`,
   `Makefile`, and `harness-plugins/opencode_v2/macro-loop/README.md` all state
   the changed-only and full gates, the package gate, the alias, and the narrowed
   Bun-free promise; the wiki `updated:` and `wiki/log.md` entry are present.
9. With a change to `deployment/deployment.sh`, to a plugin's
   `.claude-plugin/plugin.json` or `.codex-plugin/plugin.json` or either
   marketplace registration, or to a skill's bundled `scripts/` file, the
   selector selects the full gate. With a change to a `SKILL.md` another harness
   reads, the selector selects every reader and never lint alone: a
   `plugins/ai_dev/skills/task_check/SKILL.md` change (no `tests/task_check`
   harness exists) selects `tests/task`, `tests/task_auto_check`, and
   `tests/skill_doctor`; a `plugins/ai_dev/skills/guardrail/SKILL.md` change
   selects the full gate because a `tests/lib/` file reads it; a
   `plugins/ai_dev/skills/harness_portability/SKILL.md` change selects
   `tests/charter_guardrail` and `tests/skill_doctor`; a
   `plugins/ai_dev/skills/wiki_import/SKILL.md` change selects `tests/wiki` and
   `tests/skill_doctor`; a `plugins/ai_dev/skills/git_review/SKILL.md` change
   selects `tests/git_review`, `tests/git_auto_review`, and `tests/skill_doctor`.
   `tests/lib/test_run_all_gate.py` carries one exact-set case per prefix that
   fails when that prefix maps to a narrower selection, including one case per
   cited `SKILL.md` reader. Each exact-set case fails in both directions: the
   `task_check/SKILL.md` case fails if `tests/lib/micro_deploy.py`'s dynamic
   skill walk pulls the full gate in, and a
   `plugins/ai_dev/skills/harness_portability/references/delegation-surfaces.md`
   case selects `tests/agent_spinner` and lint only, failing if the
   `harness_portability/SKILL.md` readers are pulled in.
10. With a docs-only change, `make test` runs `make lint` and no harness or
    package surface; with `tests/lib/` changed, `make test` runs `make lint`,
    every harness surface, and the whole-workspace package gate, so a fail-safe
    `make test` is the full gate in both halves.
11. With one file changed under `harness-plugins/opencode_v2/macro-loop/src/`,
    `make test` invokes `test-packages PKG=macro-loop` and no other package, in
    the scratch clone named at the top of this section.
