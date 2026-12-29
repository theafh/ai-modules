#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
DEPLOY_SCRIPT="${REPO_ROOT}/deployment/deployment.sh"
# Invoke the deploy script on the stock bash the floor targets.
DEPLOY_BASH="/bin/bash"
FIXTURE_PLUGIN="${REPO_ROOT}/plugins/__opencode_deploy_test"
BYTECODE_PLUGIN="${REPO_ROOT}/plugins/__bytecode_deploy_test"
DISALLOW_PLUGIN="${REPO_ROOT}/plugins/__disallow_deploy_test"
SCRATCH="$(mktemp -d)"
PROJECT_DIR="${SCRATCH}/project"
BYTECODE_PROJECT_DIR="${SCRATCH}/bytecode-project"
HOME_DIR="${SCRATCH}/home"
# Every deploy in this harness writes a scratch log, never the machine-wide
# manifest at ~/.ai_asset_deploy/deployed.log.
DEPLOY_LOG="${SCRATCH}/deployed.log"

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

assert_file() {
  [[ -f "$1" ]] || fail "expected file: $1"
  [[ ! -L "$1" ]] || fail "expected real file, got symlink: $1"
}

assert_dir() {
  [[ -d "$1" ]] || fail "expected directory: $1"
  [[ ! -L "$1" ]] || fail "expected real directory, got symlink: $1"
}

assert_contains() {
  local path="$1" pattern="$2"
  grep -Eq -- "$pattern" "$path" || fail "expected $path to contain pattern: $pattern"
}

assert_not_contains() {
  local path="$1" pattern="$2"
  if grep -Eq -- "$pattern" "$path"; then
    fail "expected $path not to contain pattern: $pattern"
  fi
}

# Assert every rule for one action carries the named effect, which makes the
# effect of that action's last matching rule the named one. A missing action
# fails too, so the check cannot pass on an absent rule.
assert_action_effect() {
  local path="$1" action="$2" effect="$3"
  awk -v action="$action" -v effect="$effect" '
    /^  - action: / {
      if (pending) { bad = 1 }
      in_rule = ($0 == "  - action: " action)
      if (in_rule) { found = 1; pending = 1 }
      next
    }
    in_rule && /^    effect: / {
      if ($0 != "    effect: " effect) { bad = 1 }
      in_rule = 0
      pending = 0
    }
    END { if (pending) { bad = 1 }; exit (found && !bad) ? 0 : 1 }
  ' "$path" || fail "expected action '$action' in $path to carry effect: $effect"
}

sha256_of() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    sha256sum "$1" | awk '{print $1}'
  fi
}

# Full recursive listing plus per-file checksums, both relative to the tree
# root, so two trees at different paths compare byte-for-byte.
snapshot_tree() {
  local root="$1" rel=""
  (
    cd "$root" || exit 1
    find . | LC_ALL=C sort
    find . -type f | LC_ALL=C sort | while IFS= read -r rel; do
      printf '%s  %s\n' "$(sha256_of "$rel")" "$rel"
    done
  )
}

assert_no_bytecode() {
  local root="$1"
  local hits
  hits="$(find "$root" \( -type d -name '__pycache__' -o -type f -name '*.pyc' \) -print)"
  [[ -z "$hits" ]] || fail "expected no Python bytecode under $root, found:"$'\n'"$hits"
}

cleanup() {
  rm -rf "$SCRATCH" "$FIXTURE_PLUGIN" "$BYTECODE_PLUGIN" "$DISALLOW_PLUGIN"
}
trap cleanup EXIT

cd "$REPO_ROOT"

# A scratch HOME makes the home config the only config this run can read, and
# the exported log path keeps every write out of the machine-wide manifest.
mkdir -p "$PROJECT_DIR" "$HOME_DIR/.config/opencode" "$HOME_DIR/.gemini/config" "$FIXTURE_PLUGIN/commands"
export HOME="$HOME_DIR"
export DEPLOYED_ARTIFACTS_LOG="$DEPLOY_LOG"
cat > "$FIXTURE_PLUGIN/commands/opencode_fixture_command.md" <<'COMMAND'
# OpenCode Fixture Command

This command exists only while the OpenCode deployment regression test runs.
COMMAND

dry_run_output="$(HOME="$HOME_DIR" "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --target opencode --global --dry-run)"
printf '%s\n' "$dry_run_output" | grep -q "${HOME_DIR}/.config/opencode" || fail "global dry-run did not resolve ~/.config/opencode"
printf '%s\n' "$dry_run_output" | grep -q "would-bak.*\.opencode-config" || fail "global dry-run did not use the OpenCode backup name override"
if printf '%s\n' "$dry_run_output" | grep -q "${HOME_DIR}/.opencode/"; then
  fail "global dry-run used ~/.opencode"
fi

antigravity_dry_run="$(HOME="$HOME_DIR" "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --target antigravity --global --dry-run)"
printf '%s\n' "$antigravity_dry_run" | grep -q "${HOME_DIR}/.gemini/config" ||
  fail "Antigravity global dry-run did not resolve ~/.gemini/config"
printf '%s\n' "$antigravity_dry_run" | grep -q "${HOME_DIR}/.gemini/config/skills/task" ||
  fail "Antigravity global dry-run missed config/skills fan-out"
printf '%s\n' "$antigravity_dry_run" | grep -q "${HOME_DIR}/.gemini/antigravity/skills/task" ||
  fail "Antigravity global dry-run missed IDE skills fan-out"
printf '%s\n' "$antigravity_dry_run" | grep -q "${HOME_DIR}/.gemini/antigravity-cli/skills/task" ||
  fail "Antigravity global dry-run missed CLI skills fan-out"
printf '%s\n' "$antigravity_dry_run" | grep -q "would-rewrite.*${HOME_DIR}/.gemini/config/hooks/" ||
  fail "Antigravity global dry-run did not rewrite hook commands to the global hooks dir"
if printf '%s\n' "$antigravity_dry_run" | grep -q "${HOME_DIR}/.gemini/antigravity/agents"; then
  fail "Antigravity global dry-run deployed agents under the IDE skill root"
fi

"$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$PROJECT_DIR" --target opencode >/dev/null

assert_dir "$PROJECT_DIR/.opencode/skills/task"
assert_file "$PROJECT_DIR/.opencode/skills/task/SKILL.md"
assert_file "$PROJECT_DIR/.opencode/commands/opencode_fixture_command.md"
assert_file "$PROJECT_DIR/.opencode/agents/auto_drift_task.md"
assert_file "$PROJECT_DIR/.opencode/agents/auto_reviewer_task.md"
assert_file "$PROJECT_DIR/.opencode/agents/auto_verifier_task.md"
assert_file "$PROJECT_DIR/.opencode/agents/auto_shaper_task.md"
assert_file "$PROJECT_DIR/.opencode/agents/auto_gate_task.md"
assert_file "$PROJECT_DIR/.opencode/agents/auto_gate_git.md"

assert_contains "$PROJECT_DIR/.opencode/agents/auto_drift_task.md" '^mode: subagent$'
assert_not_contains "$PROJECT_DIR/.opencode/agents/auto_drift_task.md" '^model:'
assert_contains "$PROJECT_DIR/.opencode/agents/auto_drift_task.md" '^permissions:$'
assert_contains "$PROJECT_DIR/.opencode/agents/auto_drift_task.md" '^  - action: edit$'
assert_contains "$PROJECT_DIR/.opencode/agents/auto_drift_task.md" '^    effect: deny$'
for action in read glob grep shell; do
  assert_contains "$PROJECT_DIR/.opencode/agents/auto_drift_task.md" "^  - action: ${action}\$"
done
assert_contains "$PROJECT_DIR/.opencode/agents/auto_drift_task.md" '^    effect: allow$'
assert_not_contains "$PROJECT_DIR/.opencode/agents/auto_drift_task.md" '^tools:'
assert_not_contains "$PROJECT_DIR/.opencode/agents/auto_drift_task.md" '^write:'
assert_not_contains "$PROJECT_DIR/.opencode/agents/auto_drift_task.md" '^(name|version|background|effort|model_reasoning_effort|temperature):'
assert_not_contains "$PROJECT_DIR/.opencode/agents/auto_drift_task.md" '^permission:'
for action in subagent skill; do
  assert_action_effect "$PROJECT_DIR/.opencode/agents/auto_drift_task.md" "$action" deny
done

for agent in auto_reviewer_task auto_verifier_task; do
  assert_contains "$PROJECT_DIR/.opencode/agents/$agent.md" '^permissions:$'
  assert_contains "$PROJECT_DIR/.opencode/agents/$agent.md" '^  - action: edit$'
  for action in read glob grep shell; do
    assert_contains "$PROJECT_DIR/.opencode/agents/$agent.md" "^  - action: ${action}\$"
  done
  assert_contains "$PROJECT_DIR/.opencode/agents/$agent.md" '^    effect: deny$'
  assert_contains "$PROJECT_DIR/.opencode/agents/$agent.md" '^    effect: allow$'
  for action in subagent skill; do
    assert_action_effect "$PROJECT_DIR/.opencode/agents/$agent.md" "$action" deny
  done
done

assert_contains "$PROJECT_DIR/.opencode/agents/auto_shaper_task.md" '^mode: subagent$'
assert_contains "$PROJECT_DIR/.opencode/agents/auto_shaper_task.md" '^description:'
assert_not_contains "$PROJECT_DIR/.opencode/agents/auto_shaper_task.md" '^model:'
assert_contains "$PROJECT_DIR/.opencode/agents/auto_shaper_task.md" '^permissions:$'
for action in read glob grep edit shell skill subagent; do
  assert_contains "$PROJECT_DIR/.opencode/agents/auto_shaper_task.md" "^  - action: ${action}\$"
  assert_action_effect "$PROJECT_DIR/.opencode/agents/auto_shaper_task.md" "$action" allow
done
assert_contains "$PROJECT_DIR/.opencode/agents/auto_shaper_task.md" '^    effect: allow$'
assert_not_contains "$PROJECT_DIR/.opencode/agents/auto_shaper_task.md" '^    effect: deny$'

# A source carrying `delegation: deny` keeps its writer actions and denies
# delegation, so a gate agent can stamp a status or run a shell command but
# cannot spawn a helper or load a skill.
for gate in auto_gate_task auto_gate_git; do
  gate_path="$PROJECT_DIR/.opencode/agents/${gate}.md"
  for action in edit shell; do
    assert_action_effect "$gate_path" "$action" allow
  done
  for action in subagent skill; do
    assert_action_effect "$gate_path" "$action" deny
  done
done

# Every generated read-only agent and every generated agent whose source
# carries `delegation: deny` denies `execute`, so neither role can enter Code
# Mode or reach the MCP, browser, session, and network tools exposed through
# it. Discover the restricted members from the agent sources at run time so a
# newly restricted agent cannot ship without the assertion.
readonly_agents="$(grep -rl '^readonly: true$' "$REPO_ROOT"/plugins/*/agents/*.md | xargs -n1 basename | sed 's/\.md$//' | sort -u)"
delegation_deny_agents="$(grep -rl '^delegation: deny$' "$REPO_ROOT"/plugins/*/agents/*.md | xargs -n1 basename | sed 's/\.md$//' | sort -u)"
[[ -n "$readonly_agents" ]] || fail "expected at least one readonly agent source"
[[ -n "$delegation_deny_agents" ]] || fail "expected at least one delegation: deny agent source"
for agent in $readonly_agents $delegation_deny_agents; do
  assert_action_effect "$PROJECT_DIR/.opencode/agents/${agent}.md" execute deny
done
assert_not_contains "$PROJECT_DIR/.opencode/agents/auto_shaper_task.md" '^  - action: execute$'

# Every generated read-only agent also denies the built-in network actions, so
# a read-only role such as auto_checker_spinner cannot reach the host network
# through webfetch, websearch, or experimental_image_generate. A non-readonly
# agent gains no such deny rule.
assert_file "$PROJECT_DIR/.opencode/agents/auto_checker_spinner.md"
for agent in $readonly_agents; do
  for action in webfetch websearch experimental_image_generate; do
    assert_action_effect "$PROJECT_DIR/.opencode/agents/${agent}.md" "$action" deny
  done
done
for action in webfetch websearch experimental_image_generate; do
  assert_not_contains "$PROJECT_DIR/.opencode/agents/auto_shaper_task.md" "^  - action: ${action}\$"
done

# The source mode passes through: a source stating OPENCODE_mode: primary
# deploys as `mode: primary`, while the sources above state no mode and keep
# the `mode: subagent` default their assertions cover.
assert_file "$PROJECT_DIR/.opencode/agents/spin.md"
assert_contains "$PROJECT_DIR/.opencode/agents/spin.md" '^mode: primary$'
assert_not_contains "$PROJECT_DIR/.opencode/agents/spin.md" '^mode: subagent$'
assert_not_contains "$PROJECT_DIR/.opencode/agents/spin.md" '^model:'
assert_contains "$PROJECT_DIR/.opencode/agents/spin.md" '^permissions:$'
for action in read glob grep edit shell skill subagent; do
  assert_contains "$PROJECT_DIR/.opencode/agents/spin.md" "^  - action: ${action}\$"
done

"$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$PROJECT_DIR" --target opencode --uninstall >/dev/null

[[ ! -e "$PROJECT_DIR/.opencode/skills/task" ]] || fail "uninstall left skill directory"
[[ ! -e "$PROJECT_DIR/.opencode/commands/opencode_fixture_command.md" ]] || fail "uninstall left fixture command"
[[ ! -e "$PROJECT_DIR/.opencode/agents/auto_drift_task.md" ]] || fail "uninstall left agent file"

antigravity_project_out="${SCRATCH}/antigravity-project.out"
"$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$PROJECT_DIR" --target antigravity >"$antigravity_project_out"

assert_dir "$PROJECT_DIR/.agents/skills/task"
assert_file "$PROJECT_DIR/.agents/skills/task/SKILL.md"
assert_file "$PROJECT_DIR/.agents/agents/auto_drift_task.md"
assert_file "$PROJECT_DIR/.agents/agents/auto_reviewer_task.md"
assert_file "$PROJECT_DIR/.agents/agents/auto_verifier_task.md"
assert_file "$PROJECT_DIR/.agents/agents/auto_gate_task.md"
assert_file "$PROJECT_DIR/.agents/hooks/charter_guardrail.sh"
assert_file "$PROJECT_DIR/.agents/hooks.json"

grep -q 'Antigravity command workflow deployment is not supported' "$antigravity_project_out" ||
  fail "Antigravity command artifact should be explicitly skipped"
[[ ! -e "$PROJECT_DIR/.agents/commands" ]] || fail "Antigravity should not create a commands directory"
if grep -Fq $'\tantigravity\tcommand\t' "$DEPLOY_LOG"; then
  fail "Antigravity command skip should not be logged as a deployment"
fi

jq -e '.charter_guardrail.PreToolUse[] | select(.matcher == "*") | .hooks[] |
  select(.type == "command" and .command == ".agents/hooks/charter_guardrail.sh")' \
  "$PROJECT_DIR/.agents/hooks.json" >/dev/null ||
  fail "Antigravity project hooks.json should merge charter_guardrail with project-relative command"

assert_contains "$PROJECT_DIR/.agents/agents/auto_drift_task.md" '^mainAgent: false$'
assert_not_contains "$PROJECT_DIR/.agents/agents/auto_drift_task.md" '^subagent: true$'
assert_contains "$PROJECT_DIR/.agents/agents/auto_drift_task.md" '^tools: \[view_file, grep_search, run_command\]$'
assert_contains "$PROJECT_DIR/.agents/agents/auto_drift_task.md" '^commandExecutionPolicy: sandbox$'
assert_not_contains "$PROJECT_DIR/.agents/agents/auto_drift_task.md" '^model:'
assert_not_contains "$PROJECT_DIR/.agents/agents/auto_drift_task.md" '^(effort|version):'
assert_not_contains "$PROJECT_DIR/.agents/agents/auto_drift_task.md" 'read_file|edit_file|flash_lite'

assert_contains "$PROJECT_DIR/.agents/agents/auto_reviewer_task.md" '^mainAgent: false$'
assert_contains "$PROJECT_DIR/.agents/agents/auto_reviewer_task.md" '^tools: \[view_file, grep_search\]$'
assert_contains "$PROJECT_DIR/.agents/agents/auto_reviewer_task.md" '^commandExecutionPolicy: off$'
assert_not_contains "$PROJECT_DIR/.agents/agents/auto_reviewer_task.md" '^(effort|version):'
assert_not_contains "$PROJECT_DIR/.agents/agents/auto_reviewer_task.md" 'read_file|edit_file'

assert_contains "$PROJECT_DIR/.agents/agents/auto_verifier_task.md" '^commandExecutionPolicy: off$'
assert_not_contains "$PROJECT_DIR/.agents/agents/auto_verifier_task.md" '^(effort|version):'
assert_not_contains "$PROJECT_DIR/.agents/agents/auto_gate_task.md" '^tools:'
assert_contains "$PROJECT_DIR/.agents/agents/auto_gate_task.md" '^name: auto_gate_task$'
assert_contains "$PROJECT_DIR/.agents/agents/auto_gate_task.md" '^description:'

skill_log_count="$(grep -Fc "$PROJECT_DIR/.agents/skills/task"$'\t' "$DEPLOY_LOG")"
[[ "$skill_log_count" -eq 1 ]] || fail "expected one log line for shared .agents/skills/task, got $skill_log_count"
grep -F "$PROJECT_DIR/.agents/skills/task"$'\t' "$DEPLOY_LOG" | grep -Fq $'\tcodex\tskill\t' ||
  fail "shared .agents/skills/task should be logged under codex owner"

"$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$PROJECT_DIR" --target antigravity --uninstall >/dev/null
[[ ! -e "$PROJECT_DIR/.agents/agents/auto_drift_task.md" ]] || fail "Antigravity uninstall left agent file"
assert_dir "$PROJECT_DIR/.agents/skills/task"

"$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$PROJECT_DIR" --target codex --uninstall >/dev/null
[[ ! -e "$PROJECT_DIR/.agents/skills/task" ]] || fail "Codex uninstall should remove shared skill directory"

# ---------------------------------------------------------------------------
# Python bytecode exclusion.
#
# Two fixture skills carry byte-identical real files; one of them additionally
# carries the build residue a bundled Python script leaves behind — a
# scripts/__pycache__/ tree and a stray scripts/*.pyc outside it.
# ---------------------------------------------------------------------------
DIRTY_SRC="${BYTECODE_PLUGIN}/skills/__bytecode_dirty"
CLEAN_SRC="${BYTECODE_PLUGIN}/skills/__bytecode_clean"

mkdir -p "$DIRTY_SRC/scripts" "$CLEAN_SRC/scripts" "$BYTECODE_PROJECT_DIR"

for skill_dir in "$DIRTY_SRC" "$CLEAN_SRC"; do
  cat > "$skill_dir/SKILL.md" <<'SKILL'
---
name: bytecode_fixture
description: Fixture skill that exists only while the deployment bytecode regression test runs.
version: 1.0.0
---

# bytecode_fixture

This skill exists only while the deployment bytecode regression test runs.
SKILL
  cat > "$skill_dir/scripts/lint.py" <<'HELPER'
#!/usr/bin/env python3
"""Bundled helper standing in for a real skill script."""
print("fixture")
HELPER
done

mkdir -p "$DIRTY_SRC/scripts/__pycache__"
printf '\x00\x01fake-bytecode\n' > "$DIRTY_SRC/scripts/__pycache__/lint.cpython-314.pyc"
printf '\x00\x01fake-bytecode\n' > "$DIRTY_SRC/scripts/stray.pyc"

"$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$BYTECODE_PROJECT_DIR" --target opencode --type skill >/dev/null

DIRTY_DEST="$BYTECODE_PROJECT_DIR/.opencode/skills/__bytecode_dirty"
CLEAN_DEST="$BYTECODE_PROJECT_DIR/.opencode/skills/__bytecode_clean"

# The bytecode-carrying source deploys its real files and nothing else.
assert_dir "$DIRTY_DEST"
assert_file "$DIRTY_DEST/SKILL.md"
assert_file "$DIRTY_DEST/scripts/lint.py"
assert_no_bytecode "$DIRTY_DEST"

# ... and lands byte-identical to the same skill deployed without residue.
diff <(snapshot_tree "$DIRTY_DEST") <(snapshot_tree "$CLEAN_DEST") ||
  fail "bytecode-carrying source did not deploy byte-identically to a clean source"

# The prune removes nothing else: a residue-free source round-trips exactly.
diff <(snapshot_tree "$CLEAN_SRC") <(snapshot_tree "$CLEAN_DEST") ||
  fail "residue-free skill destination diverged from its source"

# Already-shipped bytecode self-heals on the next deploy, with no migration pass.
mkdir -p "$DIRTY_DEST/scripts/__pycache__"
printf '\x00\x01stale-bytecode\n' > "$DIRTY_DEST/scripts/__pycache__/lint.cpython-314.pyc"
printf '\x00\x01stale-bytecode\n' > "$DIRTY_DEST/scripts/stale.pyc"

"$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$BYTECODE_PROJECT_DIR" --target opencode --type skill >/dev/null

assert_file "$DIRTY_DEST/SKILL.md"
assert_no_bytecode "$DIRTY_DEST"
[[ ! -e "$DIRTY_DEST/scripts/stale.pyc" ]] || fail "redeploy left a stale .pyc in place"

# ---------------------------------------------------------------------------
# Harness plugin packages deploy as whole directories, to OpenCode only.
#
# A plugin artifact is a self-contained package directory under
# harness-plugins/<harness>/<name>/, not a file in an asset folder. It deploys
# as one directory into the OpenCode plugin discovery root and is skipped for
# every other target, because only OpenCode has a plugin directory concept.
# ---------------------------------------------------------------------------
PLUGIN_PROJECT_DIR="${SCRATCH}/plugin-project"
PLUGIN_HARNESS_ROOT="${REPO_ROOT}/harness-plugins/__plugin_deploy_test"
PLUGIN_SRC="${PLUGIN_HARNESS_ROOT}/__plugin_fixture"
# The fixture root sits at a fixed repo path rather than under SCRATCH, so an
# earlier aborted run can leave a tree behind. Clear it before writing, so a
# leftover vendor tree or renamed component cannot fail this run for the wrong
# reason.
rm -rf "$PLUGIN_HARNESS_ROOT"
mkdir -p "$PLUGIN_SRC/src" "$PLUGIN_SRC/test" "$PLUGIN_PROJECT_DIR"

cat > "$PLUGIN_SRC/package.json" <<'PKG'
{
  "name": "opencode-plugin-fixture",
  "version": "1.0.0",
  "type": "module",
  "exports": { ".": "./index.ts" }
}
PKG
cat > "$PLUGIN_SRC/index.ts" <<'PLUGIN'
export { default } from "./src/index.js"
PLUGIN
cat > "$PLUGIN_SRC/src/index.ts" <<'PLUGIN'
export default { id: "__plugin_fixture" }
PLUGIN
cat > "$PLUGIN_SRC/README.md" <<'PLUGIN'
# __plugin_fixture

This package exists only while the deployment plugin regression test runs.
PLUGIN

"$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$PLUGIN_PROJECT_DIR" --target opencode --type plugin >/dev/null

PLUGIN_DEST="$PLUGIN_PROJECT_DIR/.opencode/plugins/__plugin_fixture"
assert_dir "$PLUGIN_DEST"
assert_file "$PLUGIN_DEST/package.json"
assert_file "$PLUGIN_DEST/index.ts"
assert_file "$PLUGIN_DEST/src/index.ts"
assert_file "$PLUGIN_DEST/README.md"

# The deployed package is byte-identical to its source: a plugin directory is
# copied wholesale, with no per-file transform.
diff <(snapshot_tree "$PLUGIN_SRC") <(snapshot_tree "$PLUGIN_DEST") ||
  fail "deployed plugin package diverged from its source"

# Plugin discovery is separate from the asset-folder roots, so a plugin
# package never leaks into the skill, agent, command, or hook deploys.
"$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$PLUGIN_PROJECT_DIR" --target opencode --type skill >/dev/null
[[ ! -e "$PLUGIN_PROJECT_DIR/.opencode/skills/__plugin_fixture" ]] ||
  fail "plugin package leaked into the skill deploy"

# The log records one entry for the directory, and --uninstall removes it.
printf '%s\t%s\t%s\t%s\n' "$PLUGIN_DEST" opencode plugin "$PLUGIN_SRC" >> "$DEPLOY_LOG"
"$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$PLUGIN_PROJECT_DIR" --uninstall >/dev/null
[[ ! -e "$PLUGIN_DEST" ]] || fail "--uninstall left the deployed plugin directory in place"

# A vendor tree beside the plugins is not a plugin. Only a directory carrying a
# package manifest is discovered, so `bun install` leaving node_modules under
# the harness root cannot turn a dependency tree into a deployed artifact.
mkdir -p "${PLUGIN_HARNESS_ROOT}/node_modules/some-dependency"
printf '{"name":"some-dependency"}\n' > "${PLUGIN_HARNESS_ROOT}/node_modules/some-dependency/package.json"
PLUGIN_DISCOVERY="$("$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$PLUGIN_PROJECT_DIR" --target opencode --type plugin --dry-run)"
[[ "$PLUGIN_DISCOVERY" != *"node_modules"* ]] ||
  fail "a vendor tree under the harness root was discovered as a plugin"

# A vendor tree inside a plugin package never reaches the deployed copy: the
# harness supplies the plugin API, so the package needs no dependencies of its
# own at the target.
mkdir -p "$PLUGIN_SRC/node_modules/inner-dependency"
printf '{"name":"inner-dependency"}\n' > "$PLUGIN_SRC/node_modules/inner-dependency/package.json"
"$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$PLUGIN_PROJECT_DIR" --target opencode --type plugin >/dev/null
[[ ! -e "$PLUGIN_DEST/node_modules" ]] ||
  fail "a plugin's vendor tree was copied into the plugin discovery root"
assert_file "$PLUGIN_DEST/package.json"
rm -rf "$PLUGIN_SRC/node_modules" "${PLUGIN_HARNESS_ROOT}/node_modules"

# A redeploy replaces the package rather than merging over it, so a component
# removed or renamed upstream disappears from the target.
printf 'stale\n' > "$PLUGIN_SRC/src/obsolete.ts"
mkdir -p "$PLUGIN_SRC/legacy"
printf 'stale\n' > "$PLUGIN_SRC/legacy/old.ts"
"$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$PLUGIN_PROJECT_DIR" --target opencode --type plugin >/dev/null
assert_file "$PLUGIN_DEST/src/obsolete.ts"

rm -f "$PLUGIN_SRC/src/obsolete.ts"
mv "$PLUGIN_SRC/legacy" "$PLUGIN_SRC/renamed"
"$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$PLUGIN_PROJECT_DIR" --target opencode --type plugin >/dev/null
[[ ! -e "$PLUGIN_DEST/src/obsolete.ts" ]] ||
  fail "a file removed upstream survived the redeploy"
[[ ! -e "$PLUGIN_DEST/legacy" ]] ||
  fail "a directory renamed upstream survived the redeploy"
assert_file "$PLUGIN_DEST/renamed/old.ts"

# The package on the target still matches its source exactly after the redeploy.
diff <(snapshot_tree "$PLUGIN_SRC") <(snapshot_tree "$PLUGIN_DEST") ||
  fail "redeployed plugin package diverged from its source"

rm -rf "$PLUGIN_HARNESS_ROOT" "$PLUGIN_PROJECT_DIR"

# ---------------------------------------------------------------------------
# OpenCode hook bridge. OpenCode has no declarative hook config, so the
# charter guardrail ships as a script beside a bridge plugin package: the hook
# deploy copies only the `.sh` into `.opencode/hooks/`, the plugin deploy
# copies the whole package into `.opencode/plugins/charter-guardrail/`, and the
# package resolves the script at `../../hooks/charter_guardrail.sh`. Every JSON
# hook config is skipped, no other target receives the package, and uninstall
# removes both recorded artefacts.
# ---------------------------------------------------------------------------
OPENCODE_HOOK_PROJECT="${SCRATCH}/opencode-hook-project"
OPENCODE_HOOK_LOG="${SCRATCH}/opencode-hook.log"
mkdir -p "$OPENCODE_HOOK_PROJECT"

HOOK_OUT="$(DEPLOYED_ARTIFACTS_LOG="$OPENCODE_HOOK_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$OPENCODE_HOOK_PROJECT" --target opencode --type hook)"

HOOK_DEST="$OPENCODE_HOOK_PROJECT/.opencode/hooks/charter_guardrail.sh"
assert_file "$HOOK_DEST"
[[ -x "$HOOK_DEST" ]] || fail "opencode hook script should be executable: $HOOK_DEST"
HOOK_JSON_COUNT="$(find "$OPENCODE_HOOK_PROJECT/.opencode/hooks" -type f -name '*.json' | wc -l | tr -d ' ')"
[[ "$HOOK_JSON_COUNT" == "0" ]] ||
  fail "opencode hook deploy wrote JSON hook configs, which OpenCode cannot load"
for hook_config_path in "$REPO_ROOT"/plugins/*/hooks/*.json; do
  [[ -f "$hook_config_path" ]] || continue
  hook_config="$(basename "$hook_config_path")"
  hook_config="${hook_config%.json}"
  # A `*legacy*` file is filtered out by the deploy config, so it never reaches
  # the opencode arm and produces no skip line.
  [[ "$hook_config" == *legacy* ]] && continue
  HOOK_CONFIG_FOUND=true
  printf '%s\n' "$HOOK_OUT" | grep -q "skip.*\[${hook_config}\] OpenCode has no declarative hook config" ||
    fail "opencode hook deploy should skip the JSON hook config: $hook_config"
done
[[ "${HOOK_CONFIG_FOUND:-false}" == true ]] ||
  fail "expected at least one JSON hook config to prove the opencode skip"

PLUGIN_OUT="$(DEPLOYED_ARTIFACTS_LOG="$OPENCODE_HOOK_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$OPENCODE_HOOK_PROJECT" --target opencode --type plugin --only charter-guardrail)"
[[ "$PLUGIN_OUT" == *"charter-guardrail"* ]] ||
  fail "opencode plugin deploy should report the charter-guardrail package"

GUARDRAIL_DEST="$OPENCODE_HOOK_PROJECT/.opencode/plugins/charter-guardrail"
assert_dir "$GUARDRAIL_DEST"
assert_file "$GUARDRAIL_DEST/package.json"
assert_file "$GUARDRAIL_DEST/server.ts"
assert_file "$GUARDRAIL_DEST/src/guardrail.ts"
assert_file "$GUARDRAIL_DEST/README.md"
grep -q 'hooks/charter_guardrail.sh' "$GUARDRAIL_DEST/README.md" ||
  fail "charter-guardrail README should name the deployed script path the package resolves"
[[ ! -e "$GUARDRAIL_DEST/node_modules" ]] ||
  fail "charter-guardrail vendor tree was copied into the plugin discovery root"

# Only OpenCode has a plugin directory, so every other target reports a skip and
# writes no part of the package.
OTHER_OUT="$(DEPLOYED_ARTIFACTS_LOG="$OPENCODE_HOOK_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$OPENCODE_HOOK_PROJECT" --target claude,codex,cursor,vscode --type plugin --only charter-guardrail)"
for other_target in claude codex cursor vscode; do
  printf '%s\n' "$OTHER_OUT" | grep -q "skip.*\[charter-guardrail\] plugin deployment not implemented for ${other_target}" ||
    fail "charter-guardrail should report a plugin skip for target: $other_target"
done
LEAKED="$(find "$OPENCODE_HOOK_PROJECT" -name 'charter-guardrail' -not -path "$GUARDRAIL_DEST*" -print)"
[[ -z "$LEAKED" ]] || fail "charter-guardrail leaked into a non-OpenCode target tree:"$'\n'"$LEAKED"

# Uninstall removes both the deployed package and the deployed script that the
# scratch log records.
DEPLOYED_ARTIFACTS_LOG="$OPENCODE_HOOK_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --uninstall --target opencode --project-dir "$OPENCODE_HOOK_PROJECT" >/dev/null
[[ ! -e "$GUARDRAIL_DEST" ]] || fail "--uninstall left the deployed charter-guardrail package in place"
[[ ! -e "$HOOK_DEST" ]] || fail "--uninstall left the deployed charter_guardrail.sh in place"

rm -rf "$OPENCODE_HOOK_PROJECT"

# ---------------------------------------------------------------------------
# Backup copy skips sockets and FIFOs instead of aborting.
# ---------------------------------------------------------------------------
BACKUP_HOME="${SCRATCH}/backup-home"
mkdir -p "$BACKUP_HOME/.claude/kept dir"
printf 'keep\n' > "$BACKUP_HOME/.claude/kept dir/notes.txt"
printf 'target\n' > "$BACKUP_HOME/.claude/real.txt"
ln -s "real.txt" "$BACKUP_HOME/.claude/link.txt"
mkfifo "$BACKUP_HOME/.claude/live.pipe"
python3 -c 'import socket, sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])' \
  "$BACKUP_HOME/.claude/ipc.sock"

HOME="$BACKUP_HOME" "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target claude --type style >/dev/null

shopt -s nullglob
backup_dirs=("$BACKUP_HOME"/.claude_*)
shopt -u nullglob
[[ ${#backup_dirs[@]} -eq 1 ]] || fail "expected one ~/.claude_<timestamp> backup, got ${#backup_dirs[@]}"
bak="${backup_dirs[0]}"
assert_file "$bak/kept dir/notes.txt"
assert_contains "$bak/kept dir/notes.txt" '^keep$'
assert_file "$bak/real.txt"
[[ -L "$bak/link.txt" ]] || fail "backup dropped the symlink"
[[ "$(readlink "$bak/link.txt")" == "real.txt" ]] || fail "backup symlink target changed"
[[ ! -e "$bak/ipc.sock" ]] || fail "backup copied the socket"
[[ ! -p "$bak/live.pipe" && ! -e "$bak/live.pipe" ]] || fail "backup copied the FIFO"

# ---------------------------------------------------------------------------
# Backup copy accepts openrsync vanished-file exit 23 and Samba exit 24,
# and still fails a permission-shaped openrsync 23.
# ---------------------------------------------------------------------------
STUB_RSYNC_DIR="${SCRATCH}/rsync-stub"
mkdir -p "$STUB_RSYNC_DIR"
cat >"$STUB_RSYNC_DIR/rsync" <<'EOF'
#!/usr/bin/env bash
set +e
n=$#
offset=$((n - 1))
src="${@:$offset:1}"
dst="${@:$n:1}"
mkdir -p "$dst"
if [[ -d "$src" ]]; then
  cp -R "${src}." "$dst"
fi
case "${STUB_RSYNC_MODE:-}" in
  openrsync-vanished)
    printf '%s\n' 'rsync(12345): error: notes.txt: open (2) in .claude: No such file or directory' >&2
    exit 23
    ;;
  openrsync-denied)
    printf '%s\n' 'rsync(12345): error: secret: open (2) in .claude: Permission denied' >&2
    exit 23
    ;;
  samba-vanished)
    exit 24
    ;;
esac
exit 1
EOF
chmod +x "$STUB_RSYNC_DIR/rsync"

run_stub_backup_deploy() {
  local mode="$1"
  local home="$2"
  mkdir -p "$home/.claude"
  printf 'keep\n' >"$home/.claude/notes.txt"
  STUB_RSYNC_MODE="$mode" PATH="$STUB_RSYNC_DIR:$PATH" HOME="$home" \
    "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target claude --type style
}

assert_one_claude_backup() {
  local home="$1"
  local backups
  shopt -s nullglob
  backups=("$home"/.claude_*)
  shopt -u nullglob
  [[ ${#backups[@]} -eq 1 ]] || fail "expected one backup under $home, got ${#backups[@]}"
  assert_file "${backups[0]}/notes.txt"
}

VANISH_HOME="${SCRATCH}/vanish-home"
run_stub_backup_deploy openrsync-vanished "$VANISH_HOME" >/dev/null
assert_one_claude_backup "$VANISH_HOME"

SAMBA_HOME="${SCRATCH}/samba-vanish-home"
run_stub_backup_deploy samba-vanished "$SAMBA_HOME" >/dev/null
assert_one_claude_backup "$SAMBA_HOME"

DENIED_HOME="${SCRATCH}/denied-home"
denied_rc=0
denied_out="$(run_stub_backup_deploy openrsync-denied "$DENIED_HOME" 2>&1)" || denied_rc=$?
[[ "$denied_rc" -ne 0 ]] || fail "permission-shaped openrsync 23 succeeded"
grep -Fq 'backup-copy' <<< "$denied_out" ||
  fail "permission-shaped openrsync 23 did not print backup-copy in: $denied_out"
grep -Fq 'rsync exited 23' <<< "$denied_out" ||
  fail "permission-shaped openrsync 23 did not name exit 23 in: $denied_out"

# ---------------------------------------------------------------------------
# Startup gate names jq, perl, and rsync when PATH lacks them.
# ---------------------------------------------------------------------------
link_cmd() {
  local dest_dir="$1" name="$2"
  ln -s "$(command -v "$name")" "$dest_dir/$name"
}

assert_startup_requires() {
  local missing="$1"
  shift
  local tool_dir out rc=0
  tool_dir="$(mktemp -d "${SCRATCH}/tools.XXXXXX")"
  link_cmd "$tool_dir" dirname
  local present
  for present in "$@"; do
    link_cmd "$tool_dir" "$present"
  done
  out="$(PATH="$tool_dir" HOME="$HOME_DIR" "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --dry-run 2>&1)" || rc=$?
  [[ "$rc" -ne 0 ]] || fail "deploy dry-run succeeded without $missing"
  grep -Fq "$missing is required for deployment" <<< "$out" ||
    fail "missing $missing did not name $missing in: $out"
}

assert_startup_requires jq perl rsync
assert_startup_requires perl jq rsync
assert_startup_requires rsync jq perl

cleanup_tool_dir="$(mktemp -d "${SCRATCH}/cleanup-tools.XXXXXX")"
link_cmd "$cleanup_tool_dir" dirname
for extra in mkdir rm cat mktemp basename uname date sort mv; do
  link_cmd "$cleanup_tool_dir" "$extra"
done
cleanup_rc=0
cleanup_out="$(
  PATH="$cleanup_tool_dir" HOME="$HOME_DIR" \
    "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --clear-backups 2>&1
)" || cleanup_rc=$?
[[ "$cleanup_rc" -eq 0 ]] || fail "clear-backups without jq, perl, and rsync failed: $cleanup_out"
for gated in jq perl rsync; do
  if grep -Fq "$gated is required for deployment" <<< "$cleanup_out"; then
    fail "clear-backups still required $gated in: $cleanup_out"
  fi
done

# ---------------------------------------------------------------------------
# DEPLOYED_ARTIFACTS_LOG override and --only
# ---------------------------------------------------------------------------
only_home="${SCRATCH}/only-home"
only_log="${SCRATCH}/only-deployed.log"
mkdir -p "$only_home"
help_text="$("$DEPLOY_BASH" "$DEPLOY_SCRIPT" --help)"
printf '%s\n' "$help_text" | grep -Fq -- 'DEPLOYED_ARTIFACTS_LOG' ||
  fail "help text should name DEPLOYED_ARTIFACTS_LOG"
printf '%s\n' "$help_text" | grep -Fq -- '--only' ||
  fail "help text should name --only"
header_text="$(sed -n '1,60p' "$DEPLOY_SCRIPT")"
printf '%s\n' "$header_text" | grep -Fq -- 'DEPLOYED_ARTIFACTS_LOG' ||
  fail "header comment should name DEPLOYED_ARTIFACTS_LOG"
printf '%s\n' "$header_text" | grep -Fq -- '--only' ||
  fail "header comment should name --only"

default_log="$only_home/.ai_asset_deploy/deployed.log"
[[ ! -e "$default_log" ]] ||
  fail "the scratch home already holds a default log before the override run"
# No --type: --only alone must narrow every artefact type to the named set.
HOME="$only_home" DEPLOYED_ARTIFACTS_LOG="$only_log" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target claude \
  --only language_humanizer,format_markdown >/dev/null
assert_file "$only_home/.claude/skills/language_humanizer/SKILL.md"
assert_file "$only_home/.claude/skills/format_markdown/SKILL.md"
# Three levels down covers every skill, agent, style, command, hook, settings
# file, and backup a global deploy writes, so the listing proves exactness.
only_listing="$(cd "$only_home" && find . -mindepth 1 -maxdepth 3 | LC_ALL=C sort | tr '\n' ' ')"
only_expected="./.claude ./.claude/skills ./.claude/skills/format_markdown ./.claude/skills/language_humanizer "
[[ "$only_listing" == "$only_expected" ]] ||
  fail "--only should deploy exactly the named skills, got: $only_listing"
assert_file "$only_log"
[[ ! -e "$default_log" ]] ||
  fail "DEPLOYED_ARTIFACTS_LOG override still wrote the home default log"

# Uninstall reads the log and never --only, so the pair must abort before it
# removes anything rather than uninstall every logged artefact.
uninstall_only_rc=0
uninstall_only_out="$(
  HOME="$only_home" DEPLOYED_ARTIFACTS_LOG="$only_log" \
    "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --uninstall --target claude \
    --only format_markdown 2>&1
)" || uninstall_only_rc=$?
[[ "$uninstall_only_rc" -ne 0 ]] ||
  fail "--uninstall with --only should abort, got: $uninstall_only_out"
printf '%s\n' "$uninstall_only_out" | grep -Fq -- 'cannot be combined with --uninstall' ||
  fail "--uninstall with --only should name both flags, got: $uninstall_only_out"
assert_file "$only_home/.claude/skills/language_humanizer/SKILL.md"
assert_file "$only_home/.claude/skills/format_markdown/SKILL.md"

# An unknown --only name aborts before any backup or copy. A name that --type
# filters out stays known, which is how tests/lib/micro_deploy.py calls it.
unknown_home="${SCRATCH}/only-unknown-home"
unknown_log="${SCRATCH}/only-unknown.log"
mkdir -p "$unknown_home"
unknown_rc=0
unknown_out="$(
  HOME="$unknown_home" DEPLOYED_ARTIFACTS_LOG="$unknown_log" \
    "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target claude \
    --only language_humanizer,no_such_artefact 2>&1
)" || unknown_rc=$?
[[ "$unknown_rc" -ne 0 ]] ||
  fail "--only with an unknown name should abort, got: $unknown_out"
printf '%s\n' "$unknown_out" | grep -Fq -- "Unknown artefact name 'no_such_artefact'" ||
  fail "--only should name the unknown artefact, got: $unknown_out"
[[ -z "$(ls -A "$unknown_home")" ]] ||
  fail "--only with an unknown name should write nothing, got: $(ls -A "$unknown_home")"
HOME="$unknown_home" DEPLOYED_ARTIFACTS_LOG="$unknown_log" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target claude --type skill \
  --only language_humanizer,natural-language >/dev/null ||
  fail "--only should accept a name that --type filters out"
assert_file "$unknown_home/.claude/skills/language_humanizer/SKILL.md"

# An empty filter means "no filter" downstream, so an --only value that names
# nothing has to abort rather than deploy every artefact.
empty_home="${SCRATCH}/only-empty-home"
mkdir -p "$empty_home"
for empty_only in "" " , "; do
  empty_rc=0
  empty_out="$(
    HOME="$empty_home" DEPLOYED_ARTIFACTS_LOG="${SCRATCH}/only-empty.log" \
      "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target claude \
      --only "$empty_only" 2>&1
  )" || empty_rc=$?
  [[ "$empty_rc" -ne 0 ]] ||
    fail "--only '$empty_only' should abort, got: $empty_out"
  printf '%s\n' "$empty_out" | grep -Fq -- '--only needs at least one artefact name' ||
    fail "--only '$empty_only' should say it needs a name, got: $empty_out"
done
[[ -z "$(ls -A "$empty_home")" ]] ||
  fail "--only with no name should write nothing, got: $(ls -A "$empty_home")"

# --only is a deploy filter, so a --clear-backups run with no scope stops with
# the missing-scope error rather than clearing backups and ignoring it. The
# control run without --only proves cleanup would remove the planted backup.
cleanup_only_home="${SCRATCH}/only-cleanup-home"
cleanup_only_backup="${cleanup_only_home}/.claude_20260101_000000"
mkdir -p "$cleanup_only_backup"
printf 'backup\n' > "$cleanup_only_backup/marker"
cleanup_only_rc=0
cleanup_only_out="$(
  HOME="$cleanup_only_home" DEPLOYED_ARTIFACTS_LOG="${SCRATCH}/only-cleanup.log" \
    "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --clear-backups --target claude \
    --only language_humanizer 2>&1
)" || cleanup_only_rc=$?
[[ "$cleanup_only_rc" -ne 0 ]] ||
  fail "--clear-backups with --only and no scope should abort, got: $cleanup_only_out"
printf '%s\n' "$cleanup_only_out" | grep -Fq -- 'requires an explicit scope' ||
  fail "--clear-backups with --only should name the missing scope, got: $cleanup_only_out"
assert_file "$cleanup_only_backup/marker"
HOME="$cleanup_only_home" DEPLOYED_ARTIFACTS_LOG="${SCRATCH}/only-cleanup.log" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --clear-backups --target claude >/dev/null ||
  fail "cleanup-only --clear-backups without --only should succeed"
[[ ! -e "$cleanup_only_backup" ]] ||
  fail "cleanup-only --clear-backups should remove the planted managed backup"

# ---------------------------------------------------------------------------
# Scoped --uninstall limits removal to the scope it names.
#
# The shared fixture deploys the language_humanizer skill for the claude
# target into the scratch home (global scope) and into two scratch projects,
# staged afresh before each consuming scenario, so every scenario observes the
# copies and log entries it asserts on. A dry run reports what it would remove
# on the would-rm, would-strip, and would-restore labels; an entry the run
# leaves unselected stays out of that listing and is reported on the skip
# label as "out-of-scope for this uninstall: <logged path>".
# ---------------------------------------------------------------------------
SCOPE_HOME="${SCRATCH}/scope-home"
SCOPE_P1="${SCRATCH}/scope-p1"
SCOPE_P2="${SCRATCH}/scope-p2"
SCOPE_LOG="${SCRATCH}/scope-deployed.log"
SCOPE_SKILL="language_humanizer"
SCOPE_HOME_DEST="${SCOPE_HOME}/.claude/skills/${SCOPE_SKILL}"
SCOPE_P1_DEST="${SCOPE_P1}/.claude/skills/${SCOPE_SKILL}"
SCOPE_P2_DEST="${SCOPE_P2}/.claude/skills/${SCOPE_SKILL}"
SCOPE_HOME_KEY="${SCOPE_HOME}/.claude/settings.json[outputStyle]"
SCOPE_P1_KEY="${SCOPE_P1}/.claude/settings.json[outputStyle]"
SCOPE_P2_KEY="${SCOPE_P2}/.claude/settings.json[outputStyle]"

scope_deploy() {
  HOME="$SCOPE_HOME" DEPLOYED_ARTIFACTS_LOG="$SCOPE_LOG" \
    "$DEPLOY_BASH" "$DEPLOY_SCRIPT" "$@" \
    --target claude --type skill --only "$SCOPE_SKILL" >/dev/null
}

scope_stage_all() {
  mkdir -p "$SCOPE_HOME" "$SCOPE_P1" "$SCOPE_P2"
  rm -f "$SCOPE_LOG"
  rm -rf "$SCOPE_HOME/.claude" "$SCOPE_P1/.claude" "$SCOPE_P2/.claude"
  scope_deploy --global
  scope_deploy --project-dir "$SCOPE_P1"
  scope_deploy --project-dir "$SCOPE_P2"
  assert_file "$SCOPE_HOME_DEST/SKILL.md"
  assert_file "$SCOPE_P1_DEST/SKILL.md"
  assert_file "$SCOPE_P2_DEST/SKILL.md"
}

scope_uninstall() {
  HOME="$SCOPE_HOME" DEPLOYED_ARTIFACTS_LOG="$SCOPE_LOG" \
    "$DEPLOY_BASH" "$DEPLOY_SCRIPT" "$@" \
    --target claude --type skill --uninstall
}

scope_uninstall_dry() {
  HOME="$SCOPE_HOME" DEPLOYED_ARTIFACTS_LOG="$SCOPE_LOG" \
    "$DEPLOY_BASH" "$DEPLOY_SCRIPT" "$@" \
    --target claude --type skill --uninstall --dry-run
}

assert_scope_reported() {
  local output="$1" path="$2"
  grep -Fq "out-of-scope for this uninstall: $path" <<< "$output" ||
    fail "expected out-of-scope report for $path, got: $output"
}

assert_unlisted() {
  local output="$1" path="$2"
  if printf '%s\n' "$output" | grep -E 'would-(rm|strip|restore)' | grep -Fq -- "$path"; then
    fail "expected $path to stay out of the removal listing, got: $output"
  fi
}

assert_log_has() {
  grep -Fq -- "$1" "$SCOPE_LOG" || fail "expected the deploy log to keep $1"
}

assert_log_lacks() {
  if grep -Fq -- "$1" "$SCOPE_LOG"; then
    fail "expected the deploy log to drop $1"
  fi
}

# --project-dir <first project> removes only that project.
scope_stage_all
scope_uninstall --project-dir "$SCOPE_P1" >/dev/null
[[ ! -e "$SCOPE_P1_DEST" ]] || fail "project uninstall should remove the first project's copy"
assert_file "$SCOPE_HOME_DEST/SKILL.md"
assert_file "$SCOPE_P2_DEST/SKILL.md"
assert_log_lacks "$SCOPE_P1_DEST"
assert_log_has "$SCOPE_HOME_DEST"
assert_log_has "$SCOPE_P2_DEST"

# --global removes only the global scope and reports the mismatched entry.
scope_stage_all
global_out="$(scope_uninstall --global)"
[[ ! -e "$SCOPE_HOME_DEST" ]] || fail "global uninstall should remove the global copy"
assert_file "$SCOPE_P1_DEST/SKILL.md"
assert_file "$SCOPE_P2_DEST/SKILL.md"
assert_log_lacks "$SCOPE_HOME_DEST"
assert_log_has "$SCOPE_P1_DEST"
assert_log_has "$SCOPE_P2_DEST"
assert_scope_reported "$global_out" "$SCOPE_P1_DEST"

# --project-dir dry run lists exactly the first project's copy.
scope_stage_all
p1_dry="$(scope_uninstall_dry --project-dir "$SCOPE_P1")"
[[ "$(printf '%s\n' "$p1_dry" | grep -c 'would-rm' || true)" -eq 1 ]] ||
  fail "project dry run should list exactly one would-rm, got: $p1_dry"
printf '%s\n' "$p1_dry" | grep 'would-rm' | grep -Fq -- "$SCOPE_P1_DEST" ||
  fail "project dry run should name the first project's copy, got: $p1_dry"
assert_unlisted "$p1_dry" "$SCOPE_HOME_DEST"
assert_unlisted "$p1_dry" "$SCOPE_P2_DEST"

# --global dry run lists exactly the global copy.
scope_stage_all
global_dry="$(scope_uninstall_dry --global)"
[[ "$(printf '%s\n' "$global_dry" | grep -c 'would-rm' || true)" -eq 1 ]] ||
  fail "global dry run should list exactly one would-rm, got: $global_dry"
printf '%s\n' "$global_dry" | grep 'would-rm' | grep -Fq -- "$SCOPE_HOME_DEST" ||
  fail "global dry run should name the global copy, got: $global_dry"
assert_unlisted "$global_dry" "$SCOPE_P1_DEST"
assert_unlisted "$global_dry" "$SCOPE_P2_DEST"

# Its own fixture: a four-field style path[key] entry for the global settings
# file and for each project's settings file.
scope_stage_settings() {
  mkdir -p "$SCOPE_HOME/.claude" "$SCOPE_P1/.claude" "$SCOPE_P2/.claude"
  rm -f "$SCOPE_LOG"
  printf '%s\n' '{"outputStyle":"home-prior"}' > "$SCOPE_HOME/.claude/settings.json"
  printf '%s\n' '{"outputStyle":"p1-prior"}' > "$SCOPE_P1/.claude/settings.json"
  printf '%s\n' '{"outputStyle":"p2-prior"}' > "$SCOPE_P2/.claude/settings.json"
}

scope_stage_settings
{
  printf '%s\t%s\t%s\t%s\n' "$SCOPE_HOME_KEY" claude style styles/natural-language.md
  printf '%s\t%s\t%s\t%s\n' "$SCOPE_P1_KEY" claude style styles/natural-language.md
  printf '%s\t%s\t%s\t%s\n' "$SCOPE_P2_KEY" claude style styles/natural-language.md
} >> "$SCOPE_LOG"
style_dry="$(
  HOME="$SCOPE_HOME" DEPLOYED_ARTIFACTS_LOG="$SCOPE_LOG" \
    "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$SCOPE_P1" \
    --target claude --type style --uninstall --dry-run
)"
[[ "$(printf '%s\n' "$style_dry" | grep -c 'would-strip' || true)" -eq 1 ]] ||
  fail "four-field style dry run should list exactly one would-strip, got: $style_dry"
printf '%s\n' "$style_dry" | grep 'would-strip' | grep -Fq -- "$SCOPE_P1_KEY" ||
  fail "four-field style dry run should name the first project's key, got: $style_dry"
assert_unlisted "$style_dry" "$SCOPE_HOME_KEY"
assert_unlisted "$style_dry" "$SCOPE_P2_KEY"
assert_log_has "$SCOPE_HOME_KEY"
assert_log_has "$SCOPE_P2_KEY"

# Its own fixture: two five-field style path[key] entries, one per scope.
scope_stage_settings
{
  printf '%s\t%s\t%s\t%s\t%s\n' "$SCOPE_HOME_KEY" claude style styles/natural-language.md '"home-prior"'
  printf '%s\t%s\t%s\t%s\t%s\n' "$SCOPE_P1_KEY" claude style styles/natural-language.md '"p1-prior"'
} >> "$SCOPE_LOG"
restore_dry="$(
  HOME="$SCOPE_HOME" DEPLOYED_ARTIFACTS_LOG="$SCOPE_LOG" \
    "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$SCOPE_P1" \
    --target claude --type style --uninstall --dry-run
)"
[[ "$(printf '%s\n' "$restore_dry" | grep -c 'would-restore' || true)" -eq 1 ]] ||
  fail "five-field style dry run should list exactly one would-restore, got: $restore_dry"
printf '%s\n' "$restore_dry" | grep 'would-restore' | grep -Fq -- "$SCOPE_P1_KEY" ||
  fail "five-field style dry run should name the first project's key, got: $restore_dry"
assert_unlisted "$restore_dry" "$SCOPE_HOME_KEY"

# Same five-field fixture, real run: the first project's entry leaves the log
# and the global line survives verbatim with its prior.
scope_stage_settings
{
  printf '%s\t%s\t%s\t%s\t%s\n' "$SCOPE_HOME_KEY" claude style styles/natural-language.md '"home-prior"'
  printf '%s\t%s\t%s\t%s\t%s\n' "$SCOPE_P1_KEY" claude style styles/natural-language.md '"p1-prior"'
} >> "$SCOPE_LOG"
HOME="$SCOPE_HOME" DEPLOYED_ARTIFACTS_LOG="$SCOPE_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$SCOPE_P1" \
  --target claude --type style --uninstall >/dev/null
assert_log_lacks "$SCOPE_P1_KEY"
global_line="$(printf '%s\t%s\t%s\t%s\t%s' "$SCOPE_HOME_KEY" claude style styles/natural-language.md '"home-prior"')"
grep -Fxq -- "$global_line" "$SCOPE_LOG" ||
  fail "the unselected global five-field line must survive verbatim"

# A scopeless --uninstall still reaches every scope.
scope_stage_all
scope_uninstall >/dev/null
[[ ! -e "$SCOPE_HOME_DEST" ]] || fail "scopeless uninstall should remove the global copy"
[[ ! -e "$SCOPE_P1_DEST" ]] || fail "scopeless uninstall should remove the first project's copy"
[[ ! -e "$SCOPE_P2_DEST" ]] || fail "scopeless uninstall should remove the second project's copy"
assert_log_lacks "$SCOPE_HOME_DEST"
assert_log_lacks "$SCOPE_P1_DEST"
assert_log_lacks "$SCOPE_P2_DEST"

# A neither-form entry under --global is reported and kept.
SCOPE_NEITHER="${SCRATCH}/scope-neither/outside/${SCOPE_SKILL}"
mkdir -p "$SCOPE_NEITHER"
rm -f "$SCOPE_LOG"
printf '%s\t%s\t%s\t%s\n' "$SCOPE_NEITHER" claude skill styles/natural-language.md > "$SCOPE_LOG"
neither_global_out="$(scope_uninstall --global)"
assert_scope_reported "$neither_global_out" "$SCOPE_NEITHER"
[[ -e "$SCOPE_NEITHER" ]] || fail "a neither-form path should stay in place under --global uninstall"
assert_log_has "$SCOPE_NEITHER"

# A retired-target, neither-form entry under --global with no --target filter
# prints its stale line and the scope report, and stays.
SCOPE_RETIRED="${SCRATCH}/scope-neither/retired/${SCOPE_SKILL}"
mkdir -p "$SCOPE_RETIRED"
rm -f "$SCOPE_LOG"
printf '%s\t%s\t%s\t%s\n' "$SCOPE_RETIRED" retiredtool skill styles/natural-language.md > "$SCOPE_LOG"
retired_global_out="$(
  HOME="$SCOPE_HOME" DEPLOYED_ARTIFACTS_LOG="$SCOPE_LOG" \
    "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --type skill --uninstall
)"
grep -Fq "targets removed app 'retiredtool'" <<< "$retired_global_out" ||
  fail "retired-target global run should print the stale line, got: $retired_global_out"
assert_scope_reported "$retired_global_out" "$SCOPE_RETIRED"
[[ -e "$SCOPE_RETIRED" ]] || fail "a retired-target neither-form path should stay under --global"
assert_log_has "$SCOPE_RETIRED"

# A scopeless --uninstall still removes that retired-target entry.
rm -f "$SCOPE_LOG"
printf '%s\t%s\t%s\t%s\n' "$SCOPE_RETIRED" retiredtool skill styles/natural-language.md > "$SCOPE_LOG"
retired_dry="$(
  HOME="$SCOPE_HOME" DEPLOYED_ARTIFACTS_LOG="$SCOPE_LOG" \
    "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --type skill --uninstall --dry-run
)"
printf '%s\n' "$retired_dry" | grep -E 'would-(rm|strip|restore)' | grep -Fq -- "$SCOPE_RETIRED" ||
  fail "scopeless dry run should list the retired-target entry, got: $retired_dry"
HOME="$SCOPE_HOME" DEPLOYED_ARTIFACTS_LOG="$SCOPE_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --type skill --uninstall >/dev/null
[[ ! -e "$SCOPE_RETIRED" ]] || fail "scopeless uninstall should remove the retired-target path"
assert_log_lacks "$SCOPE_RETIRED"

# A neither-form entry under --project-dir is reported and kept.
mkdir -p "$SCOPE_NEITHER"
rm -f "$SCOPE_LOG"
printf '%s\t%s\t%s\t%s\n' "$SCOPE_NEITHER" claude skill styles/natural-language.md > "$SCOPE_LOG"
neither_project_out="$(scope_uninstall --project-dir "$SCOPE_P1")"
assert_scope_reported "$neither_project_out" "$SCOPE_NEITHER"
[[ -e "$SCOPE_NEITHER" ]] || fail "a neither-form path should stay in place under --project-dir uninstall"
assert_log_has "$SCOPE_NEITHER"

# Under --project-dir the global copy and the second project's copy are each
# reported and kept.
scope_stage_all
project_out="$(scope_uninstall --project-dir "$SCOPE_P1")"
assert_scope_reported "$project_out" "$SCOPE_HOME_DEST"
assert_scope_reported "$project_out" "$SCOPE_P2_DEST"
assert_file "$SCOPE_HOME_DEST/SKILL.md"
assert_file "$SCOPE_P2_DEST/SKILL.md"
assert_log_has "$SCOPE_HOME_DEST"
assert_log_has "$SCOPE_P2_DEST"

# A scopeless --uninstall still removes a neither-form entry for a live target.
mkdir -p "$SCOPE_NEITHER"
rm -f "$SCOPE_LOG"
printf '%s\t%s\t%s\t%s\n' "$SCOPE_NEITHER" claude skill styles/natural-language.md > "$SCOPE_LOG"
live_dry="$(
  HOME="$SCOPE_HOME" DEPLOYED_ARTIFACTS_LOG="$SCOPE_LOG" \
    "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --target claude --type skill --uninstall --dry-run
)"
printf '%s\n' "$live_dry" | grep -E 'would-(rm|strip|restore)' | grep -Fq -- "$SCOPE_NEITHER" ||
  fail "scopeless dry run should list the neither-form entry, got: $live_dry"
HOME="$SCOPE_HOME" DEPLOYED_ARTIFACTS_LOG="$SCOPE_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --target claude --type skill --uninstall >/dev/null
[[ ! -e "$SCOPE_NEITHER" ]] || fail "scopeless uninstall should remove the neither-form path"
assert_log_lacks "$SCOPE_NEITHER"

# ---------------------------------------------------------------------------
# logged_path_scope derives a logged entry's scope from its deployed path and
# target id, through the style_run.sh sourcing pattern (argv + scratch HOME).
# ---------------------------------------------------------------------------
SCOPE_HELPER_LOG="${SCRATCH}/scope-helper.log"

scope_helper_result() {  # path target argv...
  local path="$1" target_id="$2"
  shift 2
  (
    # shellcheck disable=SC2034
    DEPLOYMENT_SH_SKIP_MAIN=1
    # shellcheck disable=SC2034
    HOME="$SCOPE_HOME"
    # shellcheck disable=SC2034
    DEPLOYED_ARTIFACTS_LOG="$SCOPE_HELPER_LOG"
    # shellcheck source=/dev/null
    source "$DEPLOY_SCRIPT"
    local value rc
    value="$(logged_path_scope "$path" "$target_id")"
    rc=$?
    printf '%s\t%s' "$rc" "$value"
  )
}

scope_helper_assert() {  # label want path target argv...
  local label="$1" want="$2" path="$3" target_id="$4"
  shift 4
  local rc value
  IFS=$'\t' read -r rc value <<< "$(scope_helper_result "$path" "$target_id" "$@")" || true
  [[ "$rc" == "0" ]] || fail "logged_path_scope [$label] returned status $rc"
  [[ "$value" == "$want" ]] || fail "logged_path_scope [$label]: got '$value' want '$want'"
}

mkdir -p "$SCOPE_HOME/.claude" "$SCOPE_P1/.claude" "$SCOPE_P2/.claude"

SCOPE_VSCODE_PROMPTS="$SCOPE_HOME/Library/Application Support/Code/User/prompts"
case "$OSTYPE" in
  darwin*) ;;
  *) SCOPE_VSCODE_PROMPTS="$SCOPE_HOME/.config/Code/User/prompts" ;;
esac
SCOPE_VSCODE_SETTINGS_DIR="${SCOPE_VSCODE_PROMPTS%/*}"

# Project form: every project-relative suffix the # Target directories block
# appends for each target.
scope_helper_assert "claude project root" "$SCOPE_P1" "$SCOPE_P1/.claude/skills/$SCOPE_SKILL" claude --project-dir "$SCOPE_P1"
scope_helper_assert "claude second project" "$SCOPE_P2" "$SCOPE_P2/.claude/skills/$SCOPE_SKILL" claude --project-dir "$SCOPE_P1"
scope_helper_assert "cursor project" "$SCOPE_P1" "$SCOPE_P1/.cursor/rules/x" cursor --project-dir "$SCOPE_P1"
scope_helper_assert "codex project .codex" "$SCOPE_P1" "$SCOPE_P1/.codex/x" codex --project-dir "$SCOPE_P1"
scope_helper_assert "codex project agents skills" "$SCOPE_P1" "$SCOPE_P1/.agents/skills/x" codex --project-dir "$SCOPE_P1"
scope_helper_assert "antigravity project" "$SCOPE_P1" "$SCOPE_P1/.agents/skills/x" antigravity --project-dir "$SCOPE_P1"
scope_helper_assert "opencode project" "$SCOPE_P1" "$SCOPE_P1/.opencode/x" opencode --project-dir "$SCOPE_P1"
scope_helper_assert "vscode project github" "$SCOPE_P1" "$SCOPE_P1/.github/x" vscode --project-dir "$SCOPE_P1"
scope_helper_assert "vscode project prompts" "$SCOPE_P1" "$SCOPE_P1/.github/prompts/x" vscode --project-dir "$SCOPE_P1"

# Global form: every global-form root per target.
scope_helper_assert "claude global root" global "$SCOPE_HOME/.claude/skills/$SCOPE_SKILL" claude --project-dir "$SCOPE_P1"
scope_helper_assert "cursor global root" global "$SCOPE_HOME/.cursor/x" cursor --project-dir "$SCOPE_P1"
scope_helper_assert "codex global root" global "$SCOPE_HOME/.codex/x" codex --project-dir "$SCOPE_P1"
scope_helper_assert "antigravity global root" global "$SCOPE_HOME/.gemini/x" antigravity --project-dir "$SCOPE_P1"
scope_helper_assert "opencode global root" global "$SCOPE_HOME/.config/opencode/x" opencode --project-dir "$SCOPE_P1"
scope_helper_assert "vscode copilot root" global "$SCOPE_HOME/.copilot/x" vscode --project-dir "$SCOPE_P1"
scope_helper_assert "vscode prompts root" global "$SCOPE_VSCODE_PROMPTS/x" vscode --project-dir "$SCOPE_P1"
scope_helper_assert "vscode settings key" global "$SCOPE_VSCODE_SETTINGS_DIR/settings.json[outputStyle]" vscode --project-dir "$SCOPE_P1"

# Neither form, and an unknown target id, derive the empty string.
scope_helper_assert "claude neither form" "" "${SCRATCH}/scope-helper/elsewhere/$SCOPE_SKILL" claude --project-dir "$SCOPE_P1"
scope_helper_assert "unknown target" "" "$SCOPE_HOME/.claude/x" retiredtool --project-dir "$SCOPE_P1"

# The helper ignores the scope flags: --global argv derives the same scopes.
scope_helper_assert "global argv first project" "$SCOPE_P1" "$SCOPE_P1/.claude/skills/$SCOPE_SKILL" claude --global
scope_helper_assert "global argv global root" global "$SCOPE_HOME/.claude/skills/$SCOPE_SKILL" claude --global

# A path equal to a root, a suffixed path, the HOME-sibling beside a root, and
# --project-dir "$HOME" (which fits both forms, so the global test wins).
scope_helper_assert "claude root equal" global "$SCOPE_HOME/.claude" claude --project-dir "$SCOPE_P1"
scope_helper_assert "claude root key" global "$SCOPE_HOME/.claude/settings.json[outputStyle]" claude --project-dir "$SCOPE_P1"
scope_helper_assert "project root equal" "$SCOPE_P1" "$SCOPE_P1/.claude" claude --project-dir "$SCOPE_P1"
scope_helper_assert "project root key" "$SCOPE_P1" "$SCOPE_P1/.claude/settings.json[outputStyle]" claude --project-dir "$SCOPE_P1"
scope_helper_assert "home sibling beside root" "" "$SCOPE_HOME/.claudex/x" claude --project-dir "$SCOPE_P1"
scope_helper_assert "HOME as project dir" global "$SCOPE_HOME/.claude" claude --project-dir "$SCOPE_HOME"

# A project directory that itself ends in the suffix recovers at that
# directory, not one level above it.
scope_helper_assert "repeated suffix" "$SCOPE_P1/.claude" \
  "$SCOPE_P1/.claude/.claude/skills/$SCOPE_SKILL" claude --project-dir "$SCOPE_P1/.claude"

# ---------------------------------------------------------------------------
# Per-machine state lives in $HOME: the deploy log and the per-tool config.
#
# The scenarios below prove the default state paths, the template fallback a
# fresh checkout deploys from, the home config the script reads verbatim (the
# shape a one-time migration leaves behind), the warning an unusable config
# line draws, and that a pre-existing log entry stays uninstallable from the
# home manifest.
# ---------------------------------------------------------------------------
STATE_HOME="${SCRATCH}/state-home"
mkdir -p "$STATE_HOME"

# The banner names both state paths, and the absent home config falls back to
# the committed template.
state_banner="$(env -u DEPLOYED_ARTIFACTS_LOG HOME="$STATE_HOME" "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --dry-run)"
grep -Fq "Config:        ${STATE_HOME}/.ai_asset_deploy/config" <<< "$state_banner" ||
  fail "banner does not name the home config path"
grep -Fq "Deploy log:    ${STATE_HOME}/.ai_asset_deploy/deployed.log" <<< "$state_banner" ||
  fail "banner does not name the home deploy log path"
grep -Fq "Config source: ${REPO_ROOT}/deployment/ai_asset_deploy.conf.template" <<< "$state_banner" ||
  fail "banner does not report the bundled template as the config source"
grep -Fq 'config line above the first #tool section' <<< "$state_banner" &&
  fail "the bundled template's own header raised a config warning"

# A fresh checkout deploys the generic defaults: `*legacy*` is skipped for
# every target, and Claude carries no style rule of its own.
rm -rf "$DISALLOW_PLUGIN"
mkdir -p "$DISALLOW_PLUGIN/commands"
printf '%s\n' '# Legacy fixture command' > "$DISALLOW_PLUGIN/commands/legacy_fixture.md"
printf '%s\n' '# Plain fixture command' > "$DISALLOW_PLUGIN/commands/plain_fixture.md"
template_dry="$(HOME="$STATE_HOME" "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --dry-run)"
for legacy_target in vscode cursor claude codex antigravity opencode; do
  grep -Fq "excluded for ${legacy_target} (deploy config)" <<< "$template_dry" ||
    fail "template fallback did not skip *legacy* for $legacy_target"
done
grep -Fq 'would-copy' <<< "$template_dry" ||
  fail "template fallback deployed nothing for the non-legacy artefacts"
style_fallback="$(HOME="$STATE_HOME" "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --type style --target claude --dry-run)"
grep -Fq 'no style:<name> in the deploy config for claude' <<< "$style_fallback" ||
  fail "the template must carry no Claude-specific style rule"
if grep -Eq 'would-merge.*outputStyle' <<< "$style_fallback"; then
  fail "the template fallback merged outputStyle, so it carries a Claude rule"
fi

# A home config is read verbatim, byte for byte: the migration's copy is the
# config the script reads, and its extra per-tool rule and active style both
# take effect.
MIGRATED_HOME="${SCRATCH}/migrated-home"
MIGRATED_CONF="${SCRATCH}/migrated-live.conf"
mkdir -p "$MIGRATED_HOME/.ai_asset_deploy"
cp "$REPO_ROOT/deployment/ai_asset_deploy.conf.template" "$MIGRATED_CONF"
printf '\n#claude\nstyle:natural-language\n' >> "$MIGRATED_CONF"
printf '\n#codex\ndisallow:plugins/__disallow_deploy_test/commands/plain_fixture.md\n' >> "$MIGRATED_CONF"
cp "$MIGRATED_CONF" "$MIGRATED_HOME/.ai_asset_deploy/config"
cmp -s "$MIGRATED_CONF" "$MIGRATED_HOME/.ai_asset_deploy/config" ||
  fail "the migrated home config is not byte-identical to the live config it came from"
migrated_dry="$(HOME="$MIGRATED_HOME" "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --dry-run)"
grep -Fq "Config:        ${MIGRATED_HOME}/.ai_asset_deploy/config" <<< "$migrated_dry" ||
  fail "the migrated run did not read the home config"
grep -Fq '[plain_fixture] excluded for codex (deploy config)' <<< "$migrated_dry" ||
  fail "the home config's extra codex disallow rule did not take effect"
grep -Fq '[plain_fixture] excluded for claude (deploy config)' <<< "$migrated_dry" &&
  fail "the home config's codex-only rule reached claude"
HOME="$MIGRATED_HOME" "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --type style --target claude >/dev/null
jq -e '.outputStyle == "natural-language"' "$MIGRATED_HOME/.claude/settings.json" >/dev/null ||
  fail "the home config's active style did not reach the Claude deploy"

# An unusable config line draws a warning naming it, and the run continues.
# The file's own comment header raises nothing.
WARN_HOME="${SCRATCH}/warn-home"
mkdir -p "$WARN_HOME/.ai_asset_deploy"
{
  printf '%s\n' '# usage header, silent'
  printf '%s\n' '## double-hash comment, silent'
  printf '%s\n' 'style:orphan-style'
  printf '%s\n' '#claude'
  printf '%s\n' 'disalow:*legacy*'
  printf '%s\n' 'disallow:*legacy*'
} > "$WARN_HOME/.ai_asset_deploy/config"
warn_out="$(HOME="$WARN_HOME" "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target claude --type style --dry-run)"
grep -Fq 'no tool owns it: style:orphan-style' <<< "$warn_out" ||
  fail "a directive above the first #tool section drew no warning naming the line"
grep -Fq 'unrecognised config line: disalow:*legacy*' <<< "$warn_out" ||
  fail "a misspelled directive drew no warning naming the line"
[[ "$(printf '%s\n' "$warn_out" | grep -c 'skip.*usage header\|skip.*double-hash' || true)" == "0" ]] ||
  fail "the config's comment header raised a warning"
grep -Fq 'would-copy' <<< "$warn_out" ||
  fail "the run stopped instead of continuing past the unusable config lines"

# The home log is the uninstall manifest: a deploy writes it, a pre-existing
# entry in it stays uninstallable, and uninstall removes both.
RETENTION_HOME="${SCRATCH}/retention-home"
RETENTION_LOG="${RETENTION_HOME}/.ai_asset_deploy/deployed.log"
mkdir -p "$RETENTION_HOME"
env -u DEPLOYED_ARTIFACTS_LOG HOME="$RETENTION_HOME" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target claude --type skill --only language_humanizer >/dev/null
assert_file "$RETENTION_LOG"
grep -Fq "${RETENTION_HOME}/.claude/skills/language_humanizer"$'\t' "$RETENTION_LOG" ||
  fail "the default deploy log is not the home manifest"
PREEXISTING_DEST="${RETENTION_HOME}/.claude/skills/format_markdown"
mkdir -p "$PREEXISTING_DEST"
printf '%s\n' 'pre-existing copy' > "$PREEXISTING_DEST/SKILL.md"
printf '%s\t%s\t%s\t%s\n' "$PREEXISTING_DEST" claude skill \
  "${REPO_ROOT}/plugins/ai_dev/skills/format_markdown" >> "$RETENTION_LOG"
env -u DEPLOYED_ARTIFACTS_LOG HOME="$RETENTION_HOME" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --uninstall --target claude >/dev/null
[[ ! -e "$RETENTION_HOME/.claude/skills/language_humanizer" ]] ||
  fail "uninstall from the home manifest left the deployed skill"
[[ ! -e "$PREEXISTING_DEST" ]] ||
  fail "uninstall from the home manifest left a pre-existing logged artefact"
grep -Fq "$PREEXISTING_DEST" "$RETENTION_LOG" &&
  fail "uninstall left the pre-existing entry in the home manifest"

# ---------------------------------------------------------------------------
# Unmanaged files in managed agent directories are reported and left in place.
# ---------------------------------------------------------------------------
UNMANAGED_HOME="${SCRATCH}/unmanaged-home"
UNMANAGED_LOG="${SCRATCH}/unmanaged-deployed.log"
mkdir -p "$UNMANAGED_HOME"

# A clean deploy reports no unmanaged-file warning.
clean_out="$(HOME="$UNMANAGED_HOME" DEPLOYED_ARTIFACTS_LOG="$UNMANAGED_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target opencode --type agent --only auto_drift_task)"
if grep -Fq 'left untouched' <<< "$clean_out"; then
  fail "clean deploy printed an unmanaged-file warning"
fi

UNMANAGED_AGENT="${UNMANAGED_HOME}/.config/opencode/agents/auto_drift_task.md"
UNMANAGED_STRAY="${UNMANAGED_HOME}/.config/opencode/agents/stray_agent.md"
assert_file "$UNMANAGED_AGENT"
printf '%s\n' 'stray agent content' > "$UNMANAGED_STRAY"
stray_hash="$(sha256_of "$UNMANAGED_STRAY")"

# Dry-run reports the unlogged path and changes neither the home nor the log.
unmanaged_home_before="$(snapshot_tree "$UNMANAGED_HOME")"
unmanaged_log_before="$(sha256_of "$UNMANAGED_LOG")"
unmanaged_dry_out="$(HOME="$UNMANAGED_HOME" DEPLOYED_ARTIFACTS_LOG="$UNMANAGED_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target opencode --type agent --only auto_drift_task --dry-run)"
grep -Fq "$UNMANAGED_STRAY" <<< "$unmanaged_dry_out" ||
  fail "dry-run did not report the unlogged OpenCode agent path"
grep -Fq 'left untouched' <<< "$unmanaged_dry_out" ||
  fail "dry-run unlogged warning did not say the file was left untouched"
[[ "$(snapshot_tree "$UNMANAGED_HOME")" == "$unmanaged_home_before" ]] ||
  fail "dry-run changed the scratch home"
[[ "$(sha256_of "$UNMANAGED_LOG")" == "$unmanaged_log_before" ]] ||
  fail "dry-run changed the deploy log"

# Deploy reports the unlogged path and leaves it byte-for-byte in place.
unmanaged_deploy_out="$(HOME="$UNMANAGED_HOME" DEPLOYED_ARTIFACTS_LOG="$UNMANAGED_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target opencode --type agent --only auto_drift_task)"
grep -Fq "$UNMANAGED_STRAY" <<< "$unmanaged_deploy_out" ||
  fail "deploy did not report the unlogged OpenCode agent path"
grep -Fq 'left untouched' <<< "$unmanaged_deploy_out" ||
  fail "deploy unlogged warning did not say the file was left untouched"
[[ "$(sha256_of "$UNMANAGED_STRAY")" == "$stray_hash" ]] ||
  fail "deploy modified the unlogged OpenCode agent file"
assert_file "$UNMANAGED_AGENT"

# A deploy run that discovers no matching artifact still reports the unlogged
# file in the selected target's agent directory.
unmanaged_empty_out="$(HOME="$UNMANAGED_HOME" DEPLOYED_ARTIFACTS_LOG="$UNMANAGED_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target opencode --type skill --only auto_drift_task --dry-run)"
grep -Fq "$UNMANAGED_STRAY" <<< "$unmanaged_empty_out" ||
  fail "deploy run with no discovered artifacts did not report the unlogged OpenCode agent path"
[[ "$(sha256_of "$UNMANAGED_STRAY")" == "$stray_hash" ]] ||
  fail "deploy run with no discovered artifacts modified the unlogged OpenCode agent file"

# A run filtered to another target does not report the OpenCode directory.
unmanaged_other_target_out="$(HOME="$UNMANAGED_HOME" DEPLOYED_ARTIFACTS_LOG="$UNMANAGED_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target claude --type agent --only auto_drift_task)"
if grep -Fq "$UNMANAGED_STRAY" <<< "$unmanaged_other_target_out"; then
  fail "a deploy filtered to claude reported the OpenCode agent directory"
fi

# A file logged for another target is not reported as unlogged.
UNMANAGED_LOGGED_ELSEWHERE="${UNMANAGED_HOME}/.config/opencode/agents/logged_elsewhere.md"
printf '%s\n' 'logged for another target' > "$UNMANAGED_LOGGED_ELSEWHERE"
printf '%s\t%s\t%s\t%s\n' "$UNMANAGED_LOGGED_ELSEWHERE" claude agent \
  "${REPO_ROOT}/plugins/ai_dev/agents/auto_drift_task.md" >> "$UNMANAGED_LOG"
unmanaged_logged_out="$(HOME="$UNMANAGED_HOME" DEPLOYED_ARTIFACTS_LOG="$UNMANAGED_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target opencode --type agent --only auto_drift_task)"
if grep -Fq "$UNMANAGED_LOGGED_ELSEWHERE" <<< "$unmanaged_logged_out"; then
  fail "a file logged for another target was reported as unlogged"
fi
grep -Fq "$UNMANAGED_STRAY" <<< "$unmanaged_logged_out" ||
  fail "the truly unlogged file stopped being reported beside a logged one"

# --uninstall --global reports the unlogged file, keeps it, and removes the
# logged agent.
UNINSTALL_HOME="${SCRATCH}/unmanaged-uninstall-home"
UNINSTALL_LOG="${SCRATCH}/unmanaged-uninstall.log"
mkdir -p "$UNINSTALL_HOME"
HOME="$UNINSTALL_HOME" DEPLOYED_ARTIFACTS_LOG="$UNINSTALL_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target opencode --type agent --only auto_drift_task >/dev/null
UNINSTALL_AGENT="${UNINSTALL_HOME}/.config/opencode/agents/auto_drift_task.md"
UNINSTALL_STRAY="${UNINSTALL_HOME}/.config/opencode/agents/stray_uninstall.md"
assert_file "$UNINSTALL_AGENT"
printf '%s\n' 'stray uninstall content' > "$UNINSTALL_STRAY"
uninstall_stray_hash="$(sha256_of "$UNINSTALL_STRAY")"
uninstall_out="$(HOME="$UNINSTALL_HOME" DEPLOYED_ARTIFACTS_LOG="$UNINSTALL_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --uninstall --global --target opencode)"
grep -Fq "$UNINSTALL_STRAY" <<< "$uninstall_out" ||
  fail "--uninstall --global did not report the unlogged OpenCode agent path"
[[ "$(sha256_of "$UNINSTALL_STRAY")" == "$uninstall_stray_hash" ]] ||
  fail "--uninstall --global modified the unlogged file"
[[ ! -e "$UNINSTALL_AGENT" ]] ||
  fail "--uninstall --global left the logged agent in place"

# A global Claude deploy reports an unlogged file beside a logged Claude agent.
CLAUDE_UNMANAGED_HOME="${SCRATCH}/unmanaged-claude-home"
CLAUDE_UNMANAGED_LOG="${SCRATCH}/unmanaged-claude.log"
mkdir -p "$CLAUDE_UNMANAGED_HOME"
HOME="$CLAUDE_UNMANAGED_HOME" DEPLOYED_ARTIFACTS_LOG="$CLAUDE_UNMANAGED_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target claude --type agent --only auto_drift_task >/dev/null
CLAUDE_UNMANAGED_AGENT="${CLAUDE_UNMANAGED_HOME}/.claude/agents/auto_drift_task.md"
CLAUDE_UNMANAGED_STRAY="${CLAUDE_UNMANAGED_HOME}/.claude/agents/stray_claude.md"
assert_file "$CLAUDE_UNMANAGED_AGENT"
printf '%s\n' 'stray claude content' > "$CLAUDE_UNMANAGED_STRAY"
claude_stray_hash="$(sha256_of "$CLAUDE_UNMANAGED_STRAY")"
claude_unmanaged_out="$(HOME="$CLAUDE_UNMANAGED_HOME" DEPLOYED_ARTIFACTS_LOG="$CLAUDE_UNMANAGED_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --global --target claude --type agent --only auto_drift_task)"
grep -Fq "$CLAUDE_UNMANAGED_STRAY" <<< "$claude_unmanaged_out" ||
  fail "global Claude deploy did not report the unlogged agent path"
[[ "$(sha256_of "$CLAUDE_UNMANAGED_STRAY")" == "$claude_stray_hash" ]] ||
  fail "global Claude deploy modified the unlogged agent file"
assert_file "$CLAUDE_UNMANAGED_AGENT"

# A project-dir Claude deploy reports an unlogged file beside a logged agent.
CLAUDE_UNMANAGED_PROJECT="${SCRATCH}/unmanaged-claude-project"
CLAUDE_PROJECT_LOG="${SCRATCH}/unmanaged-claude-project.log"
mkdir -p "$CLAUDE_UNMANAGED_PROJECT"
HOME="$HOME_DIR" DEPLOYED_ARTIFACTS_LOG="$CLAUDE_PROJECT_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$CLAUDE_UNMANAGED_PROJECT" \
  --target claude --type agent --only auto_drift_task >/dev/null
CLAUDE_PROJECT_AGENT="${CLAUDE_UNMANAGED_PROJECT}/.claude/agents/auto_drift_task.md"
CLAUDE_PROJECT_STRAY="${CLAUDE_UNMANAGED_PROJECT}/.claude/agents/stray_project.md"
assert_file "$CLAUDE_PROJECT_AGENT"
printf '%s\n' 'stray project claude content' > "$CLAUDE_PROJECT_STRAY"
project_stray_hash="$(sha256_of "$CLAUDE_PROJECT_STRAY")"
project_unmanaged_out="$(HOME="$HOME_DIR" DEPLOYED_ARTIFACTS_LOG="$CLAUDE_PROJECT_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$CLAUDE_UNMANAGED_PROJECT" \
  --target claude --type agent --only auto_drift_task)"
grep -Fq "$CLAUDE_PROJECT_STRAY" <<< "$project_unmanaged_out" ||
  fail "project-dir Claude deploy did not report the unlogged agent path"
[[ "$(sha256_of "$CLAUDE_PROJECT_STRAY")" == "$project_stray_hash" ]] ||
  fail "project-dir Claude deploy modified the unlogged agent file"
assert_file "$CLAUDE_PROJECT_AGENT"

# A scopeless --uninstall reaches a project scope named by the log, reports an
# unlogged file in its agent directory, and removes the logged project agent.
SCOPE_UNMANAGED_HOME="${SCRATCH}/unmanaged-scope-home"
SCOPE_UNMANAGED_PROJECT="${SCRATCH}/unmanaged-scope-project"
SCOPE_UNMANAGED_LOG="${SCRATCH}/unmanaged-scope.log"
mkdir -p "$SCOPE_UNMANAGED_HOME" "$SCOPE_UNMANAGED_PROJECT"
HOME="$SCOPE_UNMANAGED_HOME" DEPLOYED_ARTIFACTS_LOG="$SCOPE_UNMANAGED_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --project-dir "$SCOPE_UNMANAGED_PROJECT" \
  --target opencode --type agent --only auto_drift_task >/dev/null
SCOPE_UNMANAGED_AGENT="${SCOPE_UNMANAGED_PROJECT}/.opencode/agents/auto_drift_task.md"
SCOPE_UNMANAGED_STRAY="${SCOPE_UNMANAGED_PROJECT}/.opencode/agents/stray_scope.md"
assert_file "$SCOPE_UNMANAGED_AGENT"
printf '%s\n' 'stray scopeless content' > "$SCOPE_UNMANAGED_STRAY"
scope_stray_hash="$(sha256_of "$SCOPE_UNMANAGED_STRAY")"
scope_uninstall_out="$(HOME="$SCOPE_UNMANAGED_HOME" DEPLOYED_ARTIFACTS_LOG="$SCOPE_UNMANAGED_LOG" \
  "$DEPLOY_BASH" "$DEPLOY_SCRIPT" --uninstall)"
grep -Fq "$SCOPE_UNMANAGED_STRAY" <<< "$scope_uninstall_out" ||
  fail "scopeless --uninstall did not report the project unlogged agent path"
[[ "$(sha256_of "$SCOPE_UNMANAGED_STRAY")" == "$scope_stray_hash" ]] ||
  fail "scopeless --uninstall modified the unlogged project file"
[[ ! -e "$SCOPE_UNMANAGED_AGENT" ]] ||
  fail "scopeless --uninstall left the logged project agent in place"

rm -rf "$DISALLOW_PLUGIN"

printf 'OpenCode deployment regression passed\n'
printf 'Antigravity deployment regression passed\n'
printf 'Python bytecode exclusion regression passed\n'
printf 'Harness plugin directory deploy regression passed\n'
printf 'Backup skip of sockets and FIFOs regression passed\n'
printf 'Backup vanished-file rsync exit handling regression passed\n'
printf 'Startup gate for jq, perl, and rsync regression passed\n'
printf 'Cleanup-only --clear-backups skips the jq, perl, and rsync startup gate\n'
printf 'DEPLOYED_ARTIFACTS_LOG override and --only regression passed\n'
printf 'Unknown --only name and --only with --uninstall abort regression passed\n'
printf 'Empty --only value abort regression passed\n'
printf 'Cleanup-only --clear-backups with --only stops for a missing scope regression passed\n'
printf 'Scoped --uninstall limits removal to the scope it names regression passed\n'
printf 'logged_path_scope derives a logged entry scope regression passed\n'
printf 'Home state paths, template fallback, and home config regression passed\n'
printf 'Unusable config line warning and home log uninstall regression passed\n'
printf 'Unmanaged agent file report regression passed\n'
