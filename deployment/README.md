# Deployment Script

`deployment/deployment.sh` deploys repo artifacts into config directories for VS Code GitHub Copilot, Cursor, Claude Code, OpenAI Codex, Google Antigravity, and OpenCode. It can deploy to global config dirs or into a single project directory.

It autodiscovers artifacts by plugin layout, backs up only the selected targets (global mode only), records deployed paths in `~/.ai_asset_deploy/deployed.log`, and can update or uninstall previously deployed artifacts from that log.

## Run It

Run with no arguments to see help. Pass `--global` to deploy globally, or `--project-dir DIR` to deploy into a single project's local config. `--uninstall`, `--update`, and standalone `--clear-backups` are maintenance modes that can run without a deployment scope:

```bash
./deployment/deployment.sh                                        # show help
./deployment/deployment.sh --global                               # deploy all to global dirs
./deployment/deployment.sh --global --dry-run                     # preview
./deployment/deployment.sh --global --type skill --target claude  # filter
./deployment/deployment.sh --project-dir /path/to/repo --target claude
./deployment/deployment.sh --uninstall                            # remove logged artifacts
./deployment/deployment.sh --update                               # refresh every logged scope
./deployment/deployment.sh --update --dry-run                     # preview the replay
./deployment/deployment.sh --clear-backups --target cursor,claude # clear managed backups only
```

## Flags

| Flag | Meaning |
| --- | --- |
| `--global` | Deploy into global config dirs (`~/.cursor`, `~/.claude`, …). Mutually exclusive with `--project-dir`. |
| `--project-dir DIR` | Deploy into a project directory's local config (`<DIR>/.cursor/`, `<DIR>/.claude/`, …). Backups are disabled in this mode. |
| `--type TYPES` | Comma-separated artifact filter: `command`, `skill`, `agent`, `hook`, `style`. Requires `--global` or `--project-dir` unless used with `--uninstall` or `--update`. |
| `--target TARGETS` | Comma-separated target filter: `vscode`, `cursor`, `claude`, `codex`, `antigravity`, `opencode`. |
| `--only NAMES` | Deploy exactly the named artefacts. Each name is a skill directory basename, or an agent or style file basename without its extension. An unknown name, or a value that names no artefact, aborts the run, and a name that `--type` filters out stays valid. Requires `--global` or `--project-dir`, so `--uninstall` and `--update` reject the flag and a `--clear-backups` run without a scope stops with the missing-scope error. |
| `--uninstall` | Remove previously deployed artifacts that match the active filters. A scope flag limits removal to that scope: `--global` removes only entries deployed into the global scope, and `--project-dir DIR` only entries deployed into that project, while a scopeless run covers every scope. Can run without `--global` or `--project-dir`; backups still run first unless combined with no-scope `--clear-backups`. |
| `--update` | Redeploy every scope the deploy log records, from this checkout, limited to the targets, types, and artefacts each scope's entries name. A scope flag narrows the replay to that scope, and `--target` and `--type` narrow it further. Can run without `--global` or `--project-dir`. |
| `--clear-backups` | Remove old managed backups for the selected targets before creating a fresh backup. Without `--global` or `--project-dir`, this clears matching global backups and exits before deploy. No effect in `--project-dir` mode. |
| `--dry-run` | Preview backups, installs, update replays, and uninstall actions without writing changes. |
| `-h`, `--help` | Show built-in help. |

Deploy operations require an explicit scope: pass `--global` or `--project-dir DIR`. `--update` and `--uninstall` are log-driven maintenance modes that run without one. `--dry-run`, `--type`, `--target`, or `--only` alone are deploy/filter requests and abort with a missing-scope error. If `--target` filters out every app, the script aborts. If discovery finds no matching artifacts, it exits cleanly without deploying anything. `jq` is required (used for the JSON merges, hook entry merge included). The script exits early if it's missing.

## Artifact Discovery

Discovery uses these roots.

### Plugin asset folders

Artifacts live under `plugins/<plugin>/<asset-folder>/`, where the asset-folder name defines the artifact type:

| Asset folder | Type | What counts as an artifact |
| --- | --- | --- |
| `agents/` | agent | each top-level `*.md` file |
| `commands/` | command | each top-level `*.md` file |
| `skills/` | skill | each immediate subdirectory containing `SKILL.md` |
| `hooks/` | hook | each top-level `*.sh` or `*.json` file |

Hidden files and `README*` files are skipped. The deployed name is the file basename without extension, or the skill directory's basename.

Those rules select *which* artifacts get deployed. A separate rule governs what travels *inside* one: a directory artifact is copied wholesale, and the deploy then strips Python bytecode from the destination, so a deployed skill carries the artifact's own files with no `__pycache__` directory and no `.pyc` file whatever bytecode the working tree holds at deploy time. A deploy from a tree that has run bundled skill scripts therefore produces the same destination as one from a clean checkout.

Repo-relative paths for plugin artifacts (e.g. for config rules and the deploy log) take the form `plugins/<plugin>/<asset-folder>/<artifact>`.

### Repo-root styles

The `style` type is discovered from repo-root `styles/`: each top-level `*.md` file is one style artifact, with repo-relative path `styles/<file>.md`. Styles are not plugin components and are not registered under any plugin's `output-styles/` folder.

### Harness plugin packages

The `plugin` type is discovered from `harness-plugins/<harness>/`: each immediate subdirectory is one plugin artifact, with repo-relative path `harness-plugins/<harness>/<name>`. A plugin artifact is a self-contained package the harness loads as a plugin directory rather than as a set of asset files, so it is copied whole, with no per-file transform. OpenCode is the only target with a plugin directory concept today, so the type deploys there and is skipped for every other target.

The script walks up from its own location until it finds a directory containing a `plugins/` folder, so it works regardless of where it lives in the tree.

## Per-Machine State

Per-machine state lives outside the repository, in `~/.ai_asset_deploy/`:

| Path | Holds |
| --- | --- |
| `~/.ai_asset_deploy/config` | The machine's per-tool configuration. |
| `~/.ai_asset_deploy/deployed.log` | The machine-wide uninstall manifest. |

Both are per-machine state, so they never dirty a checkout. The repository carries only `deployment/ai_asset_deploy.conf.template`, the committed defaults every checkout needs.

Resolution precedence:

- **Config**: the script reads `~/.ai_asset_deploy/config` when it exists, and otherwise falls back to the bundled `deployment/ai_asset_deploy.conf.template`, so a fresh checkout deploys the shared defaults.
- **Log**: the script reads and writes the path `DEPLOYED_ARTIFACTS_LOG` names when that variable is set, and `~/.ai_asset_deploy/deployed.log` otherwise. `--update` and `--uninstall` both read this log. A test deployment sets the variable to keep its log in its own scratch tree. The log's directory is created on the first write.

Because one log serves the whole machine, `--uninstall` from any bundled copy of this script reaches every artifact recorded on the machine, across every checkout and every scope. That is the intended behaviour: the log is the machine's manifest, not one repository's.

## Per-Tool Configuration (`~/.ai_asset_deploy/config`)

`~/.ai_asset_deploy/config` controls what gets deployed where, in robots.txt-style sections:

```text
#tool                     Section heading: vscode, cursor, claude, codex, antigravity, opencode
disallow:path             Skip a path (relative to repo root) for this tool. Trailing slash matches a subtree. Glob patterns supported (* and **).
replace:path VAR=value    Substitute $VAR$ in matching deployed copies.
style:<name>              Active output-style name for this tool. The Claude arm merges settings `outputStyle` at the deploy scope; the Codex arm derives the whole-prompt instructions file and sets `model_instructions_file`; the OpenCode arm adds its generated style file to the `instructions` array in `opencode.json` when its own name is the active style. Every other target deploys a style file without consulting this line.
```

Claude resolves `outputStyle` from `.claude/settings.local.json`, then `.claude/settings.json`, then the user-level `~/.claude/settings.json`, so a value in a file that outranks the merge target wins silently. A Claude style deploy reports what it can observe about that chain and states plainly what it cannot. Under `--project-dir D` it reads `D/.claude/settings.local.json`, the one file that outranks its merge, and warns with that file's path, its value, the value just deployed, and the remedy when the two differ. A `--global` run can open only this checkout, so it checks this repository's own `.claude/settings.local.json` and `.claude/settings.json` for the same shadow, warns when it finds one, and always states that the merge activates the style at user level and that a project-level `outputStyle` in any other repository overrides it, naming `.claude/settings.local.json` as the file to look at. The global check is not a scan of the machine: a run that opens one checkout cannot claim coverage across repositories, so the unconditional caveat is what keeps a warning-free run from reading as an all-clear.

A Codex style deploy acts on `style:<name>` under `#codex` and only at global scope. It reads `model` from the top-level of `${CODEX_HOME:-~/.codex}/config.toml`, runs `codex debug models` through the installed binary, and takes that model's resolved `base_instructions` as the text it rewrites. It substitutes the style's prose into `# Personality`, `## Writing style`, and `## Final answer`, removes `## Technical communication` and its `### Writing PR descriptions` subsection, and leaves every other heading byte-for-byte. A missing style-owned heading fails that one style with a message naming the heading and the Codex version, and the run writes no file and no key while every other target still deploys. A catalog read that fails, a configured model absent from the catalog, or a `config.toml` with no `model` key skips the Codex style with a warning naming the cause. The merged `model_instructions_file` records its prior value for uninstall and does not re-derive on a model change until the next deploy. Project scope is rejected for this target: a committed whole-slot replacement would change every contributor's operating instructions and stay inert until the project is trusted.

A line the script cannot use draws a `skip` warning that names the line, and the run continues with that line ignored: a non-blank line that is neither a `#tool` heading, a comment, nor a recognised directive, such as a misspelled `disalow:`, and a recognised directive placed above the first `#tool` section, where no tool owns it. Comment lines and section headings stay silent, so the file's own usage header raises nothing.

The committed template disallows any path matching `*legacy*` for every target, so any plugin or artifact tagged as legacy is kept in the repo but never deployed. It carries no `style:` line: a machine that activates a style adds its own `style:<name>` under `#claude` or `#codex`, or under `#opencode` for the OpenCode arm.

## Target Layout

The table below shows global-mode paths. Project-dir mode replaces `~` with `<project>/` and uses each IDE's native project-level path.

| Target | Commands | Skills | Agents | Hooks | Styles | Plugins |
| --- | --- | --- | --- | --- | --- | --- |
| VS Code Copilot | `~/Library/Application Support/Code/User/prompts/<name>.prompt.md` (macOS) or `~/.config/Code/User/prompts/<name>.prompt.md` (Linux), copied | `~/.copilot/skills/<name>` copied | `~/.copilot/agents/<name>.agent.md`, frontmatter rewritten | `~/.copilot/hooks/<file>` for shell scripts; `vscode-hooks*.json` copied to `~/.copilot/hooks/<file>` with its `./hooks/` command rewritten, and no VS Code settings key written | generated instructions file at `~/.copilot/instructions/<name>.instructions.md` (global, body only) or `<project>/.github/instructions/<name>.instructions.md` (project, `applyTo: "**"`); the project form activates through `applyTo: "**"`, while the global body-only form's automatic activation is inferred from `copilot-instructions.md` and is an unverified gap rather than a documented guarantee; a `--global` run also maps `~/.claude/rules` to `false` in `chat.instructionsFilesLocations`, which keeps that folder out of what the editor forwards to Copilot and stops it loading in the Local harness; Copilot appends rather than replaces, so adherence is weaker than on Claude | not deployed |
| Cursor | `~/.cursor/commands/<name>.md` copied | `~/.cursor/skills/<name>` copied | `~/.cursor/agents/<name>.md`, frontmatter rewritten | `~/.cursor/hooks.json` entry merge (from `cursor-hooks*.json`) and `~/.cursor/hooks/<file>` for shell scripts | project `.cursor/rules/<name>.mdc` with `alwaysApply: true`; `--global` has no injecting file write | not deployed |
| Claude Code | `~/.claude/commands/<name>.md` copied | `~/.claude/skills/<name>` copied | `~/.claude/agents/<name>.md`, frontmatter rewritten | `hooks` entries merged one by one into `~/.claude/settings.json` (from `claude-code-hooks*.json`); shell scripts copied to `~/.claude/hooks/<file>` | file copied to `~/.claude/output-styles/<name>.md`; `outputStyle` merged from `style:<name>` into the settings file of the deploy scope, where a project-level `.claude/settings.local.json` value outranks the user-level key and shadows it | not deployed |
| OpenAI Codex | `~/.codex/prompts/<name>.md` copied | `~/.codex/skills/<name>` copied (project-dir uses `<project>/.agents/skills/<name>`) | `~/.codex/agents/<name>.toml` generated from agent source | `hooks` entries merged one by one into `~/.codex/hooks.json` (from `codex-custom-deploy-hooks.json`); shell scripts copied to `~/.codex/hooks/<file>` | generated instructions file at `${CODEX_HOME:-~/.codex}/instructions/<name>.md`, derived per run from `codex debug models`; `model_instructions_file` merged into the same tree's `config.toml`, so it replaces the whole instructions slot; global scope only, because a project-scoped file would change every contributor's operating instructions and stay inert until the project is trusted | not deployed |
| Antigravity | not deployed, since the repo ships no commands | fan-out copied to `~/.gemini/config/skills/<name>`, `~/.gemini/antigravity/skills/<name>`, and `~/.gemini/antigravity-cli/skills/<name>` | `~/.gemini/config/agents/<name>.md` generated with Antigravity frontmatter and tool-name mapping | `charter_guardrail` key merged into `~/.gemini/config/hooks.json`; shell scripts copied to `~/.gemini/config/hooks/<file>` | generated rule file at `~/.gemini/config/rules/<name>.md` (global) or `<project>/.agents/rules/<name>.md` (project), carrying `trigger: always_on`; 24,000-byte per-file cap; appends rather than replaces | not deployed |
| OpenCode | `~/.config/opencode/commands/<name>.md` copied | `~/.config/opencode/skills/<name>` copied | `~/.config/opencode/agents/<name>.md` generated with OpenCode frontmatter and permission mapping | `~/.config/opencode/hooks/<file>` for shell scripts, invoked by the `charter-guardrail` bridge plugin's `permission.evaluate` hook; JSON hook configs are skipped because OpenCode has no declarative hook config | generated style file at `~/.config/opencode/output-styles/<name>.md` (global) or `<project>/.opencode/output-styles/<name>.md` (project); its path is added to the `instructions` array in that tree's `opencode.json`, which appends rather than replaces | `~/.config/opencode/plugins/<name>` copied whole |

Project-dir mode uses each tool's project path, including `<project>/.agents/` for Antigravity and `<project>/.opencode/` for OpenCode. `CODEX_HOME`, when set, relocates the whole Codex tree this script reads and writes; the default is `~/.codex`.

A VS Code Copilot hook deploy reaches Copilot through its own config. `vscode-hooks*.json` is copied into the Copilot hook directory and its relative `./hooks/` command is rewritten to the deployed script, while every other harness's hook config is skipped for this target. This native file is the route that works regardless of the editor's Local-harness settings. Copilot also reads the repository's `.claude/settings.json` and `.claude/settings.local.json` directly, and no documented setting stops that: `chat.hookFilesLocations` configures only the Local harness, so the deploy writes no settings key and the guard can run from more than one source. That duplication is harmless because the guard denies idempotently.

A `vscode` deploy from before that filter copied every hook config into `~/.copilot/hooks`, and a plain redeploy leaves those copies in place because the filter only stops new writes. Retract them through the deploy log: run `./deployment/deployment.sh --uninstall --global`, then `./deployment/deployment.sh --global` to deploy again. Uninstall removes what the log records for the global scope and the fresh deploy restores it, so the strays go with it and the script carries no hardcoded filename-removal list.

One global Antigravity deploy reaches Antigravity 2.0, the IDE, and the CLI by writing each artifact class where Antigravity reads it. Agents and hooks use the shared `~/.gemini/config/` root. Skills fan out to the three product-specific skill roots so a user does not need to know which product owns which directory. If one Antigravity product reads more than one skill root, the same skill id may register twice; the duplicate copies are byte-identical, so this is expected diagnostic context rather than a data-loss risk.

OpenCode has no declarative hook config, so its hook path is a bridge plugin package plus the shared script rather than a JSON entry merge. The `opencode` hook deploy copies only the shell script into `hooks/`, and the plugin deploy copies `charter-guardrail` whole into `plugins/`; the package resolves `../../hooks/charter_guardrail.sh`, registers `ctx.permission.hook("evaluate", ...)`, maps the permission action and resources onto the script's stdin envelope, and sets `effect = "deny"` when the script exits non-zero. Two limits carry over. An explicit configured `deny` is final and never invokes the hook, so the guard sits behind an `ask` or `allow` posture. And whether a permission hook fires inside a subagent is unverified on V2; the V1 report recorded that `tool.execute.before` did not intercept subagent tool calls, so an agent could route a `CHARTER.md` edit through a subagent and slip past the guard. Treat the OpenCode guarantee as materially weaker than Claude or Codex until that is verified on the pinned version.

## Generated Formats

Several targets do not consume the repo source files directly:

| Source type | Target | Generated output |
| --- | --- | --- |
| command (`commands/*.md`) | VS Code Copilot | copied as `<name>.prompt.md` |
| agent (`agents/*.md`) | VS Code, Cursor, Claude | frontmatter rewritten: vendor-prefixed fields (`CLAUDE_model:`, `CURSOR_model:`, …) are kept and stripped of prefix for the matching target; fields prefixed for other tools are dropped |
| agent (`agents/*.md`) | OpenAI Codex | `.toml` mapping frontmatter `name`, `description`, `model`, `model_reasoning_effort`, and `readonly` (`readonly: true` becomes `sandbox_mode = "read-only"`); `model: inherit` is dropped so Codex inherits the parent/default model by omission; body becomes `developer_instructions` |
| agent (`agents/*.md`) | Antigravity | generated markdown with only Antigravity schema keys: `name`, `description`, mapped `tools` arrays (`Read`→`view_file`, `Grep`→`grep_search`, `Bash`→`run_command`, unmapped entries dropped), concrete `model` tier values, `commandExecutionPolicy`, and `mainAgent: false`; `model: inherit` is dropped for session inheritance, `readonly: true` maps to `commandExecutionPolicy: off` only when the source allowlist omits `Bash`, and source-only keys such as `version`, `background`, `effort`, and `model_reasoning_effort` are omitted while unknown-field tolerance remains unverified |
| agent (`agents/*.md`) | OpenCode | generated markdown in native OpenCode V2 schema: `mode` passed through from the source (`mode: subagent` when the source states none, so a source `OPENCODE_mode: primary` deploys as `mode: primary`), `description`, concrete `model` values, and a `permissions` rule list; `model: inherit` is dropped for session inheritance, `readonly: true` maps to `- action: edit` / `resource: "*"` / `effect: deny`, `- action: execute` / `effect: deny`, `- action: subagent` / `effect: deny`, `- action: skill` / `effect: deny`, `- action: webfetch` / `effect: deny`, `- action: websearch` / `effect: deny`, and `- action: experimental_image_generate` / `effect: deny` (the network denies close the host-boundary gap for the built-in network tools), plus `effect: allow` rules for `read`, `glob`, and `grep`, and a `shell` allow when the source allowlist includes `Bash` (a `shell` deny otherwise), while an agent without `readonly: true` maps to `effect: allow` rules for `read`, `glob`, `grep`, `edit`, `shell`, `skill`, and `subagent`, because an unmatched action falls to the no-match `ask` default and a spawned writer has nobody to answer the prompt, except that a source carrying `delegation: deny` keeps `read`, `glob`, `grep`, `edit`, and `shell` as `effect: allow` while mapping `execute`, `skill`, and `subagent` to `effect: deny`; the generator reads `readonly`, `delegation`, and `tools` from the source frontmatter to shape that rule list, and passes `mode`, `model`, and `description` through to the rest of the emitted file (V2's `edit` action gates `edit`, `write`, and `patch` alike, and `shell` replaced V1's `bash`), and source-only keys such as `name`, `version`, `background`, `effort`, `model_reasoning_effort`, and `temperature` are omitted, because `name` is derived from the deployed filename and `temperature` is a V1 field with no V2 behaviour. V2 decides each agent file's format by its keys: a file carrying any of `permissions`, `request`, `system`, or `disabled` is treated as V2 and its V1 fields are dropped with an `ignored unsupported agent fields` warning, while a file carrying only V1 fields is still translated from V1 |
| hook (`hooks/claude-code-hooks*.json`) | Claude Code | `hooks` entries merged one by one into `~/.claude/settings.json`, so an entry ai-modules owns is added, updated in place, or removed and every foreign entry stays; relative `./hooks/` command paths are rewritten to absolute (global) or `.claude/hooks/` (project-dir) so the config stays portable |
| hook (`hooks/codex-custom-deploy-hooks.json`) | OpenAI Codex | `hooks` entries merged one by one into `~/.codex/hooks.json`, so an entry ai-modules owns is added, updated in place, or removed and every foreign entry stays; relative `./hooks/` command paths are rewritten to an absolute path in both scopes, because the Codex arm resolves the hook script directory against the config directory rather than computing a project-relative one |
| hook (`hooks/antigravity-hooks.json`) | Antigravity | `charter_guardrail` key merged into `~/.gemini/config/hooks.json` or `<project>/.agents/hooks.json`; relative `./hooks/` command paths are rewritten to absolute (global) or `.agents/hooks/` (project-dir) so the config stays portable |
| hook (`hooks/cursor-hooks*.json`) | Cursor | `hooks` entries merged one by one into `~/.cursor/hooks.json`, so an entry ai-modules owns is added, updated in place, or removed and every foreign entry, event, and the top-level `version` stay |
| hook (`hooks/vscode-hooks*.json`) | VS Code Copilot | copied to `~/.copilot/hooks/<file>` in Copilot's schema, with a top-level `version` and hook objects directly under `PreToolUse` and no matcher groups; relative `./hooks/` command paths are rewritten to absolute (global) or `.github/hooks/` (project-dir) so the config stays portable; no VS Code settings key is written, because the Copilot harness keeps reading the repository `.claude/settings.json` files whatever `chat.hookFilesLocations` says |
| hook (`hooks/charter_guardrail.sh`) | OpenCode | copied to `~/.config/opencode/hooks/<file>` or `<project>/.opencode/hooks/<file>`, and invoked by the `charter-guardrail` bridge plugin, which maps permission events onto the script's stdin envelope and sets `effect = "deny"` on a non-zero exit |
| style (`styles/*.md`) | Claude Code | copied to `~/.claude/output-styles/<name>.md`; `outputStyle` merged from `style:<name>` at the deploy scope, with the run warning when a settings file it can read outranks that merge and always stating the project-level override for the repositories it cannot read |
| style (`styles/*.md`) | Cursor | generated `.mdc` under `<project>/.cursor/rules/` with `alwaysApply: true`; Cursor appends rather than replaces, so adherence is weaker than on Claude |
| style (`styles/*.md`) | Antigravity | generated Markdown rule file at `~/.gemini/config/rules/<name>.md` or `<project>/.agents/rules/<name>.md`, carrying `trigger: always_on` and the style's description, with `<engineering_behavior>` rewritten for Antigravity's defaults; the deploy refuses content over Antigravity's 24,000-byte per-file cap and reports the generated size, because the rule also competes for the shared always-on token budget |
| style (`styles/*.md`) | VS Code Copilot | generated `<name>.instructions.md` at `~/.copilot/instructions/` (bare body) or `<project>/.github/instructions/` (body plus `description` and `applyTo: "**"`), with `<engineering_behavior>` rewritten for Copilot's append-only behaviour; at `--global` it also merges `{"~/.claude/rules": false}` into `chat.instructionsFilesLocations` in the user settings |
| style (`styles/*.md`) | OpenAI Codex | generated instructions file at `${CODEX_HOME:-~/.codex}/instructions/<name>.md`, derived on every run from the installed binary's `codex debug models` catalog for the `model` set in that tree's `config.toml`; the deploy substitutes the style prose into `# Personality`, `## Writing style`, and `## Final answer`, removes `## Technical communication` and `### Writing PR descriptions`, and leaves every other heading byte-for-byte; a missing style-owned heading fails loudly, naming the heading and the Codex version and writing no file or key; `model_instructions_file` is merged into `config.toml` through a TOML-aware edit that keeps every other key, table, and comment and records the prior value for uninstall; the configured value does not re-derive on a model change until the next deploy |
| style (`styles/*.md`) | OpenCode | generated body-only style file at `~/.config/opencode/output-styles/<name>.md` (global) or `<project>/.opencode/output-styles/<name>.md` (project), with `<engineering_behavior>` rewritten for OpenCode's defaults; when `style:<name>` under `#opencode` names this style, its path is added to the `instructions` array in that tree's `opencode.json` through the additive route, rebuilding the list from the entries the file carries so a redeploy leaves one entry and a second style never competes; the result appends to OpenCode's base prompt rather than replacing it, so adherence is weaker than on Claude; a JSONC configuration is normalized to strict JSON with a `normalize` warning and an unreadable one is skipped; the template carries no `style:` line and the selector is read only under `#opencode` |

`replace:path VAR=value` rules in the deploy config substitute `$VAR$` in matching deployed copies.

Every deployed artifact is a copy rather than a live link to the repo. Run `make update` after editing a source artefact to refresh its deployed copy in every scope the deploy log records.

## Backups

Before deploy, and before uninstall outside project-dir mode, the script backs up only the activated target roots:

- `vscode` backs up `~/.copilot` and the VS Code prompts dir
- `cursor` backs up `~/.cursor`
- `claude` backs up `~/.claude`
- `codex` backs up `~/.codex`
- `antigravity` backs up the whole `~/.gemini` tree, covering `config/` plus all Antigravity skill roots
- `opencode` backs up `~/.config/opencode`

Backups land in `$HOME` as `<name>_YYYYMMDD_HHMMSS`, e.g. `~/.cursor_YYYYMMDD_HHMMSS`, `~/.claude_YYYYMMDD_HHMMSS`. `<name>` defaults to the basename of the target directory; it is overridden when the basename isn't tool-distinctive: the VS Code user-prompts dir on macOS (`~/Library/Application Support/Code/User/prompts`) backs up to `~/.vscode-prompts_YYYYMMDD_HHMMSS` rather than the misleading `~/prompts_YYYYMMDD_HHMMSS`, and OpenCode's `~/.config/opencode` backs up to `~/.opencode-config_YYYYMMDD_HHMMSS`. If a selected target dir does not exist yet, the script skips that backup. `--project-dir` mode skips backups entirely.

`--clear-backups` removes only backups that match the script's managed naming scheme before creating the fresh backup for that target. When run without a deployment scope, it is a cleanup-only operation: `--target` narrows the global target roots, `--dry-run` previews removals, and the script exits without creating backups or deploying. `--type` and `--only` stay artifact filters, so adding either one makes the run a deploy request again, which stops with the missing-scope error.

## Deploy Log, Update, and Uninstall

Every real deploy appends one line per deployed artifact to `~/.ai_asset_deploy/deployed.log` (tab-separated). Setting `DEPLOYED_ARTIFACTS_LOG` in the environment points the script at another log, which is how a test deployment keeps its log inside its own scratch tree:

1. deployed path (or `path[key]` for JSON-merge entries)
2. target id
3. artifact type
4. source path
5. optional prior value for JSON-merge entries (compact JSON, or `@absent` when the key was missing on first write), or an `@entries:` manifest for a hook file

The log is deduplicated on script exit. Dry runs do not modify it. Four-field lines from older deploys keep parsing.

On the first write of a JSON key through `merge_json_key`, the previous value is recorded in that fifth field. A later redeploy of the same key reuses the first-recorded prior and does not re-sample the live settings value, so `sort -u` still collapses identical lines.

A settings-map key is written entry by entry for the same reason a hook file is. VS Code's `chat.instructionsFilesLocations` maps a path to a boolean, so the merge adds or updates only its own entries and every entry the user set beside them stays. The log records the map's whole prior value on first write, so uninstall restores that value, or removes the key when the recorded prior was `@absent`. VS Code's settings editor accepts `//` comments and trailing commas, so a settings file that does not parse as strict JSON gets one comment-and-trailing-comma strip before the merge; when the file still does not parse, the merge reports a skip and the run continues rather than aborting. The rewritten file is strict JSON, so the comment loss is reported.

Hook configuration records an `@entries:` manifest instead of a whole-key prior. A hook file is shared with the user and with other tools, so the deploy merges its entries one at a time: an entry ai-modules owns is added when missing, updated in place at the position it holds, and removed once the shipped config no longer carries it, while every foreign entry stays where it was. The manifest is the current owned set, written as `@entries:` followed by a compact JSON list of each owned entry's event and identity, so it changes whenever an owned entry is added, updated, or removed. The function therefore rewrites its own line before appending and keeps exactly one line per `path[hooks]` destination; a legacy hook line that carries a whole-key prior converts to the manifest form on the next deploy.

`--update` and `--uninstall` are the two readers of this log. `make deploy` widens the global scope to every artefact discovery emits; `make update` instead refreshes what the log records, in every scope, including the project scopes a global deploy never reaches. It groups the entries by scope, target, and type, and re-invokes the script once per (scope, target) pair with that scope's flag, the target, the types it records, and the artefacts it records, so each scope receives exactly its recorded copies rather than the cross product of its targets and types. A project directory that no longer exists has its entries dropped before the replay, a group whose sources all live in another checkout is reported and left untouched, and an entry whose source has left this checkout is reported as an orphan and left in place. `--dry-run` previews the whole replay and writes nothing.

After a deploy, an `--update` run, or an `--uninstall` removal, the script scans each selected target's managed `agents/` directory for regular files the deploy log does not record. It prints an `unmanaged` warning naming the target and the unlogged path, and leaves that file untouched rather than deleting or rewriting it. The warning also appears in `--dry-run` output, which changes no file and no log entry. A scopeless `--uninstall` or `--update` scans the global agent directories plus every project scope named by the selected log entries, and a file logged for any target or scope is not reported as unlogged.

A scope flag limits `--uninstall` to that scope — `--global` removes only entries deployed into the global scope and `--project-dir DIR` only entries deployed into that project — while a scopeless run covers every scope. Within the selected scope, uninstall removes the log entries that match the active filters; unmatched and out-of-scope entries stay in the log. If a logged path is already gone, uninstall treats it as cleaned up and removes the log entry anyway. JSON-merge entries with a recorded prior restore that value (or delete the key when `@absent` was recorded). A `path[key]` line carrying an `@entries:` manifest removes exactly the listed hook entries, then an event list or the `hooks` object once a removal leaves it empty, and checks success against that removal rather than against a recorded prior. When a user edit leaves an event value that still holds an owned entry, that line reports failure and stays in the log, and the hook script it references is kept rather than deleted, so the next run can retry. Legacy four-field `path[key]` lines still uninstall by stripping the key.

## Write Behavior

- Deployments replace an existing file, directory, or symlink at the destination with the current artifact copy.
- A hook file is the exception: the deploy merges ai-modules' hook entries into it and leaves every other entry in place, so an existing hook the user or another tool installed survives a deploy and an uninstall of the manifest form. A legacy five-field hook line, which carries a whole-key prior instead of an `@entries:` manifest, still restores that whole key on uninstall until a redeploy converts it to the manifest form.
- Base target directories such as `~/.cursor`, `~/.claude`, or `~/.gemini/config` are created on demand.

## Platform Notes

The script runs on Bash 3.2, the stock macOS interpreter at `/bin/bash`. A `#!/usr/bin/env bash` shebang resolves to that build whenever a non-login shell's `PATH` carries no newer Bash, which is how an agent harness runs it. It relies on standard Unix tools (`cp`, `sort`, `mktemp`) plus `jq`, `perl`, and `rsync` on macOS and Linux. Deploy and uninstall abort at startup if `jq`, `perl`, or `rsync` is missing from `PATH`, naming the binary. The Codex style arm additionally needs Python 3 with `tomllib` for its TOML edit; when that is unavailable it skips the Codex style with a warning and every other target still deploys. Cleanup-only `--clear-backups` (no `--global` or `--project-dir`) skips the startup gate, because it only removes managed backups. Windows requires a compatible Unix-like environment such as WSL.

Global backups still copy each activated target tree wholesale (config, session logs, and artefacts). They run `rsync -rlptgo` so sockets, FIFOs, and device nodes are omitted. A source file that vanished during the copy is treated as success: Samba rsync reports that as exit 24, and openrsync (current macOS `/usr/bin/rsync`) reports it as exit 23 with `No such file or directory` on every captured error line. Any other openrsync 23, such as a permission error, still aborts the deploy.
