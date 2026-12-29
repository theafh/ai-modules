# AGENTS.md

**ai-modules is a meta-repository.** It defines AI components (skills, agents, commands, hooks) and packages them as plugins. Here **command** means the legacy standalone command artefact the deployer can still install (for example a Claude slash-command file under `commands/`), not a shell command and not a skill that is merely slash-invocable. Treat every `SKILL.md`, `plugin.json`, and `marketplace.json` as a published artefact.

## What this repo is not

The shipped skills are the **product**, not the workflow. When a user asks you to apply one while editing this repo, confirm whether they mean to invoke it or edit its definition.

## Layout

```text
.agents/plugins/marketplace.json # Codex marketplace registration
.claude-plugin/marketplace.json  # Claude marketplace registration
plugins/<plugin>/
  .codex-plugin/plugin.json       # Codex plugin metadata (uses "skills": "./skills/")
  .claude-plugin/plugin.json      # Claude plugin metadata
  README.md                       # plugin overview + skill list
  skills/<skill>/SKILL.md         # skill definition with YAML frontmatter
styles/                           # tracked output styles (repo-root; not a plugin component)
harness-plugins/<harness>/        # harness plugin packages (one self-contained package per directory)
deployment/                       # deploy script + per-tool config
tests/                            # regression harnesses (authored files tracked; run output gitignored)
scripts/                          # repo-wide tooling (strict frontmatter gate)
Makefile                          # task entry point
.markdownlint.jsonc               # markdown lint config (MD033 off, pseudo-XML is intentional)
```

## Authoring conventions

- **Use pseudo-XML inside skill prompts** (`<role>`, `<objective>`, `<policy>`, `<output_contract>`). Reference: `plugins/ai_dev/skills/ai_instruction_formatting/SKILL.md`.
- **Use positive, action-oriented language** in skill prose and instructions. Reference: `plugins/ai_dev/skills/ai_instruction_writing/SKILL.md`.
- **Write skill descriptions for both audiences.** The `description:` frontmatter is read before the body is loaded by an LLM router and by users browsing skills. Serve both needs deliberately: give the user a precise compact summary of what the skill is about and how it differs from neighbors, then give the router keyword-rich `Use when` trigger contexts, prompt phrases, artefacts, file types, and invocation boundaries. Keep implementation workflow details in the body.
- **Keep the toolchain to Make + shell + Markdown**, with jq, git, and Python 3 as accepted standing dependencies. Add further languages, package managers, or build steps only when the user explicitly asks for them.
- **Match snake_case naming** for skill and plugin directories.
- **State enumerations, not inventory counts.** Name the items and let the list carry the count; a number of plugins, skills, agents, harnesses, roots, or pages drifts on the next addition. Where a count is load-bearing, name the command that produces it (`find plugins -name SKILL.md | wc -l`) beside the claim.
- **Name skills and agents by invocation mode and collision risk.** A skill that is the only entry point for its capability keeps the ordinary family-first name, even when it delegates to agents (`wiki_fix`). Use `<family>_auto_<rest>` for an agent-delegating automation skill when it needs to sit beside a classical/manual skill with the same capability or subset (`task_auto_implement` beside `task_implement`). A spawned agent leads with `auto_` and ends with the family token (`auto_<role>_<family>`, e.g. `auto_implementer_task` or `auto_shaper_wiki`) and is not intended to be invoked by the user.
- **Write deployment-agnostic cross-references.** Reference sibling artefacts by name (`auto_shaper_wiki`, `format_markdown`) rather than by plugin name, marketplace, or installed path.
- **Bundle a skill's helper scripts inside the skill.** A script that supports a skill lives at `plugins/<plugin>/skills/<skill>/scripts/<name>` and is referenced from its `SKILL.md` by the skill-relative path `scripts/<name>`. The plugin is the unit of distribution, so a script placed at the repo root or wired into the root `Makefile` is invisible to every deployment path except an in-place checkout. Add a repo-root `scripts/` directory only for repo-wide tooling that belongs to no single skill, and only when explicitly asked.
- **Author a skill-family rule once in the family's base skill.** When a rule should govern a whole skill family (for example the `task_*` family), write it once in the base/hub skill so the front-end siblings inherit it through their `<authority>` reference instead of each carrying a copy. Pair enforcement with the canonical rule rather than restating it: a maintenance sibling such as `task_fix` carries a surface-and-propose advisory that points back at the base rule.

## Versioning

- **Ship a new skill, agent, plugin, or harness plugin package at 1.0.0.** In the commit that first introduces it, leave the version at 1.0.0 and add no bump.
- **Bump once per commit, with the change, and only at commit time.** When a commit edits an existing skill, agent, plugin, or harness plugin package, raise its `version` in that commit. Do not bump while iterating, and do not add version-bump steps to task files, plans, or pre-commit notes.
- **Pick the increment from what the change does to a caller.** Read the change the way a consumer of the artefact would, then advance exactly one component:
  - **Major** when the change breaks something that already depends on it: a renamed or removed skill, agent, command, plugin, or harness plugin package; a changed skill `name`, command invocation name, plugin directory name, marketplace id, harness package plugin id, or `exports` entry path; a dropped harness target, invocation mode, or configuration key. Anything that makes an existing reference, deployment, or caller stop working is major, however small the diff.
  - **Minor** when the change only adds: a new skill, agent, command, hook, plugin, or harness plugin package; a new harness target; a new option, configuration key, or artefact surface; a new capability that existing usage can ignore.
  - **Patch** when the change keeps every contract and improves the shipped content: a fix, a wording or README change, a test, a performance change, or a refactor whose interface is unchanged.
- **Raise the carrying plugin by the same kind of change.** Adding a skill or agent to an existing plugin advances that plugin's minor component (`x.Y.0`); removing or renaming one advances its major component; a patch-level edit of a component advances the plugin's patch component. The component itself still ships at 1.0.0.
- **Bump the harness plugin package in its own `package.json`.** A package under `harness-plugins/<harness>/<name>/` carries its own `version`, and that number is the only version the deployed copy reports. Raise it in the same commit as any edit to that package's files — source, tests, README, or `tsconfig.json` — using the increment the ladder above selects, and mirror the new number in the harness workspace's `bun.lock` entry for that package, which records the version beside the manifest. No lockstep partner exists because no marketplace registers it, so those two files are the pair to keep in agreement.
- **Plugin meta stays lockstep.** When a skill or agent `version:` rises, or a skill or agent is added to an existing plugin, raise the matching plugin's `.codex-plugin/plugin.json`, `.claude-plugin/plugin.json`, and both marketplace registrations (`.agents/plugins/marketplace.json`, `.claude-plugin/marketplace.json`) to the same new plugin version in the same commit.
- **Local marketplaces stay current for `ai_dev` and `knowledge_management`.** When a commit publishes a new version of either plugin, update the local marketplace registrations in the same commit as the plugin manifests. When opening this repo for plugin maintenance or after updating either marketplace registration, compare the installed cached skill versions against the repo source and tell the user to restart Codex or open a new thread so the refreshed plugin cache is loaded.

## Common tasks

- `make help`: list every target.
- `make lint` / `make fix`: runs `markdownlint`, `jq` syntax check, `shellcheck`, the Python 3 frontmatter gate (`scripts/lint_frontmatter.py`, which also runs skill_doctor's `discovery_safety.py` over every tracked `SKILL.md`), and the task linter (`plugins/ai_dev/skills/task/scripts/lint.py --quiet`). `fix` auto-fixes markdown only.
- `make deploy`: copy components into vendor config dirs. Alias: `global`. **Run only when the user asks for it.**
- `make install`: prepare the environment: report the declared tool floor from `toolchain.conf`, naming each tool's status and printing the install command for anything missing or below its minimum. It reports only and runs no install.
- `make update`: redeploy every scope the deployment log records, from this checkout, with its recorded targets, types, and artefacts. **Run only when the user asks for it.**
- `make uninstall`: remove deployed artefacts via the deployment log. A scope flag limits it to that scope (pass `--global` or `--project-dir DIR` to the script); a scopeless run covers every scope.

## Protected file edits

- **Treat `.agents/plugins/marketplace.json` as protected when Codex runs with managed filesystem permissions.** Read it for context, then attempt at most one exact-context `apply_patch` for the intended JSON field.
- **Escalate through the user when the approval state blocks the edit.** If the patch is rejected, times out, or cannot ask for usable escalation, stop and ask the user to change the approval/sandbox state and then tell you to retry. Do not spend turns on shell write workarounds while the harness blocks writes.
- **Use a tightly scoped write after the user changes permissions.** Once the user switches to a state that allows the edit, retry the exact file update and verify with `make lint`.

`CHANGELOG.md` is owned by the `update_changelog` skill.

This repo manages upcoming work and todos with the `task` skill (`/task`). Live items (`open`, `checked`, `ready`, `implemented`, `audited`) live in `tasks/`; terminal items (`finished`, `deferred`) move to `tasks/archive/`. Task files record `reported-by`, and implemented work records `implemented-by`.

**Fix a small follow-up inline instead of filing a task.** When a review or audit surfaces a follow-up that resolves inside the current change's own subject and scope, fix it in the same pass and report it as part of the change. File a new task file only for work that needs its own session: a separate scope, a decision the user has not made, a change reaching files outside the current subject, or something this pass cannot verify. Keep the backlog free of task inflation, because each entry costs a later session's orientation and the backlog stays useful only while every entry is real upcoming work.

This repo keeps its durable knowledge in `wiki/`, managed through the `wiki` skill family. It holds two things the shipped artefacts are the wrong container for: how this repository works and why, and the dated, sourced research on how each target harness discovers artefacts, parses frontmatter, names tools, runs hooks, and carries standing instructions. Read `wiki/index.md` before starting harness work, and write a newly verified fact back there with its date and source. A rule that changes what an agent does at authoring time stays in the skill; anything an agent needs in another repository stays in the skill or its `references/`, because the wiki travels nowhere else.

Task files stay agent-harness agnostic. When a task needs standing repo instructions, cite them as the **repo rules** or **standing repo rules** rather than naming `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, or another harness-specific file. Name a harness file in a task only when that file itself is the implementation target.

## Committing

**Lint clean before every commit.** Run `make lint` before creating any commit. When it flags something, run `make fix` for the auto-fixable markdown and correct the rest by hand, then re-run `make lint`, repeating until it passes with no issues. Create the commit only after that clean pass.

**Repair a lint finding wherever it appears, including outside your change.** A red lint run is the repo's gate, not a report about the files you happened to edit: a finding in another session's file leaves the tree unable to reach a clean pass, and reporting it as "unrelated" hands the next agent a tree that cannot commit. That covers every lint surface the repo runs, not markdown alone — `make lint`'s `markdownlint`, `jq`, `shellcheck`, Python 3 frontmatter (`scripts/lint_frontmatter.py`, including skill_doctor's `discovery_safety.py`), and the task linter (`plugins/ai_dev/skills/task/scripts/lint.py --quiet`) passes, the pseudo-XML linter, the bundled Python linters, and any other check a task or harness names. Fix every finding the run names, taking the tool's own auto-fix first where it has one (`make fix` for markdown) and correcting the rest by hand, then re-run that surface to a clean pass. Name what you repaired and where in your report, so a reader can tell your change from the repair. The one exception is a finding whose fix would cross a scope boundary the task declares: surface that finding to the operator with the file and rule instead of repairing it.

## Editing a skill

1. Edit `plugins/<plugin>/skills/<name>/SKILL.md`. Keep the directory name, the frontmatter `name:`, and the H1 heading aligned.
2. When the skill list changes, also update the plugin's `README.md`, both `plugin.json` files, the root `README.md`, and marketplace registrations.
3. Lint clean before committing (see **Committing**).

## Adding a plugin

1. Create `plugins/<new_plugin>/` with `.codex-plugin/plugin.json` (set `"skills": "./skills/"`), `.claude-plugin/plugin.json`, `README.md`, and a `skills/` directory.
2. Register the plugin in the marketplace files under `plugins[]`.
3. Update the root `README.md` layout tree and **Plugins** bullet list.

A **harness plugin package** is a different artefact with a different layout:
it lives at `harness-plugins/<harness>/<name>/` as one self-contained package
with its own `package.json`, entry file, `src/`, `test/`, and README, and it is
not registered in any marketplace. Follow **Harness plugin packages** below, add
it to the harness workspace's `workspaces` list, and add a row to the harness
README's plugin table. The deployer discovers it from its `package.json` and
installs the package whole.

## Harness plugin packages

`harness-plugins/<harness>/` holds self-contained packages a harness loads as a
plugin, separate from the `plugins/<plugin>/` asset layout above.

- **Target the harness plugin API.** An OpenCode 2 plugin targets
  `@opencode/plugin` and default-exports a server part built with
  `Plugin.define({ id, setup })`.
- **Keep the plugin ID identical to the package directory name.** The
  directory name is the ID the harness resolves and the name the deploy log
  records.
- **Export the server part from the package root.** Every client reads the
  server's command list, so the server part is the one surface that reaches
  the terminal UI, the desktop app, and a headless run alike. Add a `./tui` or
  `./gui-experimental` part only for something a single client alone can do.
- **Keep the package root's `exports` pointing at the entry file**, so a
  deployed directory resolves without the harness reading a subpath it cannot
  find.
- **Keep domain logic in its own module, apart from the hook wiring**, so it
  tests as a data transform without the harness runtime.
- **Use TypeScript in strict mode**, `bun test` for unit tests, and
  `tsc --noEmit` for type checking.
- **Keep Bun inside the plugin packages.** Bun is the plugin packages' own
  runner and does not join the repository's toolchain floor: `make test-packages`
  runs the packages' tests and type checks (scoped to one with `PKG=<name>`),
  `make plugin-test` is a deprecated alias for it, and `make test` stays on Make,
  shell, and Python alone for a change whose selection names no package and does
  not force the full gate. A change under `harness-plugins/**` selects its
  package in `make test`, and `make test-full` runs every package.
- **Never log prompts, message content, API keys, or tool arguments.** Log
  identifiers and counts, never the payload they describe.
- **The request concurrency queue never times out.** A request waits until a
  slot is released or the request is aborted.
- **Release every acquired slot exactly once**, on response completion,
  failure, retry, session idle, session deletion, or plugin disposal. A slot
  released twice corrupts the count; a slot released never stalls the queue
  behind it.

## Regression test harnesses

- **When the user says "tests" (or similar), run the deterministic gate unless they narrow or widen scope.** Run `make test`, the changed-only gate that runs the harness surfaces and package gate the change touches, then `make lint`. Run `make test-full` as the pre-merge and cross-cutting gate over every harness surface and every package. When the user scopes the ask to one skill, run that harness alone with `bash tests/<skill>/run_all.sh` (or `bash tests/<skill>/script_tests/run.sh` where it has no `run_all.sh`). Do not start behavioral LLM evals from that ask alone. Report the deterministic result before claiming the change is in good shape on the cheap bar; name any Acceptance-named or operator-asked eval separately.
- **Run behavioral evals only when they buy a named signal.** Run them when Acceptance names them, when the change edits loop/relay/orchestration (or other agent-prose behaviour) that scripts cannot pin and a named scenario proves it, or when the operator explicitly asks. A full existing-suite re-run is an optional operator measurement pass, never a default ship gate or an ordinary task Acceptance item. An incomplete eval (timeout, empty response, kill) is inconclusive, not a fail to chase inside the change. Canonical text: `TESTING.md` `## Coverage Expectations`.
- **Scope a behavioral re-run to the change's blast radius.** Name the evals a shared-surface edit reaches before starting: an edited fixture reaches the evals that name it, a grader or runner edit reaches the evals whose graded behaviour it computes, and a shared prompt or helper reaches every eval that passes through it. Re-run that set and no others, and report every eval outside it with its already-recorded verdict rather than re-deriving it. Verify a shared edit's reach as a property instead of re-running to discover it, and re-run a full suite only when the operator asks for that measurement. Canonical text: `TESTING.md` `### Scope a behavioral re-run to the change's blast radius`.
- **Run behavioral evals with the default vendor, and run Claude only where a test needs it or the operator asks.** When a behavioral eval does run, use no `--vendor` for every eval that needs no Claude-specific feature: the shared switch is `--vendor {claude,cursor,deepseek}` and the default is DeepSeek via OpenCode (`opencode run --standalone --auto`), this project's measurement vendor, configured only through the `EVAL_DEEPSEEK_BASE_URL`, `EVAL_DEEPSEEK_API_KEY`, and optional `EVAL_DEEPSEEK_*` environment variables; no endpoint or key is committed. `--vendor cursor` (`agent -p` on `auto`) and `--vendor claude` remain explicit options. A test that exercises a Claude-specific feature names that feature and runs on Claude as part of that named verification, and its command names `--vendor claude` so the Claude run is visible, which is also how a task's acceptance asks for it. The flag goes on the Claude-only harness (`natural_language`) too, although it defaults to Claude and stops with an error on an explicit `--vendor cursor` or `--vendor deepseek`. Any other Claude run, such as a whole suite run on Claude as a compatibility sample, happens only after the human operator explicitly asks for it in the current session. Never start a Claude run that no test needs on your own initiative, and never run Claude tests in the background.
- **One harness per skill under `tests/<skill_name>/`.** The authored harness is committed and linted; `tests/.gitignore` keeps run output (`workspace/`, `scratch/`, `.eval_cache/`, `results/` logs and run reports, and the staged `wiki/layer2` sandboxes) out of git, and the Makefile's `EXCLUDE` prunes the same subtrees so lint scope matches git scope. Change the two lists together. See `tests/README.md` for the full layout.
- **Prefer the skill-creator-aligned pattern for new harnesses.** Keep evals in `evals/evals.json` (schema: `skill-creator/references/schemas.md`), fixtures in `evals/fixtures/`, run output in `workspace/iteration-N/`, and script unit tests in `script_tests/`. Run evals out-of-band via skill-creator's `scripts.run_eval`; `run_all.sh` drives only the script tests. Reference implementation: `tests/git_commit/`.
- **`tests/wiki/` uses the legacy two-layer pattern.** Keep it as-is until its next significant iteration; create new harnesses with the skill-creator-aligned pattern.
- **Ship the tests a change needs; separate only *unbounded* harness growth.** A skill change lands together with the script pins and the tight scenario(s) that prove *its own* new behavior (the evals a task's acceptance names are part of that change, not something to defer). It does not land with a mandatory full-suite behavioral re-run. What belongs in its own session is *unbounded* harness expansion beyond the change: backfilling coverage of pre-existing untested behavior, adding scenarios well past what the change needs, restructuring the harness, or an operator-asked full-suite measurement. The boundary is scope, not timing: prove this change now and run it, and keep an unrelated coverage sweep from ballooning the same session.
- **Author graders for substance.** When writing or editing an eval grader, assert substance not surface form, anchor a structured match to its subject, read prose with wraps collapsed, and split a long conjunction into per-behaviour results. The canonical text is `TESTING.md` `## Test Design Principles`; harness mechanics live in `tests/README.md`.
