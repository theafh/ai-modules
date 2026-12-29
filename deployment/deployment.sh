#!/usr/bin/env bash
set -euo pipefail

# ---------------------------------------------------------------------------
# deployment.sh — deploy repo artifacts into global config dirs
#                 for VS Code GitHub Copilot, Cursor, Claude Code,
#                 OpenAI Codex, Google Antigravity, and OpenCode
#
# Discovery uses these roots: plugins/<plugin>/<asset-folder>/ where the
# asset-folder name determines the artifact type (agents/, commands/,
# skills/, hooks/), harness-plugins/<harness>/ for whole plugin packages,
# and repo-root styles/ for the style type (each
# top-level *.md file). Hidden files and README files are always
# excluded from discovery.
#
# Per-tool deployment configuration is loaded from ~/.ai_asset_deploy/config,
# falling back to the bundled deployment/ai_asset_deploy.conf.template when the
# home file is absent (robots.txt-style). Current directives:
#   #tool                     Section heading
#   disallow:path             Relative path to exclude for that tool
#   replace:path VAR=value    Replace $VAR$ in matching deployed copies
#   style:<name>              Active output-style name for that tool (read by the Claude and Codex arms, and the OpenCode arm:
#                             Claude merges settings outputStyle, Codex derives the instructions file
#                             and sets model_instructions_file, and OpenCode rebuilds the instructions
#                             array in opencode.json to list its generated style file)
#
# Features:
#   --global         Deploy into global config dirs (explicit mode)
#   --type TYPES     Filter by artifact type (command,skill,agent,hook,style,plugin)
#   --target TARGETS Filter by deploy target (vscode,claude,cursor,codex,antigravity,opencode)
#   --only NAMES     Deploy exactly the named artefacts (comma-separated name
#                    fields from discover_artifacts: skill directory basename,
#                    or agent/style basename without extension). An unknown
#                    name, or a value that names none, aborts the run. Needs
#                    --global or --project-dir, and --uninstall or --update
#                    rejects the flag.
#   --project-dir D  Deploy into a project directory instead of global config dirs
#   --dry-run        Preview changes without applying them
#   --uninstall      Remove previously deployed artifacts from the deploy log
#                    (~/.ai_asset_deploy/deployed.log).
#                    A scope flag limits removal to that scope; without one it covers every scope.
#   --update         Redeploy every scope the deploy log records, from this
#                    checkout, limited to each scope's recorded targets, types, and
#                    artefacts. A scope flag narrows it to that scope; --target and
#                    --type narrow the replay. --dry-run previews the whole replay.
#   --clear-backups  Remove old selected backups before creating new ones
#   Logs deployed artifacts to ~/.ai_asset_deploy/deployed.log with
#   target/source metadata. Override the log path with DEPLOYED_ARTIFACTS_LOG
#   so a test deployment can write its own scratch log and leave the
#   machine-wide log untouched.
#   Backs up only activated targets (disabled in project-dir mode).
#   Hook configuration merges entry by entry into each harness's shared hook
#   file, so an entry ai-modules owns is added, updated at the position it
#   holds, or removed while every foreign entry stays where it was. The deploy
#   log records the owned set as an @entries: manifest, and uninstall removes
#   exactly those entries. Scalar settings keys keep merge_json_key's whole-key
#   write and its recorded prior, while a settings-map key such as VS Code's
#   chat.instructionsFilesLocations merges entry by entry and keeps the map's
#   whole prior value for uninstall. Such a settings file may carry comments or
#   trailing commas, so a map merge normalizes that syntax and skips a file it
#   still cannot parse rather than aborting the run.
#   Backups land in $HOME as <name>_<timestamp>, where <name> defaults to
#   basename(target_dir). The caller can override <name> when the basename
#   isn't tool-distinctive — e.g. VS Code's user-prompts dir on macOS and
#   OpenCode's ~/.config/opencode config dir both have generic basenames.
#   jq, perl, and rsync are required at startup for deploy and uninstall: the
#   script aborts with a named-binary message when any one is missing from
#   PATH. Cleanup-only --clear-backups skips that gate, because it copies
#   nothing and calls none of those binaries.
#
# Usage:
#   ./deployment.sh                              # show usage and examples
#   ./deployment.sh --global                     # autodiscover all in global config dirs
#   ./deployment.sh --global --clear-backups     # drop old backups, then create fresh ones
#   ./deployment.sh --uninstall                  # uninstall logged artifacts only
#   ./deployment.sh --update                     # redeploy every logged scope
#   ./deployment.sh --update --dry-run           # preview the logged-scope replay
#   ./deployment.sh --clear-backups --target cursor,claude
#                                                 # clear managed backups only
#   ./deployment.sh --global --type skill,command
#                                                 # deploy only skills+commands globally
#   ./deployment.sh --global --target vscode,claude
#                                                 # deploy only to vscode+claude globally
#   ./deployment.sh --project-dir /path/to/repo  # deploy into a single project
#   ./deployment.sh --global --dry-run           # preview global deployment
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# Defaults
# ---------------------------------------------------------------------------
DRY_RUN=false
UNINSTALL=false
UPDATE=false
CLEAR_BACKUPS=false
GLOBAL_MODE=false
BACKUP_CLEANUP_ONLY=false
NO_SCOPE_UNINSTALL=false
TYPE_FILTER=""
TARGET_FILTER=""
ONLY_FILTER=""
PROJECT_DIR=""
ORIGINAL_ARGC=$#

print_usage() {
  cat <<'USAGE'
Usage: deployment.sh [OPTIONS]

Run with no arguments to see this help. To deploy to global config directories,
pass --global explicitly.

Options:
  --global          Deploy into global config dirs. This is the previous default
                    behavior of running the script with no arguments.
  --type TYPES      Comma-separated artifact types to deploy: command,skill,agent,hook,style,plugin.
                    Requires --global or --project-dir unless used with --uninstall
                    or --update.
  --target TARGETS  Comma-separated deploy targets: vscode,claude,cursor,codex,antigravity,opencode
  --only NAMES      Comma-separated artefact names to deploy. Each NAME matches the
                    name field of a name|type|rel_path line discover_artifacts emits
                    (skill directory basename, or agent/style basename without extension).
                    An unknown name, or a value that names none, aborts the run.
                    Requires --global or --project-dir; not valid with --uninstall
                    or --update.
  --project-dir DIR Deploy into a project directory instead of global config dirs.
                    Backups are disabled in this mode.
  --uninstall       Uninstall mode; remove matching logged deployed artifacts after backup.
                    A scope flag limits removal to that scope: --global removes only
                    entries deployed into the global scope and --project-dir DIR only
                    entries deployed into that project; a scopeless run covers every
                    scope. Can run without --global or --project-dir.
  --update          Update mode; redeploy every scope the deploy log records from this
                    checkout, limited to the targets, types, and artefacts each scope's
                    entries name. A scope flag narrows the replay to that scope, and
                    --target and --type narrow it further. Drops entries for a project
                    directory that no longer exists, skips groups deployed from another
                    checkout, and reports orphaned entries without removing them.
                    Can run without --global or --project-dir.
  --clear-backups   Remove old backups for selected targets before creating new backups.
                    Without --global or --project-dir, clears backups and exits.
  --dry-run         Preview changes without applying them
  -h, --help        Show this help message

Environment:
  DEPLOYED_ARTIFACTS_LOG  Override the deployed-artefacts log path. When unset,
                          the script writes ~/.ai_asset_deploy/deployed.log.

Configuration:
  Per-tool rules are read from ~/.ai_asset_deploy/config. When that file is
  absent the script reads the bundled ai_asset_deploy.conf.template from this
  checkout, so a fresh checkout deploys the shared defaults.

Examples:
  ./deployment/deployment.sh
  ./deployment/deployment.sh --global
  ./deployment/deployment.sh --global --dry-run
  ./deployment/deployment.sh --global --target codex
  ./deployment/deployment.sh --global --only task,task_create --target claude
  ./deployment/deployment.sh --project-dir /path/to/repo --target claude
  ./deployment/deployment.sh --uninstall
  ./deployment/deployment.sh --update
  ./deployment/deployment.sh --update --dry-run
  ./deployment/deployment.sh --clear-backups --target cursor,claude
USAGE
}

# ---------------------------------------------------------------------------
# Argument parsing
# ---------------------------------------------------------------------------
while [[ $# -gt 0 ]]; do
  case "$1" in
    --global)
      GLOBAL_MODE=true
      shift
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --uninstall)
      UNINSTALL=true
      shift
      ;;
    --update)
      UPDATE=true
      shift
      ;;
    --clear-backups)
      CLEAR_BACKUPS=true
      shift
      ;;
    --type)
      TYPE_FILTER="$2"
      shift 2
      ;;
    --target)
      TARGET_FILTER="$2"
      shift 2
      ;;
    --only)
      ONLY_FILTER="${2-}"
      # An empty filter means "no filter" everywhere below, so a value that
      # names nothing would deploy every artefact instead of none.
      if [[ -z "${ONLY_FILTER//[[:space:],]/}" ]]; then
        echo "Error: --only needs at least one artefact name." >&2
        exit 1
      fi
      shift 2
      ;;
    --project-dir)
      PROJECT_DIR="$2"
      shift 2
      ;;
    -h|--help)
      print_usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ "$ORIGINAL_ARGC" -eq 0 ]]; then
  print_usage
  exit 0
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOME_DIR="${HOME}"

if [[ "$GLOBAL_MODE" == true && -n "$PROJECT_DIR" ]]; then
  echo "Error: --global and --project-dir cannot be used together." >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Asset folders — folder name determines artifact type.
# Declared here (before REPO_ROOT discovery) so root auto-discovery can use
# the same folder list as artifact discovery below.
# ---------------------------------------------------------------------------
# Indexed folder|type table. Bash 3.2 has no associative arrays.
declare -a ASSET_FOLDERS=(
  "agents|agent"
  "commands|command"
  "skills|skill"
  "hooks|hook"
)

# ---------------------------------------------------------------------------
# Discover REPO_ROOT by walking up from SCRIPT_DIR until we find a directory
# that contains a plugins/ folder. Artifacts live under
# plugins/<plugin>/<asset-folder>/. Keeps the script location-independent.
# ---------------------------------------------------------------------------
REPO_ROOT="$SCRIPT_DIR"
while [[ "$REPO_ROOT" != "/" ]]; do
  if [[ -d "$REPO_ROOT/plugins" ]]; then
    break
  fi
  REPO_ROOT="$(dirname "$REPO_ROOT")"
done

if [[ "$REPO_ROOT" == "/" ]]; then
  echo "Error: could not locate repo root from $SCRIPT_DIR — no plugins/ folder found in any ancestor." >&2
  exit 1
fi

PLUGINS_ROOT="${REPO_ROOT}/plugins"
HARNESS_PLUGINS_ROOT="${REPO_ROOT}/harness-plugins"
STYLES_ROOT="${REPO_ROOT}/styles"

# ---------------------------------------------------------------------------
# Project-dir mode — validate and resolve
# ---------------------------------------------------------------------------
if [[ -n "$PROJECT_DIR" ]]; then
  PROJECT_DIR="$(cd "$PROJECT_DIR" 2>/dev/null && pwd)" || {
    echo "Error: --project-dir path does not exist: $PROJECT_DIR" >&2
    exit 1
  }
  if [[ "$CLEAR_BACKUPS" == true ]]; then
    echo "  Note: --clear-backups has no effect in project-dir mode (backups are disabled)" >&2
    CLEAR_BACKUPS=false
  fi
fi

# ---------------------------------------------------------------------------
# Target directories
# When --project-dir is set, targets point inside the project directory
# using each IDE's native project-level config path convention.
# ---------------------------------------------------------------------------
if [[ -n "$PROJECT_DIR" ]]; then
  CLAUDE_DIR="${PROJECT_DIR}/.claude"
  CURSOR_DIR="${PROJECT_DIR}/.cursor"
  CODEX_DIR="${PROJECT_DIR}/.codex"
  CODEX_SKILLS_DIR="${PROJECT_DIR}/.agents/skills"
  VSCODE_COPILOT_DIR="${PROJECT_DIR}/.github"
  VSCODE_PROMPTS_DIR="${PROJECT_DIR}/.github/prompts"
  OPENCODE_DIR="${PROJECT_DIR}/.opencode"
  # Antigravity's native project-level convention is the workspace .agents/ tree.
  ANTIGRAVITY_TREE_DIR="${PROJECT_DIR}/.agents"
  ANTIGRAVITY_DIR="${PROJECT_DIR}/.agents"
else
  CLAUDE_DIR="${HOME_DIR}/.claude"
  CURSOR_DIR="${HOME_DIR}/.cursor"
  # CODEX_HOME relocates the whole Codex configuration tree, so every artefact
  # this run deploys to Codex lands there and the default stays ~/.codex.
  CODEX_DIR="${CODEX_HOME:-${HOME_DIR}/.codex}"
  CODEX_SKILLS_DIR=""
  VSCODE_COPILOT_DIR="${HOME_DIR}/.copilot"
  OPENCODE_DIR="${HOME_DIR}/.config/opencode"
  ANTIGRAVITY_TREE_DIR="${HOME_DIR}/.gemini"
  ANTIGRAVITY_DIR="${ANTIGRAVITY_TREE_DIR}/config"
  if [[ "$OSTYPE" == darwin* ]]; then
    VSCODE_PROMPTS_DIR="${HOME_DIR}/Library/Application Support/Code/User/prompts"
  elif [[ "$OSTYPE" == linux* ]]; then
    VSCODE_PROMPTS_DIR="${HOME_DIR}/.config/Code/User/prompts"
  else
    VSCODE_PROMPTS_DIR="${HOME_DIR}/.config/Code/User/prompts"
  fi
fi

# Codex ships inside the ChatGPT application bundle rather than on PATH. The
# home-directory bundle is probed ahead of the system one so a scratch HOME
# stays isolated from a machine-wide install, and CODEX_SYSTEM_BUNDLE_ROOT lets
# a staged test or a non-standard install point the system probe elsewhere.
CODEX_BUNDLE_BIN_REL="Contents/Resources/codex-cli/bin/codex"
CODEX_SYSTEM_BUNDLE_ROOT="${CODEX_SYSTEM_BUNDLE_ROOT:-/Applications}"

# Dormant managed-global-rules feature, parked to keep its exact strings and
# intent on record: these five inputs once fed a routine that wrote a
# <!-- BEGIN/END GLOBAL RULES --> block into each tool's instruction file.
# To revive, re-enable these declarations and restore the routine that writes
# the marker-delimited block into each instruction file.
# CLAUDE_MD="${CLAUDE_DIR}/CLAUDE.md"
# AGENTS_MD="${CODEX_DIR}/AGENTS.md"
# ANTIGRAVITY_RULES_MD="${ANTIGRAVITY_TREE_DIR}/GEMINI.md"
# MARKER_BEGIN="<!-- BEGIN GLOBAL RULES -->"
# MARKER_END="<!-- END GLOBAL RULES -->"
# Per-machine state lives in $HOME, so every bundled copy of this script reads
# one config and writes one uninstall manifest. A checkout carries only the
# committed template of the shared defaults.
AI_ASSET_DEPLOY_STATE_DIR="${HOME_DIR}/.ai_asset_deploy"
DEPLOYED_ARTIFACTS_LOG="${DEPLOYED_ARTIFACTS_LOG:-${AI_ASSET_DEPLOY_STATE_DIR}/deployed.log}"
DEPLOYMENT_CONF="${AI_ASSET_DEPLOY_STATE_DIR}/config"
DEPLOYMENT_CONF_TEMPLATE="${SCRIPT_DIR}/ai_asset_deploy.conf.template"

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
info()  { printf "  \033[34m%-10s\033[0m %s\n" "$1" "$2"; }
ok()    { printf "  \033[32m%-10s\033[0m %s\n" "$1" "$2"; }
warn()  { printf "  \033[33m%-10s\033[0m %s\n" "$1" "$2"; }
err()   { printf "  \033[31m%-10s\033[0m %s\n" "$1" "$2"; }

SUMMARY_BACKUPS=0
SUMMARY_CLEARED_BACKUPS=0
SUMMARY_DEPLOY_ACTIONS=0
SUMMARY_UNINSTALL_ACTIONS=0
SUMMARY_RULE_UPDATES=0

# Project scopes named by the deploy log entries a scopeless --uninstall
# selects. Captured before uninstall rewrites the log, so the unmanaged-file
# report still scans those scopes after their logged entries are removed.
UNINSTALL_TOUCHED_PROJECT_SCOPES=()
UPDATE_TOUCHED_PROJECT_SCOPES=()
REPORT_LOGGED_PATHS=()
REPORT_SCANNED_DIRS=()

print_summary() {
  local summary_parts=()
  summary_parts+=("${SUMMARY_BACKUPS} backup(s)")
  summary_parts+=("${SUMMARY_CLEARED_BACKUPS} old backup(s) removed")
  summary_parts+=("${SUMMARY_DEPLOY_ACTIONS} deploy action(s)")
  summary_parts+=("${SUMMARY_UNINSTALL_ACTIONS} uninstall action(s)")
  summary_parts+=("${SUMMARY_RULE_UPDATES} instruction update(s)")

  local summary_text
  summary_text="$(printf '%s, ' "${summary_parts[@]}")"
  summary_text="${summary_text%, }"

  if $DRY_RUN; then
    info "summary" "DRY RUN simulated: ${summary_text}"
  else
    ok "summary" "Performed: ${summary_text}"
  fi
}

ensure_dir() {
  local dir="$1"
  if [[ ! -d "$dir" ]]; then
    if $DRY_RUN; then
      info "would-mk" "$dir"
    else
      mkdir -p "$dir"
      ok "created" "$dir"
    fi
  fi
}

append_deployed_artifact_log() {
  local deployed_path="${1:-}"
  local target_id="${2:-}"
  local artifact_type="${3:-}"
  local source_path="${4:-}"
  local prior_value="${5:-}"
  $DRY_RUN && return 0
  [[ -n "$deployed_path" && -n "$target_id" && -n "$artifact_type" && -n "$source_path" ]] || return 0
  # The state directory is created on the first write, so a fresh machine and
  # an explicit DEPLOYED_ARTIFACTS_LOG path both work without a seeding step.
  local log_dir
  log_dir="$(dirname "$DEPLOYED_ARTIFACTS_LOG")"
  [[ -d "$log_dir" ]] || mkdir -p "$log_dir"
  if [[ -n "$prior_value" ]]; then
    printf '%s\t%s\t%s\t%s\t%s\n' "$deployed_path" "$target_id" "$artifact_type" "$source_path" "$prior_value" >> "$DEPLOYED_ARTIFACTS_LOG"
  else
    printf '%s\t%s\t%s\t%s\n' "$deployed_path" "$target_id" "$artifact_type" "$source_path" >> "$DEPLOYED_ARTIFACTS_LOG"
  fi
}

# Look up a previously recorded prior for a path[key] log destination.
# Prints the prior (compact JSON or @absent) and returns 0 when found.
lookup_logged_prior() {
  local log_path="$1"
  [[ -f "$DEPLOYED_ARTIFACTS_LOG" ]] || return 1

  local logged_path="" logged_target_id="" logged_type="" logged_source="" logged_prior=""
  while IFS=$'\t' read -r logged_path logged_target_id logged_type logged_source logged_prior || [[ -n "$logged_path" ]]; do
    [[ -n "$logged_path" ]] || continue
    if [[ "$logged_path" == "$log_path" && -n "$logged_prior" ]]; then
      printf '%s' "$logged_prior"
      return 0
    fi
  done < "$DEPLOYED_ARTIFACTS_LOG"
  return 1
}

dedupe_deployed_artifact_log() {
  $DRY_RUN && return 0
  [[ -f "$DEPLOYED_ARTIFACTS_LOG" ]] || return 0

  local tmp
  tmp="$(mktemp)"
  sort -u "$DEPLOYED_ARTIFACTS_LOG" > "$tmp"
  mv "$tmp" "$DEPLOYED_ARTIFACTS_LOG"
}

trap dedupe_deployed_artifact_log EXIT

path_exists() {
  local path="$1"

  # Handle path[key] notation — check the JSON file exists and contains the key
  if [[ "$path" =~ ^(.+)\[([a-zA-Z_][a-zA-Z0-9_.]*)\]$ ]]; then
    local json_file="${BASH_REMATCH[1]}"
    local json_key="${BASH_REMATCH[2]}"
    # A .toml destination reads through the TOML parser: a JSON probe would
    # report every TOML key absent and skip its uninstall.
    if [[ "$json_file" == *.toml ]]; then
      [[ "$(toml_get_key "$json_file" "$json_key" 2>/dev/null)" != "@absent" ]]
      return $?
    fi
    [[ -f "$json_file" ]] && jq -e --arg k "$json_key" 'has($k)' "$json_file" &>/dev/null
    return $?
  fi

  [[ -e "$path" || -L "$path" ]]
}

# ---------------------------------------------------------------------------
# Filter helpers
# ---------------------------------------------------------------------------

# Check if a value is in a comma-separated filter string.
# Returns 0 (true) when the filter is empty (accept all) or the value matches.
matches_filter() {
  local value="$1"
  local filter="$2"

  [[ -z "$filter" ]] && return 0

  local IFS=','
  for item in $filter; do
    item="${item// /}"
    [[ "$item" == "$value" ]] && return 0
  done
  return 1
}

# ---------------------------------------------------------------------------
# Per-tool deploy config parser
#
# Parses per-tool deployment configuration and populates:
#   DISALLOW_MAP entries are "tool|pattern" (indexed set)
#   REPLACE_RULES entries are "tool<TAB>pattern<TAB>var<TAB>value"
#   STYLE_MAP entries are "tool|name" (indexed key|value table)
# ---------------------------------------------------------------------------
declare -a DISALLOW_MAP=()
declare -a STYLE_MAP=()
declare -a REPLACE_RULES=()

path_matches_pattern() {
  local rel_path="$1"
  local pattern="$2"

  [[ "$rel_path" == "$pattern" ]] && return 0

  # Treat a trailing slash as a subtree match so rules like agents/ apply to
  # every asset under that directory.
  if [[ "$pattern" == */ && "$rel_path" == "$pattern"* ]]; then
    return 0
  fi

  # shellcheck disable=SC2254
  case "$rel_path" in
    $pattern) return 0 ;;
  esac

  return 1
}

parse_deployment_conf() {
  # Read the home config, or the bundled template when the machine has none.
  local conf_file="$DEPLOYMENT_CONF"
  if [[ ! -f "$conf_file" ]]; then
    conf_file="$DEPLOYMENT_CONF_TEMPLATE"
  fi
  [[ -f "$conf_file" ]] || return 0

  local current_tool=""
  while IFS= read -r line || [[ -n "$line" ]]; do
    # Strip leading/trailing whitespace
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"

    [[ -z "$line" ]] && continue

    # Section heading: #tool
    if [[ "$line" =~ ^#([a-zA-Z_][a-zA-Z0-9_-]*)$ ]]; then
      current_tool="${BASH_REMATCH[1]}"
      continue
    fi

    # Every other comment line is documentation and stays silent, so the
    # file's own usage header raises nothing.
    if [[ "$line" == \#* ]]; then
      continue
    fi

    # A recognised directive needs a #tool section to belong to. One that sits
    # above the first heading has no owner, so it is reported rather than
    # silently dropped.
    if [[ "$line" =~ ^(disallow|replace|style): ]]; then
      if [[ -z "$current_tool" ]]; then
        warn "skip" "config line above the first #tool section, no tool owns it: ${line}"
        continue
      fi
    else
      # A line that is neither a heading, a comment, nor a directive is
      # reported, so a misspelled directive cannot silently deploy what it
      # meant to skip.
      warn "skip" "unrecognised config line: ${line}"
      continue
    fi

    # Disallow directive
    if [[ "$line" =~ ^disallow:(.+)$ ]]; then
      local disallowed="${BASH_REMATCH[1]}"
      # Strip leading/trailing whitespace
      disallowed="${disallowed#"${disallowed%%[![:space:]]*}"}"
      disallowed="${disallowed%"${disallowed##*[![:space:]]}"}"
      [[ -n "$disallowed" ]] && DISALLOW_MAP+=("${current_tool}|${disallowed}")
      continue
    fi

    # Replace directive
    if [[ -n "$current_tool" && "$line" =~ ^replace:([^[:space:]]+)[[:space:]]+([^=[:space:]]+)=(.*)$ ]]; then
      local replace_path="${BASH_REMATCH[1]}"
      local replace_var="${BASH_REMATCH[2]}"
      local replace_value="${BASH_REMATCH[3]}"

      replace_path="${replace_path#"${replace_path%%[![:space:]]*}"}"
      replace_path="${replace_path%"${replace_path##*[![:space:]]}"}"
      replace_value="${replace_value#"${replace_value%%[![:space:]]*}"}"

      if [[ -n "$replace_path" && -n "$replace_var" ]]; then
        REPLACE_RULES+=("${current_tool}"$'\t'"${replace_path}"$'\t'"${replace_var}"$'\t'"${replace_value}")
      fi
      continue
    fi

    # Style directive — active output-style name for this tool
    if [[ -n "$current_tool" && "$line" =~ ^style:(.+)$ ]]; then
      local style_name="${BASH_REMATCH[1]}"
      style_name="${style_name#"${style_name%%[![:space:]]*}"}"
      style_name="${style_name%"${style_name##*[![:space:]]}"}"
      [[ -n "$style_name" ]] && STYLE_MAP+=("${current_tool}|${style_name}")
      continue
    fi

    # A recognised directive with no usable value reaches here.
    warn "skip" "config directive with no usable value: ${line}"
  done < "$conf_file"
}

# Bash 3.2 indexed-array helpers. Callers check the array length before
# expanding it, because an empty "${array[@]}" is unbound under set -u on
# this floor. A call that forwards an array uses ${name[@]+"${name[@]}"}
# so an empty array passes no arguments. table_get returns the last
# matching value so a repeated key keeps the last assignment.
array_has_exact() {
  local needle="$1"
  shift
  local item
  for item in "$@"; do
    [[ "$item" == "$needle" ]] && return 0
  done
  return 1
}

table_get() {
  local needle="$1"
  shift
  local entry key found=""
  local hit=1
  for entry in "$@"; do
    key="${entry%%|*}"
    if [[ "$key" == "$needle" ]]; then
      found="${entry#*|}"
      hit=0
    fi
  done
  [[ "$hit" -eq 0 ]] || return 1
  printf '%s' "$found"
}

# Check if a relative path is disallowed for a given tool.
# Supports exact match and glob patterns with * and **.
is_disallowed() {
  local tool="$1"
  local rel_path="$2"
  local entry key_tool key_pattern

  if [[ ${#DISALLOW_MAP[@]} -gt 0 ]] && array_has_exact "${tool}|${rel_path}" "${DISALLOW_MAP[@]}"; then
    return 0
  fi

  [[ ${#DISALLOW_MAP[@]} -gt 0 ]] || return 1

  # Check configured patterns.
  for entry in "${DISALLOW_MAP[@]}"; do
    key_tool="${entry%%|*}"
    key_pattern="${entry#*|}"
    [[ "$key_tool" == "$tool" ]] || continue

    # Skip exact matches (already handled)
    [[ "$key_pattern" == "$rel_path" ]] && continue

    path_matches_pattern "$rel_path" "$key_pattern" && return 0
  done

  return 1
}

get_matching_replacements() {
  local tool="$1"
  local rel_path="$2"
  local rule=""

  # Bash 3.2 set -u treats an empty "${array[@]}" as unbound.
  [[ ${#REPLACE_RULES[@]} -gt 0 ]] || return 0

  for rule in "${REPLACE_RULES[@]}"; do
    local rule_tool=""
    local rule_pattern=""
    local rule_var=""
    local rule_value=""
    IFS=$'\t' read -r rule_tool rule_pattern rule_var rule_value <<< "$rule"

    [[ "$rule_tool" == "$tool" ]] || continue
    path_matches_pattern "$rel_path" "$rule_pattern" || continue

    printf '%s=%s\n' "$rule_var" "$rule_value"
  done
}

# ---------------------------------------------------------------------------
# Validate flags
# ---------------------------------------------------------------------------
VALID_TYPES="command,skill,agent,hook,style,plugin"
VALID_TARGETS="vscode,claude,cursor,codex,antigravity,opencode"

if [[ -n "$TYPE_FILTER" ]]; then
  IFS=',' read -ra _type_items <<< "$TYPE_FILTER"
  for _t in "${_type_items[@]}"; do
    _t="${_t// /}"
    if ! matches_filter "$_t" "$VALID_TYPES"; then
      err "abort" "Unknown artifact type '${_t}' in --type (valid: ${VALID_TYPES})"
      exit 1
    fi
  done
  unset _type_items _t
fi

if [[ -n "$TARGET_FILTER" ]]; then
  IFS=',' read -ra _target_items <<< "$TARGET_FILTER"
  for _tgt in "${_target_items[@]}"; do
    _tgt="${_tgt// /}"
    if [[ "$_tgt" == "gemini" ]]; then
      err "abort" "Gemini CLI support is retired because Google is removing that app and porting it to Antigravity; use --target antigravity instead."
      exit 1
    fi
    if ! matches_filter "$_tgt" "$VALID_TARGETS"; then
      err "abort" "Unknown deploy target '${_tgt}' in --target (valid: ${VALID_TARGETS})"
      exit 1
    fi
  done
  unset _target_items _tgt
fi

# Uninstall reads the deployment log and never the --only list, so the pair
# would remove every logged artefact the other filters match. Update reads the
# log for the names it replays, so a caller-supplied --only would be ignored.
if [[ -n "$ONLY_FILTER" && "$UNINSTALL" == true ]]; then
  err "abort" "--only selects artefacts to deploy and cannot be combined with --uninstall"
  exit 1
fi

if [[ -n "$ONLY_FILTER" && "$UPDATE" == true ]]; then
  err "abort" "--only selects artefacts to deploy and cannot be combined with --update"
  exit 1
fi

if [[ "$UPDATE" == true && "$UNINSTALL" == true ]]; then
  err "abort" "--update and --uninstall cannot be combined"
  exit 1
fi

if [[ "$GLOBAL_MODE" != true && -z "$PROJECT_DIR" ]]; then
  if [[ "$UNINSTALL" == true ]]; then
    # Log-driven uninstall is a maintenance mode: it uses the deployment log
    # plus filters, not a newly selected deployment scope.
    NO_SCOPE_UNINSTALL=true
  elif [[ "$UPDATE" == true ]]; then
    # Log-driven update is the other maintenance mode that reads the log
    # instead of a newly selected deployment scope.
    :
  elif [[ "$CLEAR_BACKUPS" == true && -z "$TYPE_FILTER" && -z "$ONLY_FILTER" ]]; then
    # Backup cleanup is the other no-scope maintenance mode. --target narrows
    # backup roots; --type and --only stay artifact filters, so either one
    # makes the run a deploy request that needs a scope.
    BACKUP_CLEANUP_ONLY=true
  else
    echo "Error: deployment requires an explicit scope. Pass --global or --project-dir DIR." >&2
    print_usage >&2
    exit 1
  fi
fi

# jq, perl, and rsync are the non-stock extras the rest of this script calls.
# A PATH lookup here fails before any copy or merge, with the missing name.
# Cleanup-only --clear-backups never reaches those calls, so it skips the gate.
if [[ "$BACKUP_CLEANUP_ONLY" != true ]]; then
  for _required_cmd in jq perl rsync; do
    if ! command -v "$_required_cmd" >/dev/null 2>&1; then
      echo "Error: $_required_cmd is required for deployment but was not found on PATH." >&2
      exit 1
    fi
  done
  unset _required_cmd
fi

# ---------------------------------------------------------------------------
# App targets: id|label|base_dir
# ---------------------------------------------------------------------------
ALL_APP_TARGETS=(
  "vscode|VS Code|${VSCODE_COPILOT_DIR}"
  "cursor|Cursor|${CURSOR_DIR}"
  "claude|Claude Code|${CLAUDE_DIR}"
  "codex|OpenAI Codex|${CODEX_DIR}"
  "antigravity|Antigravity|${ANTIGRAVITY_DIR}"
  "opencode|OpenCode|${OPENCODE_DIR}"
)

# Build filtered target list. In project-dir mode, every remaining target has
# a configured project-level path; an empty path is a configuration error.
APP_TARGETS=()
for target in "${ALL_APP_TARGETS[@]}"; do
  IFS='|' read -r app_id app_label _dir <<< "$target"
  matches_filter "$app_id" "$TARGET_FILTER" || continue

  if [[ -n "$PROJECT_DIR" && -z "$_dir" ]]; then
    warn "skip" "${app_label} has no project-level config convention — skipped in project-dir mode (needs research)"
    continue
  fi

  APP_TARGETS+=("$target")
done

if [[ ${#APP_TARGETS[@]} -eq 0 ]]; then
  err "abort" "No matching targets for --target '${TARGET_FILTER}'"
  exit 1
fi

logged_path_matches_active_targets() {
  local target_id="$1"
  local target

  for target in "${APP_TARGETS[@]}"; do
    local active_target_id _label _base_dir
    IFS='|' read -r active_target_id _label _base_dir <<< "$target"
    [[ "$active_target_id" == "$target_id" ]] && return 0
  done

  return 1
}

target_is_active() {
  local target_id="$1"
  local target

  for target in "${APP_TARGETS[@]}"; do
    local active_target_id _label _base_dir
    IFS='|' read -r active_target_id _label _base_dir <<< "$target"
    [[ "$active_target_id" == "$target_id" ]] && return 0
  done

  return 1
}

# ---------------------------------------------------------------------------
# Autodiscovery from these roots
#
# 1. plugins/<plugin>/<asset-folder>/ where the asset-folder name
#    (agents/, commands/, skills/, hooks/) determines the artifact type.
#    For skills: each subdirectory containing SKILL.md is one skill artifact.
#    For others: each file in the folder is one artifact.
# 2. harness-plugins/<harness>/ — each immediate subdirectory is one plugin
#    artifact, a self-contained package the harness loads as a plugin
#    directory. The type is "plugin".
# 3. repo-root styles/ — each top-level *.md file is one style artifact.
# ---------------------------------------------------------------------------
discover_artifacts() {
  local discovered=()

  if [[ -d "$PLUGINS_ROOT" ]]; then
    for plugin_dir in "$PLUGINS_ROOT"/*/; do
      [[ -d "$plugin_dir" ]] || continue
      local plugin_name
      plugin_name="$(basename "$plugin_dir")"

      for asset_entry in "${ASSET_FOLDERS[@]}"; do
        local folder="${asset_entry%%|*}"
        local art_type="${asset_entry#*|}"
        local folder_path="${plugin_dir}${folder}"

        # Skip if folder doesn't exist
        [[ -d "$folder_path" ]] || continue

        # Skip if type doesn't match filter
        matches_filter "$art_type" "$TYPE_FILTER" || continue

        if [[ "$art_type" == "skill" ]]; then
          # Skills: each subdirectory with SKILL.md is an artifact
          for skill_dir in "$folder_path"/*/; do
            [[ -d "$skill_dir" ]] || continue
            [[ -f "${skill_dir}SKILL.md" ]] || continue
            local skill_name
            skill_name="$(basename "$skill_dir")"
            local rel_path="plugins/${plugin_name}/${folder}/${skill_name}"
            discovered+=("${skill_name}|${art_type}|${rel_path}")
          done
        else
          # Agents, commands, hooks: each file is an artifact
          for f in "$folder_path"/*; do
            [[ -f "$f" ]] || continue
            local bname
            bname="$(basename "$f")"
            # Skip hidden files and README files
            [[ "$bname" == .* ]] && continue
            [[ "$bname" == [Rr][Ee][Aa][Dd][Mm][Ee]* ]] && continue
            local name_no_ext="${bname%.*}"
            local rel_path="plugins/${plugin_name}/${folder}/${bname}"
            discovered+=("${name_no_ext}|${art_type}|${rel_path}")
          done
        fi
      done
    done
  fi

  # Harness plugin packages — each immediate subdirectory of a harness
  # directory is one plugin artifact, deployed as a whole package directory.
  #
  # A subdirectory counts as a plugin only when it carries a package manifest.
  # That is what makes it an installable package rather than a vendor tree: a
  # `node_modules` directory sits beside the plugins and must never be
  # discovered as one.
  if matches_filter "plugin" "$TYPE_FILTER" && [[ -d "$HARNESS_PLUGINS_ROOT" ]]; then
    local harness_dir
    for harness_dir in "$HARNESS_PLUGINS_ROOT"/*/; do
      [[ -d "$harness_dir" ]] || continue
      local harness_name
      harness_name="$(basename "$harness_dir")"
      local plugin_dir
      for plugin_dir in "$harness_dir"*/; do
        [[ -d "$plugin_dir" ]] || continue
        local plugin_bname
        plugin_bname="$(basename "$plugin_dir")"
        [[ "$plugin_bname" == .* ]] && continue
        [[ -f "${plugin_dir}package.json" ]] || continue
        local rel_path="harness-plugins/${harness_name}/${plugin_bname}"
        discovered+=("${plugin_bname}|plugin|${rel_path}")
      done
    done
  fi

  # Repo-root styles/ — second discovery root for the style type
  if matches_filter "style" "$TYPE_FILTER" && [[ -d "$STYLES_ROOT" ]]; then
    local style_file
    for style_file in "$STYLES_ROOT"/*.md; do
      [[ -f "$style_file" ]] || continue
      local bname
      bname="$(basename "$style_file")"
      [[ "$bname" == .* ]] && continue
      [[ "$bname" == [Rr][Ee][Aa][Dd][Mm][Ee]* ]] && continue
      local name_no_ext="${bname%.*}"
      local rel_path="styles/${bname}"
      discovered+=("${name_no_ext}|style|${rel_path}")
    done
  fi

  if [[ ${#discovered[@]} -gt 0 ]]; then
    printf '%s\n' "${discovered[@]}"
  fi
}

# ---------------------------------------------------------------------------
# Copy a file into a deployment target.
# ---------------------------------------------------------------------------
copy_file() {
  local source="$1"
  local target="$2"
  local target_id="$3"
  local artifact_type="$4"

  if [[ ! -f "$source" ]]; then
    err "missing" "source not found: $source"
    return 1
  fi

  if $DRY_RUN; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    info "would-copy" "$target <- $source"
    return 0
  fi

  if [[ -L "$target" || -f "$target" ]]; then rm "$target"; fi

  cp "$source" "$target"
  ok "copied" "$target <- $source"
  SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
  append_deployed_artifact_log "$target" "$target_id" "$artifact_type" "$source"
}

apply_replacements_to_file() {
  local file="$1"
  shift

  [[ -f "$file" ]] || return 0

  if [[ -s "$file" ]] && ! grep -Iq . "$file" 2>/dev/null; then
    return 0
  fi

  local spec=""
  for spec in "$@"; do
    local variable_name="${spec%%=*}"
    local replacement_value="${spec#*=}"
    local placeholder="\$${variable_name}\$"

    PLACEHOLDER="$placeholder" REPLACEMENT_VALUE="$replacement_value" \
      perl -0pi -e 'my $placeholder = $ENV{PLACEHOLDER}; my $replacement_value = $ENV{REPLACEMENT_VALUE}; s/\Q$placeholder\E/$replacement_value/g;' "$file"
  done
}

apply_replacements_to_path() {
  local target="$1"
  shift

  [[ $# -gt 0 ]] || return 0

  if [[ -f "$target" ]]; then
    apply_replacements_to_file "$target" "$@"
    return 0
  fi

  if [[ -d "$target" ]]; then
    local file=""
    while IFS= read -r -d '' file; do
      apply_replacements_to_file "$file" "$@"
    done < <(find "$target" -type f -print0)
  fi
}

maybe_apply_replacements() {
  local target="$1"
  shift

  [[ $# -gt 0 ]] || return 0

  if $DRY_RUN; then
    info "would-sub" "$target ($# replacement(s))"
    return 0
  fi

  apply_replacements_to_path "$target" "$@"
  ok "replaced" "$target"
}

# ---------------------------------------------------------------------------
# Strip Python bytecode from a freshly copied destination directory.
#
# A directory source is copied wholesale with `cp -R`, and BSD cp offers no
# exclude flag, so gitignored bytecode left behind by running a skill's
# bundled Python scripts travels into every deployment target. Prune it off
# the destination instead of filtering the copy: __pycache__ trees first,
# then any stray .pyc sitting outside one. `find` plus `rm` keeps this
# dependency-free rather than pulling in a copy tool with an exclude flag.
# ---------------------------------------------------------------------------
prune_python_bytecode() {
  local target="$1"

  [[ -d "$target" ]] || return 0

  find "$target" -type d -name '__pycache__' -prune -exec rm -rf {} +
  find "$target" -type f -name '*.pyc' -exec rm -f {} +
}

# ---------------------------------------------------------------------------
# Strip a vendored dependency tree from a freshly copied plugin package.
#
# A plugin package is copied as a whole directory, so a `node_modules` tree
# left behind by a local `bun install` would travel into the plugin discovery
# root with it. The deployed copy must not carry one: the harness supplies the
# plugin API from its own runtime, so the deployed package resolves the same
# modules with no dependency tree of its own.
#
# Pruning also keeps a later `replace:` rule from walking every file of a
# dependency tree, which `apply_replacements_to_path` would otherwise do.
# ---------------------------------------------------------------------------
prune_plugin_vendor_tree() {
  local target="$1"

  [[ -d "$target" ]] || return 0

  find "$target" -type d -name 'node_modules' -prune -exec rm -rf {} +
}

copy_path_with_replacements() {
  local source="$1"
  local target="$2"
  local target_id="$3"
  local artifact_type="$4"
  shift 4
  local replacements=("$@")

  if [[ ! -e "$source" ]]; then
    err "missing" "source not found: $source"
    return 1
  fi

  if $DRY_RUN; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    info "would-copy" "$target <- $source"
    [[ ${#replacements[@]} -gt 0 ]] && info "would-sub" "$target (${#replacements[@]} replacement(s))"
    return 0
  fi

  if [[ -L "$target" || -f "$target" ]]; then
    rm -f "$target"
  elif [[ -d "$target" ]]; then
    rm -rf "$target"
  fi

  if [[ -d "$source" ]]; then
    cp -R "$source" "$target"
    prune_python_bytecode "$target"
  else
    cp "$source" "$target"
  fi

  ok "copied" "$target <- $source"
  maybe_apply_replacements "$target" ${replacements[@]+"${replacements[@]}"}
  SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
  append_deployed_artifact_log "$target" "$target_id" "$artifact_type" "$source"
}

# ---------------------------------------------------------------------------
# Merge a top-level JSON key into a target JSON file.
# Creates the target if it doesn't exist. Logs with path[key] notation.
#
# Value source (exactly one):
#   - When scalar_value (7th arg) is provided, that string is JSON-encoded
#     as the new key value (conf-sourced scalar path). source is used only
#     for the deploy-log source column.
#   - Otherwise the value is sliced from source as .${key}. An optional
#     hooks_dir rewrites relative ./hooks/ command paths.
#
# On the first write of a key, records the previous value (compact JSON) or
# @absent when the key was missing. A later redeploy of the same key reuses
# that first-recorded prior so sort -u keeps a single line.
# ---------------------------------------------------------------------------
merge_json_key() {
  local source="$1"
  local target="$2"
  local key="$3"
  local target_id="$4"
  local artifact_type="$5"
  local hooks_dir="${6:-}"
  local scalar_value="${7-}"
  local use_scalar=false
  if [[ $# -ge 7 ]]; then
    use_scalar=true
  fi

  if ! $use_scalar && [[ ! -f "$source" ]]; then
    err "missing" "source not found: $source"
    return 1
  fi

  local log_path="${target}[${key}]"
  local log_source="$source"
  if $use_scalar && [[ -z "$log_source" ]]; then
    log_source="$DEPLOYMENT_CONF"
  fi

  if $DRY_RUN; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    if $use_scalar; then
      info "would-merge" "${target} <- .${key} = $(jq -cn --arg v "$scalar_value" '$v')"
    else
      info "would-merge" "${target} <- .${key} from ${source}"
    fi
    if [[ -n "$hooks_dir" ]]; then
      info "would-rewrite" "./hooks/ command paths -> ${hooks_dir}/"
    fi
    return 0
  fi

  local existing="{}"
  if [[ -f "$target" ]]; then
    existing="$(cat "$target")"
  fi

  # First-write prior: reuse a logged prior when present; otherwise sample.
  local prior_value=""
  if prior_value="$(lookup_logged_prior "$log_path")"; then
    :
  else
    if printf '%s' "$existing" | jq -e --arg k "$key" 'has($k)' >/dev/null 2>&1; then
      prior_value="$(printf '%s' "$existing" | jq -c --arg k "$key" '.[$k]')"
    else
      prior_value="@absent"
    fi
  fi

  local patch
  if $use_scalar; then
    patch="$(jq -cn --arg v "$scalar_value" '$v')"
  else
    patch="$(jq ".${key}" "$source")"

    # Rewrite relative ./hooks/ command paths to absolute paths
    if [[ -n "$hooks_dir" ]]; then
      patch="$(printf '%s' "$patch" | jq --arg dir "$hooks_dir" '
        walk(if type == "object" and .command and (.command | startswith("./hooks/"))
             then .command = ($dir + "/" + (.command | ltrimstr("./hooks/")))
             else . end)')"
    fi
  fi

  local merged
  merged="$(printf '%s' "$existing" | jq --argjson patch "$patch" ".${key} = \$patch")"

  printf '%s\n' "$merged" > "$target"
  ok "merged" "${target} <- .${key}"
  SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
  append_deployed_artifact_log "$log_path" "$target_id" "$artifact_type" "$log_source" "$prior_value"
}

# ---------------------------------------------------------------------------
# Rewrite relative ./hooks/ command paths inside a copied hook config.
#
# A hook config the copy route writes (VS Code Copilot's vscode-hooks*.json)
# keeps its command relative in the repository so no machine-specific path is
# ever committed. This rewrites each command that starts with ./hooks/ to the
# target's hook directory, the same walk merge_json_key and merge_hook_entries
# apply to a merged config.
# ---------------------------------------------------------------------------
rewrite_hook_command_paths() {
  local target="$1"
  local hooks_dir="$2"

  if $DRY_RUN; then
    info "would-rewrite" "./hooks/ command paths -> ${hooks_dir}/"
    return 0
  fi

  [[ -f "$target" ]] || return 0

  local rewritten
  rewritten="$(jq --arg dir "$hooks_dir" '
    walk(if type == "object" and .command and (.command | startswith("./hooks/"))
         then .command = ($dir + "/" + (.command | ltrimstr("./hooks/")))
         else . end)' "$target")"
  printf '%s\n' "$rewritten" > "$target"
  ok "rewritten" "${target} (./hooks/ command paths)"
}

# ---------------------------------------------------------------------------
# Strip JSON-with-comments syntax from stdin.
#
# VS Code's settings editor accepts and preserves // line comments, /* */ block
# comments, and a trailing comma before a closing brace or bracket, none of
# which jq parses. This reduces such a document to strict JSON by dropping
# comments and trailing commas outside string literals, so a value that holds
# "//" (a URL, for example) reaches the parser intact.
# ---------------------------------------------------------------------------
strip_jsonc() {
  awk '
    { doc = doc $0 "\n" }
    END {
      n = length(doc)
      out = ""
      in_str = 0
      esc = 0
      for (i = 1; i <= n; i++) {
        c = substr(doc, i, 1)
        if (in_str) {
          out = out c
          if (esc) esc = 0
          else if (c == "\\") esc = 1
          else if (c == "\"") in_str = 0
          continue
        }
        if (c == "\"") { in_str = 1; out = out c; continue }
        if (c == "/" && substr(doc, i + 1, 1) == "/") {
          i += 2
          while (i <= n && substr(doc, i, 1) != "\n") i++
          continue
        }
        if (c == "/" && substr(doc, i + 1, 1) == "*") {
          i += 2
          while (i <= n && !(substr(doc, i, 1) == "*" && substr(doc, i + 1, 1) == "/")) i++
          i++
          continue
        }
        if (c == ",") {
          j = i + 1
          while (j <= n) {
            d = substr(doc, j, 1)
            if (d == " " || d == "\t" || d == "\n" || d == "\r") { j++; continue }
            if (d == "/" && substr(doc, j + 1, 1) == "/") {
              j += 2
              while (j <= n && substr(doc, j, 1) != "\n") j++
              continue
            }
            if (d == "/" && substr(doc, j + 1, 1) == "*") {
              j += 2
              while (j <= n && !(substr(doc, j, 1) == "*" && substr(doc, j + 1, 1) == "/")) j++
              j += 2
              continue
            }
            break
          }
          if (j <= n) {
            d = substr(doc, j, 1)
            if (d == "}" || d == "]") continue
          }
        }
        out = out c
      }
      printf "%s", out
    }'
}

# ---------------------------------------------------------------------------
# Merge entries into a top-level JSON key that holds a settings map.
#
# VS Code's chat.instructionsFilesLocations maps a path to a boolean.
# merge_json_key writes the whole key, which would drop every entry the user
# set beside the ones ai-modules owns, so this helper works at entry grain: it
# adds or updates exactly the entries passed in and leaves every other entry of
# the map where it was. A key that holds something other than an object is
# content ai-modules did not write, so it stays as it is rather than being
# replaced.
#
# A target that does not parse as strict JSON gets one strip_jsonc pass,
# because VS Code's settings editor accepts comments and trailing commas. The
# merged write that follows is strict JSON, so the comment loss is reported
# rather than silent. A target that still does not parse is left as it is and
# the merge reports a skip, because one unreadable settings file must not abort
# a whole deploy run.
#
# The deploy log keeps merge_json_key's path[key] shape and records the map's
# whole prior value on first write, so uninstall restores that value through
# restore_json_key and removes the key when the prior was @absent.
#
# Args: source_label target key target_id artifact_type entries_json
# ---------------------------------------------------------------------------
merge_settings_map_entries() {
  local source="$1"
  local target="$2"
  local key="$3"
  local target_id="$4"
  local artifact_type="$5"
  local entries_json="$6"

  if ! printf '%s' "$entries_json" | jq -e 'type == "object"' >/dev/null 2>&1; then
    err "failed" "settings-map entries for ${key} are not a JSON object"
    return 1
  fi

  local existing="{}"
  if [[ -f "$target" ]]; then
    existing="$(cat "$target")"
  fi

  if ! printf '%s' "$existing" | jq -e 'type == "object"' >/dev/null 2>&1; then
    local relaxed
    relaxed="$(printf '%s' "$existing" | strip_jsonc)"
    if printf '%s' "$relaxed" | jq -e 'type == "object"' >/dev/null 2>&1; then
      existing="$relaxed"
      warn "normalize" "${target} carries comments or trailing commas; the merge rewrites it as strict JSON"
    else
      warn "skip" "${target} is not parseable JSON; .${key} left as it is"
      return 0
    fi
  fi

  if printf '%s' "$existing" | jq -e --arg k "$key" 'has($k) and ((.[$k] | type) != "object")' >/dev/null 2>&1; then
    warn "skip" "${target} .${key} is not a settings map; left as it is"
    return 0
  fi

  local log_path="${target}[${key}]"

  if $DRY_RUN; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    info "would-merge" "${target} <- .${key} entries $(printf '%s' "$entries_json" | jq -c .)"
    return 0
  fi

  # First-write prior: reuse a logged prior when present; otherwise sample.
  local prior_value=""
  if prior_value="$(lookup_logged_prior "$log_path")"; then
    :
  else
    if printf '%s' "$existing" | jq -e --arg k "$key" 'has($k)' >/dev/null 2>&1; then
      prior_value="$(printf '%s' "$existing" | jq -c --arg k "$key" '.[$k]')"
    else
      prior_value="@absent"
    fi
  fi

  local merged
  merged="$(printf '%s' "$existing" | jq --arg k "$key" --argjson entries "$entries_json" '
    (if (.[$k] | type) == "object" then .[$k] else {} end) as $map
    | .[$k] = ($map + $entries)')"

  printf '%s\n' "$merged" > "$target"
  ok "merged" "${target} <- .${key} entries"
  SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
  append_deployed_artifact_log "$log_path" "$target_id" "$artifact_type" "$source" "$prior_value"
}

# ---------------------------------------------------------------------------
# Merge hook configuration into a harness's shared hook file, entry by entry.
#
# Codex's ~/.codex/hooks.json, Claude Code's ~/.claude/settings.json, and
# Cursor's ~/.cursor/hooks.json are files the user and other tools also write,
# so merge_json_key's whole-key write would drop every entry ai-modules does
# not own. This function works at entry grain instead:
#
#   - An entry's identity is the set of commands it runs after the ./hooks/
#     rewrite: a matcher group's hooks[].command values for Codex and Claude
#     Code, and an entry's command for Cursor.
#   - A shipped entry whose identity matches an existing entry replaces it at
#     the position that entry already holds; an unmatched shipped entry is
#     appended to the end of its event's list.
#   - An entry the recorded @entries: manifest lists, whose identity the
#     shipped config no longer carries, is removed.
#   - Every other entry, event, and top-level key of the target file stays as
#     it was, including Cursor's version and every other key of settings.json.
#   - An event's list, then the hooks object, is removed once a removal leaves
#     it empty.
#
# The log line keeps the path[hooks] form and carries @entries: followed by a
# compact JSON list of the owned entries' events and identities in the fifth
# field, so uninstall removes exactly those entries. The function drops its own
# log line before appending, so one destination keeps exactly one line and a
# legacy whole-key prior converts to the manifest form on the next deploy.
# ---------------------------------------------------------------------------
hook_shape_for_target() {
  case "$1" in
    cursor) printf 'cursor' ;;
    *) printf 'matcher' ;;
  esac
}

# jq library shared by the entry merge, its dry-run report, and the uninstall
# check. ident() encodes one entry's identity for one harness shape, and the
# shape predicates read an event value the deploy does not own as foreign
# content rather than as entries.
# shellcheck disable=SC2016
HOOK_ENTRY_JQ_LIB='
def ident($shape):
  if $shape == "cursor" then (.command // "")
  else ([.hooks[]? | (.command // empty)] | unique | sort | join("\u0001"))
  end;
def shipped_identities($event; $shipped; $shape):
  [ ($shipped[$event] // [])[] | ident($shape) ];
def is_entry_list($v):
  ($v | type) == "array" and ([$v[] | type == "object"] | all);
def foreign_event($hooks; $event):
  ($hooks | has($event)) and (is_entry_list($hooks[$event]) | not);
def member_identities($value; $shape):
  # The identities an event value holds, whether or not it is a clean entry
  # list. Only an array can hold entries, so a string or object value holds
  # none: the user replaced the event wholesale. An array that also carries a
  # non-object member is still read for the object members it holds.
  if ($value | type) == "array"
  then [ $value[] | select(type == "object") | ident($shape) ]
  else []
  end;
def identities_in($hooks; $event; $shape):
  [ (if foreign_event($hooks; $event) then [] else ($hooks[$event] // []) end)[]
    | ident($shape) ];
'

hook_entry_merge_jq() {
  # shellcheck disable=SC2016
  printf '%s' "$HOOK_ENTRY_JQ_LIB"'
  ($existing | if has($key) then .[$key] else {} end) as $eh
  | (($eh == null) or (($eh | type) == "object")) as $owns_hooks
  | (if $owns_hooks then ($eh // {}) else {} end) as $acc_hooks
  | ($shipped) as $sh
  | ($prior) as $pr
  | (reduce ($sh | keys_unsorted[]) as $event ($acc_hooks;
      . as $acc
      | if foreign_event($acc; $event) then .
        else
          ($acc[$event] // []) as $list
          | (reduce (($sh[$event] // [])[]) as $s ($list;
              ($s | ident($shape)) as $sid
              | (map(ident($shape)) | index($sid)) as $idx
              | if $idx == null then . + [$s] else .[$idx] = $s end
            )) as $merged
          | $acc | .[$event] = $merged
        end
    )) as $merged_hooks
  | (reduce ($pr[]?) as $m ($merged_hooks;
      if (shipped_identities($m.event; $sh; $shape) | index($m.identity)) != null then .
      elif foreign_event(.; $m.event) then .
      else
        . as $h
        | ($h[$m.event] // []) as $list
        | ($list | map(select(ident($shape) != $m.identity))) as $kept
        | if ($kept | length) == 0 then del(.[$m.event]) else .[$m.event] = $kept end
      end
    )) as $final_hooks
  | {
      result: (
        if $owns_hooks | not then $existing
        elif ($final_hooks | length) == 0 then $existing | del(.[$key])
        else $existing | .[$key] = $final_hooks
        end),
      manifest: (
        if $owns_hooks | not then $pr
        else
          [ $sh | to_entries[]
            | select(foreign_event($acc_hooks; .key) | not)
            | .key as $e | .value[] | {event: $e, identity: ident($shape)} ]
          + [ $pr[]? | . as $m
              | select(foreign_event($acc_hooks; $m.event))
              | select((member_identities($acc_hooks[$m.event]; $shape) | index($m.identity)) != null)
              | {event: $m.event, identity: $m.identity} ]
        end),
      added: [ $sh | to_entries[]
               | select($owns_hooks and (foreign_event($acc_hooks; .key) | not))
               | .key as $e | .value[] as $s
               | ($s | ident($shape)) as $sid
               | select((identities_in($acc_hooks; $e; $shape) | index($sid)) == null)
               | {event: $e, identity: $sid} ],
      updated: [ $sh | to_entries[]
                 | select($owns_hooks and (foreign_event($acc_hooks; .key) | not))
                 | .key as $e | .value[] as $s
                 | ($s | ident($shape)) as $sid
                 | select((identities_in($acc_hooks; $e; $shape) | index($sid)) != null)
                 | {event: $e, identity: $sid} ],
      removed: [ $pr[]? | . as $m
                 | select($owns_hooks and (foreign_event($acc_hooks; $m.event) | not))
                 | select((shipped_identities($m.event; $sh; $shape) | index($m.identity)) == null)
                 | select((identities_in($acc_hooks; $m.event; $shape) | index($m.identity)) != null) ]
    }
  '
}

# Drop every deploy-log line whose first tab field is the given destination, so
# a destination that records a changing manifest keeps one line.
drop_logged_destination() {
  local log_path="$1"
  $DRY_RUN && return 0
  [[ -f "$DEPLOYED_ARTIFACTS_LOG" ]] || return 0

  local tmp
  tmp="$(mktemp)"
  awk -F'\t' -v dest="$log_path" '$1 != dest' "$DEPLOYED_ARTIFACTS_LOG" > "$tmp"
  mv "$tmp" "$DEPLOYED_ARTIFACTS_LOG"
}

merge_hook_entries() {
  local source="$1"
  local target="$2"
  local target_id="$3"
  local artifact_type="$4"
  local hooks_dir="${5:-}"
  shift 5 || true
  local replacements=("$@")

  if [[ ! -f "$source" ]]; then
    err "missing" "source not found: $source"
    return 1
  fi

  local shape
  shape="$(hook_shape_for_target "$target_id")"

  # Apply the target's replace: rules to the shipped config before it is read,
  # so an entry's identity is computed from the commands it will really run.
  local shipped_json
  shipped_json="$(cat "$source")"
  local spec variable_name replacement_value
  for spec in ${replacements[@]+"${replacements[@]}"}; do
    [[ -n "$spec" ]] || continue
    variable_name="${spec%%=*}"
    replacement_value="${spec#*=}"
    shipped_json="$(printf '%s' "$shipped_json" \
      | PLACEHOLDER="\$${variable_name}\$" REPLACEMENT_VALUE="$replacement_value" \
        perl -0pe 's/\Q$ENV{PLACEHOLDER}\E/$ENV{REPLACEMENT_VALUE}/g')"
  done

  # Rewrite relative ./hooks/ command paths, as the key merge does.
  if [[ -n "$hooks_dir" ]]; then
    shipped_json="$(printf '%s' "$shipped_json" | jq --arg dir "$hooks_dir" '
      walk(if type == "object" and .command and (.command | startswith("./hooks/"))
           then .command = ($dir + "/" + (.command | ltrimstr("./hooks/")))
           else . end)')"
  fi

  local shipped_hooks
  shipped_hooks="$(printf '%s' "$shipped_json" | jq -c '
    if has("hooks") and (.hooks | type) == "object" then .hooks else {} end')"

  local existing="{}"
  if [[ -f "$target" ]]; then
    existing="$(cat "$target")"
    if ! printf '%s' "$existing" | jq -e 'type == "object"' >/dev/null 2>&1; then
      err "failed" "not a JSON object: ${target}"
      return 1
    fi
  fi

  # A recorded manifest is the prior owned set; a legacy whole-key prior and a
  # four-field line both start from an empty owned set.
  local log_path="${target}[hooks]"
  local prior_manifest="[]"
  local logged_prior=""
  if logged_prior="$(lookup_logged_prior "$log_path")"; then
    case "$logged_prior" in
      @entries:*) prior_manifest="${logged_prior#@entries:}" ;;
    esac
  fi
  if ! printf '%s' "$prior_manifest" | jq -e 'type == "array"' >/dev/null 2>&1; then
    prior_manifest="[]"
  fi

  local report
  report="$(jq -n \
    --argjson existing "$existing" \
    --argjson shipped "$shipped_hooks" \
    --argjson prior "$prior_manifest" \
    --arg shape "$shape" \
    --arg key "hooks" \
    "$(hook_entry_merge_jq)")" || {
    err "failed" "could not merge hook entries into ${target}"
    return 1
  }

  local merged manifest
  merged="$(printf '%s' "$report" | jq '.result')"
  manifest="$(printf '%s' "$report" | jq -c '.manifest')"

  if $DRY_RUN; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    printf '%s' "$report" | jq -r '
      (.added[]   | "add \(.event) \(.identity)"),
      (.updated[] | "update \(.event) \(.identity)"),
      (.removed[] | "remove \(.event) \(.identity)")' \
      | while IFS= read -r _entry_report; do
          [[ -n "$_entry_report" ]] || continue
          info "would-merge" "${target} <- ${_entry_report}"
        done
    if [[ -n "$hooks_dir" ]]; then
      info "would-rewrite" "./hooks/ command paths -> ${hooks_dir}/"
    fi
    return 0
  fi

  printf '%s\n' "$merged" > "$target"
  drop_logged_destination "$log_path"
  append_deployed_artifact_log "$log_path" "$target_id" "$artifact_type" "$source" "@entries:${manifest}"
  ok "merged" "${target} <- hooks entries"
  SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
}

# Remove exactly the entries a recorded @entries: manifest lists from a hook
# file, dropping an event's list and then the hooks object once a removal
# leaves it empty. A non-object hooks value, an empty manifest, and an event
# value the deploy does not own are content ai-modules did not write, so they
# stay exactly as they were and the file is left untouched.
remove_hook_entries_by_manifest() {
  local target="$1"
  local key="$2"
  local manifest_json="$3"
  local shape="$4"

  [[ -f "$target" ]] || return 0

  local result
  result="$(jq --argjson prior "$manifest_json" --arg shape "$shape" --arg key "$key" \
    "$HOOK_ENTRY_JQ_LIB"'
    (.[$key] // {}) as $hooks
    | (($hooks | type) == "object" and ($prior | length) > 0) as $owns
    | (if ($owns | not) then .
       else
         (reduce ($prior[]?) as $m ($hooks;
             if foreign_event(.; $m.event) then .
             else
               . as $h
               | ($h[$m.event] // []) as $list
               | ($list | map(select(ident($shape) != $m.identity))) as $kept
               | if ($kept | length) == ($list | length) then .
                 elif ($kept | length) == 0 then del(.[$m.event])
                 else .[$m.event] = $kept
                 end
             end
           )) as $final
         | if ($final | length) == 0 then del(.[$key])
           else .[$key] = $final
           end
       end) as $after
    | {changed: ($after != .), result: $after}
  ' "$target")" || return 1

  [[ "$(printf '%s' "$result" | jq -r '.changed')" == "true" ]] || return 0

  printf '%s\n' "$(printf '%s' "$result" | jq '.result')" > "$target"
  ok "restored" "${target} .${key} (owned hook entries)"
  SUMMARY_UNINSTALL_ACTIONS=$((SUMMARY_UNINSTALL_ACTIONS + 1))
}

# Success check for an @entries: manifest removal: none of the listed entries
# may remain in the hook file. A non-object hooks value holds no owned entry, so
# it never fails the check. A foreign event value is read for the object members
# it still holds, so an owned entry the user's edit left in place fails the
# check and keeps the log line rather than being reported as removed.
hook_manifest_uninstall_succeeded() {
  local target="$1"
  local key="$2"
  local manifest_json="$3"
  local shape="$4"

  [[ -f "$target" ]] || return 0

  jq -e --argjson prior "$manifest_json" --arg shape "$shape" --arg key "$key" \
    "$HOOK_ENTRY_JQ_LIB"'
    (.[$key] // {}) as $hooks
    | if ($hooks | type) != "object" then true
      else
        [ $hooks | to_entries[] | .key as $e
            | (if foreign_event($hooks; $e)
               then member_identities($hooks[$e]; $shape)
               else [ .value[] | ident($shape) ]
               end)[] | {event: $e, identity: .} ] as $now
        | all($prior[]?; . as $m | ($now | index({event: $m.event, identity: $m.identity})) == null)
      end
  ' "$target" >/dev/null 2>&1
}

# ---------------------------------------------------------------------------
# Restore a top-level JSON key to a recorded prior value, or delete it when
# the prior is the @absent marker. Used during uninstall for newly logged
# path[key] entries that carry a fifth-field prior.
# ---------------------------------------------------------------------------
restore_json_key() {
  local target="$1"
  local key="$2"
  local prior_value="$3"

  if [[ "$prior_value" == "@absent" ]]; then
    strip_json_key "$target" "$key"
    return $?
  fi

  if [[ ! -f "$target" ]]; then
    if $DRY_RUN; then
      SUMMARY_UNINSTALL_ACTIONS=$((SUMMARY_UNINSTALL_ACTIONS + 1))
      info "would-restore" "${target} .${key}"
      return 0
    fi
    printf '%s\n' "{}" > "$target"
  fi

  if $DRY_RUN; then
    SUMMARY_UNINSTALL_ACTIONS=$((SUMMARY_UNINSTALL_ACTIONS + 1))
    info "would-restore" "${target} .${key}"
    return 0
  fi

  local existing
  existing="$(cat "$target")"
  local restored
  restored="$(printf '%s' "$existing" | jq --argjson patch "$prior_value" --arg k "$key" '.[$k] = $patch')"
  printf '%s\n' "$restored" > "$target"
  ok "restored" "${target} .${key}"
  SUMMARY_UNINSTALL_ACTIONS=$((SUMMARY_UNINSTALL_ACTIONS + 1))
}

# ---------------------------------------------------------------------------
# Remove a top-level JSON key from a file. Used during uninstall for
# artifacts logged with path[key] notation.
# ---------------------------------------------------------------------------
strip_json_key() {
  local target="$1"
  local key="$2"

  if [[ ! -f "$target" ]]; then
    return 1
  fi

  if $DRY_RUN; then
    SUMMARY_UNINSTALL_ACTIONS=$((SUMMARY_UNINSTALL_ACTIONS + 1))
    info "would-strip" "${target} .${key}"
    return 0
  fi

  local stripped
  stripped="$(jq --arg k "$key" 'del(.[$k])' "$target")"
  printf '%s\n' "$stripped" > "$target"
  ok "stripped" "${target} .${key}"
  SUMMARY_UNINSTALL_ACTIONS=$((SUMMARY_UNINSTALL_ACTIONS + 1))
}

# ---------------------------------------------------------------------------
# Rewrite agent frontmatter for a specific target tool.
#
# Source .md files may contain vendor-prefixed frontmatter fields:
#   TOOLNAME_fieldname: value
# where TOOLNAME is an UPPERCASE target ID (VSCODE, CURSOR, CLAUDE, CODEX, …).
#
# For target tool X the rewriter:
#   1. Keeps non-prefixed lines unchanged (universal fields)
#   2. Strips the X_ prefix from X_fieldname lines (→ fieldname: value)
#   3. Drops lines prefixed with any other known tool ID
#
# Body content after the closing --- is passed through unchanged.
# ---------------------------------------------------------------------------
rewrite_agent_frontmatter() {
  local source="$1" dest="$2" target_id="$3" quiet="${4:-false}"

  if [[ ! -f "$source" ]]; then
    err "missing" "source not found: $source"
    return 1
  fi

  # Build uppercase target ID for matching
  local uc_target
  uc_target="$(printf '%s' "$target_id" | tr '[:lower:]' '[:upper:]')"

  # Build list of ALL known uppercase tool IDs from VALID_TARGETS
  local known_prefixes=()
  IFS=',' read -ra _vt <<< "$VALID_TARGETS"
  for _t in "${_vt[@]}"; do
    known_prefixes+=("$(printf '%s' "$_t" | tr '[:lower:]' '[:upper:]')")
  done
  unset _vt _t

  local in_frontmatter=false frontmatter_done=false
  local skip_prefixed_block=false
  local output=""

  while IFS= read -r line || [[ -n "$line" ]]; do
    if ! $frontmatter_done && [[ "$line" == "---" ]]; then
      output+="---"$'\n'
      if $in_frontmatter; then
        in_frontmatter=false
        frontmatter_done=true
      else
        in_frontmatter=true
      fi
      continue
    fi

    if $in_frontmatter; then
      if $skip_prefixed_block; then
        if [[ -z "$line" || "$line" == [[:space:]]* ]]; then
          continue
        fi
        skip_prefixed_block=false
      fi

      # Check if the line has a TOOLNAME_ prefix (uppercase letters followed by _)
      if [[ "$line" =~ ^([A-Z]+)_([A-Za-z0-9_-]+:.*)$ ]]; then
        local prefix="${BASH_REMATCH[1]}"
        local rest="${BASH_REMATCH[2]}"
        # If prefix matches target tool, emit without prefix
        if [[ "$prefix" == "$uc_target" ]]; then
          output+="${rest}"$'\n'
          continue
        fi
        # If prefix matches another known tool, drop the line
        local is_known=false
        for kp in "${known_prefixes[@]}"; do
          if [[ "$prefix" == "$kp" ]]; then
            is_known=true
            break
          fi
        done
        if $is_known; then
          skip_prefixed_block=true
          continue
        fi
      fi
      # Non-prefixed line or unknown prefix — keep as-is
      output+="${line}"$'\n'
      continue
    fi

    # Body — pass through unchanged
    output+="${line}"$'\n'
  done < "$source"

  if $DRY_RUN && ! $quiet; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    info "would-gen" "$dest (rewritten agent)"
    return 0
  fi

  if [[ -L "$dest" || -f "$dest" ]]; then rm "$dest"; fi

  printf '%s' "$output" > "$dest"
  if ! $quiet; then
    ok "rewritten" "$dest <- $source (target: $target_id)"
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
  fi
}

escape_toml_basic_string() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '%s' "$value"
}

# Decode one YAML frontmatter scalar into its text.
#
# Reads the scalar's first line (the text after `key: `) on stdin, followed by
# the key's blank and indented continuation lines, one per line. The rules
# mirror the frontmatter gate's `--values` mode (scripts/lint_frontmatter.py:
# decode_single, decode_double, decode_block, fold_lines) so a description
# decoded here equals the one that gate reads from the source. Perl is on the
# deploy runtime floor, and the rules need escapes and block folding that Bash
# 3.2 cannot express. Written without single quotes so the program survives
# the surrounding single-quoted shell word.
decode_yaml_scalar() {
  perl -e '
use strict;
use warnings;
use Encode ();

# Simple escapes whose replacement is a single ASCII byte. The escapes whose
# replacement lies above U+007F (N, _, L, P) are handled from %codepoint and
# encoded as UTF-8, so the output is valid UTF-8 rather than a lone high byte.
my %simple = (
  "0" => "\x00", "a" => "\x07", "b" => "\x08", "t" => "\t", "n" => "\n",
  "v" => "\x0b", "f" => "\x0c", "r" => "\r", "e" => "\x1b", " " => " ",
  "\"" => "\"", "/" => "/", "\\" => "\\",
);

my %codepoint = ("N" => 0x85, "_" => 0xa0, "L" => 0x2028, "P" => 0x2029);

sub utf8_bytes {
  my $cp = shift;
  return Encode::encode("UTF-8", chr($cp));
}

sub decode_single {
  my $raw = shift;
  my $inner = substr($raw, 1, length($raw) - 2);
  $inner =~ s/\x27\x27/\x27/g;
  return $inner;
}

sub decode_double {
  my $raw = shift;
  my $end = length($raw) - 1;
  my $out = "";
  my $i = 1;
  my %widths = ("x" => 2, "u" => 4, "U" => 8);
  while ($i < $end) {
    my $ch = substr($raw, $i, 1);
    if ($ch ne "\\") { $out .= $ch; $i++; next; }
    my $esc = substr($raw, $i + 1, 1);
    if (exists $simple{$esc}) { $out .= $simple{$esc}; $i += 2; next; }
    if (exists $codepoint{$esc}) {
      $out .= utf8_bytes($codepoint{$esc});
      $i += 2;
      next;
    }
    if (exists $widths{$esc}) {
      my $digits = substr($raw, $i + 2, $widths{$esc});
      $out .= utf8_bytes(hex($digits));
      $i += 2 + $widths{$esc};
      next;
    }
    die "decode_yaml_scalar: unknown double-quoted escape \\$esc\n";
  }
  return $out;
}

sub fold_lines {
  my @lines = @_;
  my $out = "";
  my $prev = "";
  for my $line (@lines) {
    if ($line eq "") { $out .= "\n"; $prev = "blank"; next; }
    my $indented = ($line =~ /^[ \t]/) ? 1 : 0;
    if ($prev eq "normal" && !$indented) { $out .= " "; }
    elsif ($prev eq "normal" || $prev eq "indented") { $out .= "\n"; }
    $out .= $line;
    $prev = $indented ? "indented" : "normal";
  }
  return $out;
}

sub chomp_block {
  my ($text, $indicator) = @_;
  if ($indicator eq "-") { $text =~ s/\n+\z//; return $text; }
  if ($indicator eq "+") { return $text eq "" ? "" : $text . "\n"; }
  $text =~ s/\n+\z//;
  return $text eq "" ? "" : $text . "\n";
}

sub decode_block {
  my ($lines, $style, $indicator) = @_;
  my $base;
  for my $line (@$lines) {
    next unless $line =~ /\S/;
    $line =~ /^( *)/;
    $base = length($1);
    last;
  }
  $base = 0 unless defined $base;
  my @stripped;
  for my $line (@$lines) {
    if ($line !~ /\S/) { push @stripped, ""; next; }
    push @stripped, substr($line, $base);
  }
  my $text = $style eq "|" ? join("\n", @stripped) : fold_lines(@stripped);
  return chomp_block($text, $indicator);
}

my $first = <STDIN>;
exit 0 unless defined $first;
chomp $first;
my @rest = <STDIN>;
chomp @rest;
$first =~ s/^\s+//;
$first =~ s/\s+$//;
my $text;
if ($first =~ /^\x27/) { $text = decode_single($first); }
elsif ($first =~ /^"/) { $text = decode_double($first); }
elsif ($first =~ /^([|>])([-+]?)$/) { $text = decode_block(\@rest, $1, $2); }
else { $text = $first; }
print $text;
'
}

# Encode decoded text as one TOML basic-string body: no raw newline survives, so
# it can sit inside a single-line `key = "..."` pair. Backslash, quote, and every
# control character are escaped; other bytes pass through unchanged.
escape_toml_inline_string() {
  perl -e '
use strict;
use warnings;
local $/;
my $text = <STDIN>;
$text = "" unless defined $text;
my $out = "";
for my $ch (split //, $text) {
  my $code = ord($ch);
  if ($ch eq "\\") { $out .= "\\\\"; }
  elsif ($ch eq "\"") { $out .= "\\\""; }
  elsif ($ch eq "\n") { $out .= "\\n"; }
  elsif ($ch eq "\t") { $out .= "\\t"; }
  elsif ($ch eq "\r") { $out .= "\\r"; }
  elsif ($code == 8) { $out .= "\\b"; }
  elsif ($code == 12) { $out .= "\\f"; }
  elsif ($code < 0x20 || $code == 0x7f) { $out .= sprintf("\\u%04X", $code); }
  else { $out .= $ch; }
}
print $out;
'
}

# Print a source description entry as written: the key line carrying the raw
# first line (quotes and block-scalar header included), then the entry's blank
# and indented continuation lines unchanged. Takes the entry's lines as args.
emit_yaml_description() {
  [[ $# -gt 0 && -n "$1" ]] || return 0
  printf 'description: %s\n' "$1"
  shift
  [[ $# -gt 0 ]] || return 0
  printf '%s\n' "$@"
}

is_model_inherit_value() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  if [[ "$value" == \"*\" && "$value" == *\" ]]; then
    value="${value#\"}"
    value="${value%\"}"
  elif [[ "$value" == \'*\' && "$value" == *\' ]]; then
    value="${value#\'}"
    value="${value%\'}"
  fi
  [[ "$value" == "inherit" ]]
}

# ---------------------------------------------------------------------------
# Generate a .toml agent for Codex CLI from a vendor-rewritten .md agent
# ---------------------------------------------------------------------------
generate_toml_agent() {
  local source="$1"
  local dest="$2"
  local target_id="$3"
  local artifact_type="$4"

  if [[ ! -f "$source" ]]; then
    err "missing" "source not found: $source"
    return 1
  fi

  # Rewrite vendor-prefixed frontmatter to a temp file first (quiet mode
  # suppresses logging and dry-run short-circuit so the file is always written)
  local tmp_rewritten
  tmp_rewritten="$(mktemp)"
  rewrite_agent_frontmatter "$source" "$tmp_rewritten" "$target_id" true

  local name="" model="" model_reasoning_effort="" readonly="" body=""
  local in_frontmatter=false frontmatter_done=false in_body=false
  # A description entry spans its key line and, for a block scalar, the blank
  # and indented continuation lines after it. Keep every line so the decoder
  # can apply the same folding and chomping the source declares.
  local -a description_lines=()
  local capture_description=false

  while IFS= read -r line; do
    if ! $frontmatter_done && [[ "$line" == "---" ]]; then
      if $in_frontmatter; then
        in_frontmatter=false
        frontmatter_done=true
      else
        in_frontmatter=true
      fi
      continue
    fi

    if $in_frontmatter; then
      if $capture_description; then
        if [[ -z "$line" || "$line" == [[:space:]]* ]]; then
          description_lines+=("$line")
          continue
        fi
        capture_description=false
      fi
      if [[ "$line" =~ ^name:[[:space:]]*(.+) ]]; then
        name="${BASH_REMATCH[1]}"
      elif [[ "$line" =~ ^description:[[:space:]]*(.*)$ ]]; then
        description_lines=("${BASH_REMATCH[1]}")
        capture_description=true
      elif [[ "$line" =~ ^model:[[:space:]]*(.+) ]]; then
        model="${BASH_REMATCH[1]}"
      elif [[ "$line" =~ ^model_reasoning_effort:[[:space:]]*(.+) ]]; then
        model_reasoning_effort="${BASH_REMATCH[1]}"
      elif [[ "$line" =~ ^readonly:[[:space:]]*(.+) ]]; then
        readonly="${BASH_REMATCH[1]}"
      fi
      continue
    fi

    if $frontmatter_done; then
      if ! $in_body && [[ -z "$line" ]]; then continue; fi
      in_body=true
      body+="${line}"$'\n'
    fi
  done < "$tmp_rewritten"

  rm -f "$tmp_rewritten"
  body="${body%$'\n'}"

  # Decode the YAML scalar and encode it as a TOML basic-string body in one
  # pipeline, so no decoded byte passes through a Bash variable. A `\0` escape
  # decodes to a NUL, which a variable cannot hold, while the encoder renders it
  # as `\u0000`. The escaped body carries no raw newline, so command
  # substitution keeps every trailing `\n` a `|+` or `>+` description keeps.
  local description_escaped=""
  if [[ ${#description_lines[@]} -gt 0 ]]; then
    description_escaped="$(
      printf '%s\n' "${description_lines[@]}" \
        | decode_yaml_scalar \
        | escape_toml_inline_string || exit 1
    )"
  fi

  if $DRY_RUN; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    info "would-gen" "$dest (.toml agent)"
    return 0
  fi

  if [[ -L "$dest" || -f "$dest" ]]; then rm "$dest"; fi

  {
    [[ -n "$name" ]] && printf 'name = "%s"\n' "$(escape_toml_basic_string "$name")"
    [[ -n "$description_escaped" ]] && printf 'description = "%s"\n' "$description_escaped"
    if [[ -n "$model" ]] && ! is_model_inherit_value "$model"; then
      printf 'model = "%s"\n' "$(escape_toml_basic_string "$model")"
    fi
    [[ -n "$model_reasoning_effort" ]] && printf 'model_reasoning_effort = "%s"\n' "$(escape_toml_basic_string "$model_reasoning_effort")"
    if [[ "$readonly" == "true" ]]; then
      printf 'sandbox_mode = "read-only"\n'
    fi
    printf 'developer_instructions = """\n%s\n"""\n' "$(escape_toml_basic_string "$body")"
  } > "$dest"

  ok "generated" "$dest (.toml agent)"
  SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
  append_deployed_artifact_log "$dest" "$target_id" "$artifact_type" "$source"
}

# ---------------------------------------------------------------------------
# Generate an Antigravity agent from a vendor-rewritten .md agent.
#
# Antigravity uses markdown agents with its own frontmatter schema and native
# tool vocabulary. Emit only documented Antigravity keys so source-maintenance
# keys never become runtime options on a loader whose unknown-field tolerance is
# still unverified.
# ---------------------------------------------------------------------------
map_antigravity_tool_name() {
  case "$1" in
    Read)      printf 'view_file' ;;
    Grep)      printf 'grep_search' ;;
    Bash)      printf 'run_command' ;;
    *) return 1 ;;
  esac
}

generate_antigravity_agent() {
  local source="$1" dest="$2" target_id="$3" artifact_type="$4"

  if [[ ! -f "$source" ]]; then
    err "missing" "source not found: $source"
    return 1
  fi

  # Resolve vendor prefixes first (quiet mode always writes the temp file)
  local tmp_rewritten
  tmp_rewritten="$(mktemp)"
  rewrite_agent_frontmatter "$source" "$tmp_rewritten" "$target_id" true

  local in_frontmatter=false frontmatter_done=false in_body=false skip_block=false
  local line key value body=""
  local name="" model="" readonly="" tools=""
  local -a description_lines=()
  local capture_description=false

  while IFS= read -r line || [[ -n "$line" ]]; do
    if ! $frontmatter_done && [[ "$line" == "---" ]]; then
      if $in_frontmatter; then
        in_frontmatter=false
        frontmatter_done=true
      else
        in_frontmatter=true
      fi
      continue
    fi

    if $in_frontmatter; then
      if $skip_block; then
        if [[ -z "$line" || "$line" == [[:space:]]* ]]; then
          if $capture_description; then
            description_lines+=("$line")
          fi
          continue
        fi
        skip_block=false
        capture_description=false
      fi

      if [[ "$line" =~ ^([A-Za-z0-9_-]+):[[:space:]]*(.*)$ ]]; then
        key="${BASH_REMATCH[1]}"
        value="${BASH_REMATCH[2]}"
        case "$key" in
          name) [[ -z "$name" ]] && name="$value" ;;
          description)
            if [[ ${#description_lines[@]} -eq 0 ]]; then
              description_lines=("$value")
              capture_description=true
            fi
            ;;
          model) [[ -z "$model" ]] && model="$value" ;;
          readonly) [[ -z "$readonly" ]] && readonly="$value" ;;
          tools) [[ -z "$tools" ]] && tools="$value" ;;
        esac
        skip_block=true
        continue
      fi

      continue
    fi

    if $frontmatter_done; then
      if ! $in_body && [[ -z "$line" ]]; then continue; fi
      in_body=true
      body+="${line}"$'\n'
    fi
  done < "$tmp_rewritten"

  rm -f "$tmp_rewritten"
  body="${body%$'\n'}"

  local mapped_tools=() raw_tools=() tool slug
  if [[ -n "$tools" ]]; then
    IFS=',' read -ra raw_tools <<< "$tools"
    for tool in "${raw_tools[@]}"; do
      tool="${tool#"${tool%%[![:space:]]*}"}"
      tool="${tool%"${tool##*[![:space:]]}"}"
      [[ -z "$tool" ]] && continue
      if slug="$(map_antigravity_tool_name "$tool")"; then
        mapped_tools+=("$slug")
      else
        warn "antigravity-agent" "dropped tool for ${dest##*/}: no Antigravity mapping for '${tool}'"
      fi
    done
  fi

  if $DRY_RUN; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    info "would-gen" "$dest (antigravity agent)"
    return 0
  fi

  if [[ -L "$dest" || -f "$dest" ]]; then rm "$dest"; fi

  {
    printf '%s\n' '---'
    [[ -n "$name" ]] && printf 'name: %s\n' "$name"
    if [[ ${#description_lines[@]} -gt 0 ]]; then
      emit_yaml_description "${description_lines[@]}"
    fi
    if [[ ${#mapped_tools[@]} -gt 0 ]]; then
      local joined
      joined="$(printf '%s, ' "${mapped_tools[@]}")"
      printf 'tools: [%s]\n' "${joined%, }"
    fi
    if [[ -n "$model" ]] && ! is_model_inherit_value "$model"; then
      printf 'model: %s\n' "$model"
    fi
    if [[ "$readonly" == "true" && ",${tools// /}," != *",Bash,"* ]]; then
      printf '%s\n' 'commandExecutionPolicy: off'
    else
      printf '%s\n' 'commandExecutionPolicy: sandbox'
    fi
    printf '%s\n' 'mainAgent: false'
    printf '%s\n\n' '---'
    printf '%s\n' "$body"
  } > "$dest"

  ok "generated" "$dest (antigravity agent)"
  SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
  append_deployed_artifact_log "$dest" "$target_id" "$artifact_type" "$source"
}

# ---------------------------------------------------------------------------
# Generate an OpenCode agent from a vendor-rewritten .md agent
#
# This bridge emits only native V2 schema keys and drops repo-maintenance
# fields such as version, background, effort, model_reasoning_effort, and name.
#
# OpenCode V2 reads an agent file as one format, decided by its keys: a file
# carrying any of `permissions`, `request`, `system`, or `disabled` is read as
# V2 and its V1 fields are ignored with a warning; a file carrying only V1
# fields is still translated from V1. Both paths resolve the same read-only
# policy today, but V1 frontmatter is deprecated, so the bridge writes V2.
#
# Two consequences follow from emitting V2 keys. `temperature` is a V1 field
# with no V2 behaviour, so it is dropped rather than emitted into a file that
# would then discard it; V2 preserves the value but does not send it with model
# requests, and per-agent sampling belongs on a model variant instead. `name`
# is dropped because a V2 agent's id comes from its filename, and the deployed
# filename already carries the agent name.
#
# Read-only maps to a `permissions` rule list, because V2 replaced the V1
# `permission` object with ordered rules. `edit` gates `edit`, `write`, and
# `patch` alike, and `shell` replaced V1's `bash`. Agent rules are appended
# after global rules and the last match wins, so these deny entries override a
# broader allow. Both branches emit an explicit rule for every action the
# agent calls, because an unmatched action now falls to V2's no-match default
# of `ask`, where V1's absent `permission` object meant unrestricted, and a
# spawned agent has nobody to answer the prompt. A read-only agent allows
# `read`, `glob`, and `grep`, denies `edit`, `execute`, `subagent`, `skill`,
# `webfetch`, `websearch`, and `experimental_image_generate`, and allows
# `shell` only when the source allowlist carries `Bash`; a writer
# agent allows `read`, `glob`, `grep`, `edit`, `shell`, `skill`, and `subagent`
# unless its source carries `delegation: deny`, which keeps `read`, `glob`,
# `grep`, `edit`, and `shell` allowed while denying `execute`, `subagent`, and
# `skill`. Denying `execute` keeps both restricted roles out of Code Mode and
# the MCP, browser, session, and network tools reachable only through it.
# See opencode.ai/v2/docs/agents and /v2/docs/permissions.
# ---------------------------------------------------------------------------
generate_opencode_agent() {
  local source="$1" dest="$2" target_id="$3" artifact_type="$4"

  if [[ ! -f "$source" ]]; then
    err "missing" "source not found: $source"
    return 1
  fi

  # Resolve vendor prefixes first (quiet mode always writes the temp file).
  local tmp_rewritten
  tmp_rewritten="$(mktemp)"
  rewrite_agent_frontmatter "$source" "$tmp_rewritten" "$target_id" true

  local in_frontmatter=false frontmatter_done=false in_body=false
  local skip_block=false body="" line key value action
  local model="" mode="" readonly="" delegation="" tools=""
  local -a description_lines=()
  local capture_description=false

  while IFS= read -r line || [[ -n "$line" ]]; do
    if ! $frontmatter_done && [[ "$line" == "---" ]]; then
      if $in_frontmatter; then
        in_frontmatter=false
        frontmatter_done=true
      else
        in_frontmatter=true
      fi
      continue
    fi

    if $in_frontmatter; then
      if $skip_block; then
        if [[ -z "$line" || "$line" == [[:space:]]* ]]; then
          if $capture_description; then
            description_lines+=("$line")
          fi
          continue
        fi
        skip_block=false
        capture_description=false
      fi

      if [[ "$line" =~ ^([A-Za-z0-9_-]+):[[:space:]]*(.*)$ ]]; then
        key="${BASH_REMATCH[1]}"
        value="${BASH_REMATCH[2]}"
        case "$key" in
          description)
            if [[ ${#description_lines[@]} -eq 0 ]]; then
              description_lines=("$value")
              capture_description=true
            fi
            ;;
          model) [[ -z "$model" ]] && model="$value" ;;
          mode) [[ -z "$mode" ]] && mode="$value" ;;
          readonly) [[ -z "$readonly" ]] && readonly="$value" ;;
          delegation) [[ -z "$delegation" ]] && delegation="$value" ;;
          tools) [[ -z "$tools" ]] && tools="$value" ;;
        esac
        skip_block=true
      fi
      continue
    fi

    if $frontmatter_done; then
      if ! $in_body && [[ -z "$line" ]]; then continue; fi
      in_body=true
      body+="${line}"$'\n'
    fi
  done < "$tmp_rewritten"

  rm -f "$tmp_rewritten"
  body="${body%$'\n'}"

  if $DRY_RUN; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    info "would-gen" "$dest (opencode agent)"
    return 0
  fi

  if [[ -L "$dest" || -f "$dest" ]]; then rm "$dest"; fi

  {
    printf '%s\n' '---'
    printf 'mode: %s\n' "${mode:-subagent}"
    if [[ ${#description_lines[@]} -gt 0 ]]; then
      emit_yaml_description "${description_lines[@]}"
    fi
    if [[ -n "$model" ]] && ! is_model_inherit_value "$model"; then
      printf 'model: %s\n' "$model"
    fi
    if [[ "$readonly" == "true" ]]; then
      printf '%s\n' 'permissions:'
      printf '%s\n' '  - action: edit'
      printf '%s\n' '    resource: "*"'
      printf '%s\n' '    effect: deny'
      for action in read glob grep; do
        printf '  - action: %s\n' "$action"
        printf '%s\n' '    resource: "*"'
        printf '%s\n' '    effect: allow'
      done
      printf '%s\n' '  - action: shell'
      printf '%s\n' '    resource: "*"'
      if [[ ",${tools// /}," == *",Bash,"* ]]; then
        printf '%s\n' '    effect: allow'
      else
        printf '%s\n' '    effect: deny'
      fi
      for action in subagent skill execute webfetch websearch experimental_image_generate; do
        printf '  - action: %s\n' "$action"
        printf '%s\n' '    resource: "*"'
        printf '%s\n' '    effect: deny'
      done
    else
      printf '%s\n' 'permissions:'
      if [[ "$delegation" == "deny" ]]; then
        for action in read glob grep edit shell; do
          printf '  - action: %s\n' "$action"
          printf '%s\n' '    resource: "*"'
          printf '%s\n' '    effect: allow'
        done
        for action in skill subagent execute; do
          printf '  - action: %s\n' "$action"
          printf '%s\n' '    resource: "*"'
          printf '%s\n' '    effect: deny'
        done
      else
        for action in read glob grep edit shell skill subagent; do
          printf '  - action: %s\n' "$action"
          printf '%s\n' '    resource: "*"'
          printf '%s\n' '    effect: allow'
        done
      fi
    fi
    printf '%s\n\n' '---'
    printf '%s\n' "$body"
  } > "$dest"

  ok "generated" "$dest (opencode agent)"
  SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
  append_deployed_artifact_log "$dest" "$target_id" "$artifact_type" "$source"
}

# ---------------------------------------------------------------------------
# Generate a Cursor always-apply .mdc rule from a Claude output-style source.
#
# Cursor appends rules and has no keep-coding-instructions flag. Strip the
# Claude frontmatter, emit alwaysApply: true, and rewrite <engineering_behavior>
# so the wording rules govern prose surfaces, coding stays with Cursor defaults,
# and the harness only appends.
# ---------------------------------------------------------------------------
generate_cursor_style_rule() {
  local source="$1"
  local dest="$2"
  local target_id="$3"
  local artifact_type="$4"

  if [[ ! -f "$source" ]]; then
    err "missing" "source not found: $source"
    return 1
  fi

  local -a description_lines=()
  local capture_description=false
  local in_frontmatter=false frontmatter_done=false
  local body=""
  local line=""

  while IFS= read -r line || [[ -n "$line" ]]; do
    if ! $frontmatter_done && [[ "$line" == "---" ]]; then
      if $in_frontmatter; then
        in_frontmatter=false
        frontmatter_done=true
      else
        in_frontmatter=true
      fi
      continue
    fi

    if $in_frontmatter; then
      if $capture_description; then
        if [[ -z "$line" || "$line" == [[:space:]]* ]]; then
          description_lines+=("$line")
          continue
        fi
        capture_description=false
      fi
      if [[ "$line" =~ ^description:[[:space:]]*(.*)$ ]]; then
        description_lines=("${BASH_REMATCH[1]}")
        capture_description=true
      fi
      continue
    fi

    body+="${line}"$'\n'
  done < "$source"

  body="${body%$'\n'}"

  local cursor_engineering
  cursor_engineering='<engineering_behavior>The wording rules govern the named prose surfaces. Coding and tool-use behaviour stay with Cursor'\''s defaults. This harness only appends.</engineering_behavior>'

  if [[ "$body" == *"<engineering_behavior>"* ]]; then
    body="$(
      ENGINEERING_BEHAVIOR="$cursor_engineering" perl -0pe \
        's/<engineering_behavior>.*?<\/engineering_behavior>/$ENV{ENGINEERING_BEHAVIOR}/s' \
        <<< "$body"
    )"
  else
    err "missing" "source has no <engineering_behavior>: $source"
    return 1
  fi

  if $DRY_RUN; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    info "would-gen" "$dest (cursor style rule)"
    return 0
  fi

  if [[ -L "$dest" || -f "$dest" ]]; then rm "$dest"; fi

  {
    printf '%s\n' '---'
    if [[ ${#description_lines[@]} -gt 0 ]]; then
      emit_yaml_description "${description_lines[@]}"
    fi
    printf '%s\n' 'alwaysApply: true'
    printf '%s\n\n' '---'
    printf '%s\n' "$body"
  } > "$dest"

  ok "generated" "$dest (cursor style rule)"
  SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
  append_deployed_artifact_log "$dest" "$target_id" "$artifact_type" "$source"
}

# Antigravity truncates any single rule file larger than this, measured after
# @[label](path) includes expand.
ANTIGRAVITY_STYLE_MAX_BYTES=24000

# ---------------------------------------------------------------------------
# Generate an Antigravity always-on rule from a Claude output-style source.
#
# Antigravity reads rules from a rules/ directory at each scope and requires
# frontmatter on every file there: a rule file with missing frontmatter or an
# unrecognised trigger is silently discarded. Strip the Claude frontmatter,
# emit trigger: always_on, and rewrite <engineering_behavior> so the wording
# rules govern prose surfaces, coding stays with Antigravity defaults, and the
# harness only appends. Refuse to write a file over the per-file byte cap,
# because Antigravity would truncate it, and report the generated size because
# the file also competes for the shared always_on token budget.
# ---------------------------------------------------------------------------
generate_antigravity_style_rule() {
  local source="$1"
  local dest="$2"
  local target_id="$3"
  local artifact_type="$4"

  if [[ ! -f "$source" ]]; then
    err "missing" "source not found: $source"
    return 1
  fi

  local -a description_lines=()
  local capture_description=false
  local in_frontmatter=false frontmatter_done=false
  local body=""
  local line=""

  while IFS= read -r line || [[ -n "$line" ]]; do
    if ! $frontmatter_done && [[ "$line" == "---" ]]; then
      if $in_frontmatter; then
        in_frontmatter=false
        frontmatter_done=true
      else
        in_frontmatter=true
      fi
      continue
    fi

    if $in_frontmatter; then
      if $capture_description; then
        if [[ -z "$line" || "$line" == [[:space:]]* ]]; then
          description_lines+=("$line")
          continue
        fi
        capture_description=false
      fi
      if [[ "$line" =~ ^description:[[:space:]]*(.*)$ ]]; then
        description_lines=("${BASH_REMATCH[1]}")
        capture_description=true
      fi
      continue
    fi

    body+="${line}"$'\n'
  done < "$source"

  body="${body%$'\n'}"

  local antigravity_engineering
  antigravity_engineering='<engineering_behavior>The wording rules govern the named prose surfaces. Coding and tool-use behaviour stay with Antigravity'\''s defaults. This harness only appends.</engineering_behavior>'

  if [[ "$body" == *"<engineering_behavior>"* ]]; then
    body="$(
      ENGINEERING_BEHAVIOR="$antigravity_engineering" perl -0pe \
        's/<engineering_behavior>.*?<\/engineering_behavior>/$ENV{ENGINEERING_BEHAVIOR}/s' \
        <<< "$body"
    )"
  else
    err "missing" "source has no <engineering_behavior>: $source"
    return 1
  fi

  local content=""
  content+="---"$'\n'
  if [[ ${#description_lines[@]} -gt 0 ]]; then
    # The trailing sentinel keeps emit_yaml_description's final newlines, which
    # command substitution would strip, so a folded description stays byte-true.
    local description_block
    description_block="$(emit_yaml_description "${description_lines[@]}"; printf x)"
    content+="${description_block%x}"
  fi
  content+="trigger: always_on"$'\n'
  content+="---"$'\n\n'
  content+="${body}"

  # Measure the bytes the write below puts on disk, trailing newline included,
  # so the cap bounds the file Antigravity reads rather than the string alone.
  local content_bytes
  content_bytes="$(printf '%s\n' "$content" | wc -c | tr -d '[:space:]')"

  if [[ "$content_bytes" -gt "$ANTIGRAVITY_STYLE_MAX_BYTES" ]]; then
    err "too-large" "antigravity rule is ${content_bytes} bytes, over the ${ANTIGRAVITY_STYLE_MAX_BYTES}-byte per-file cap: $dest"
    return 1
  fi

  if $DRY_RUN; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    info "would-gen" "$dest (antigravity style rule, ${content_bytes} bytes)"
    return 0
  fi

  if [[ -L "$dest" || -f "$dest" ]]; then rm "$dest"; fi

  printf '%s\n' "$content" > "$dest"

  ok "generated" "$dest (antigravity style rule, ${content_bytes} bytes; cap ${ANTIGRAVITY_STYLE_MAX_BYTES})"
  SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
  append_deployed_artifact_log "$dest" "$target_id" "$artifact_type" "$source"
}

# ---------------------------------------------------------------------------
# Generate a VS Code Copilot instructions file from a Claude output-style source.
#
# Copilot in VS Code reads *.instructions.md files and appends them to the
# instructions it already has, so the style competes with default guidance
# rather than displacing it. Strip the Claude frontmatter and rewrite
# <engineering_behavior> so the wording rules govern prose surfaces, coding
# stays with Copilot's defaults, and the harness only appends.
#
# The user-profile root (~/.copilot/instructions) takes the body alone. The
# project root (<project>/.github/instructions) takes the same body under
# frontmatter carrying applyTo: "**", so the rule is always-on rather than
# pattern-limited. The scope argument selects the form.
#
# VS Code documents automatic activation only for a file carrying applyTo, so the
# project form's activation is documented while the frontmatter-free user-profile
# form's is inferred from ~/.copilot/copilot-instructions.md. That inference is
# recorded as a verification gap in deployment/README.md and the wiki rather than
# asserted; adding applyTo here would close it only if the user-profile root
# honours the same matcher, which no page states.
# ---------------------------------------------------------------------------
generate_vscode_style_rule() {
  local source="$1"
  local dest="$2"
  local target_id="$3"
  local artifact_type="$4"
  local scope="$5"

  if [[ ! -f "$source" ]]; then
    err "missing" "source not found: $source"
    return 1
  fi

  local -a description_lines=()
  local capture_description=false
  local in_frontmatter=false frontmatter_done=false
  local body=""
  local line=""

  while IFS= read -r line || [[ -n "$line" ]]; do
    if ! $frontmatter_done && [[ "$line" == "---" ]]; then
      if $in_frontmatter; then
        in_frontmatter=false
        frontmatter_done=true
      else
        in_frontmatter=true
      fi
      continue
    fi

    if $in_frontmatter; then
      if $capture_description; then
        if [[ -z "$line" || "$line" == [[:space:]]* ]]; then
          description_lines+=("$line")
          continue
        fi
        capture_description=false
      fi
      if [[ "$line" =~ ^description:[[:space:]]*(.*)$ ]]; then
        description_lines=("${BASH_REMATCH[1]}")
        capture_description=true
      fi
      continue
    fi

    body+="${line}"$'\n'
  done < "$source"

  body="${body%$'\n'}"

  local vscode_engineering
  vscode_engineering='<engineering_behavior>The wording rules govern the named prose surfaces. Coding and tool-use behaviour stay with Copilot'\''s defaults. This harness only appends.</engineering_behavior>'

  if [[ "$body" == *"<engineering_behavior>"* ]]; then
    body="$(
      ENGINEERING_BEHAVIOR="$vscode_engineering" perl -0pe \
        's/<engineering_behavior>.*?<\/engineering_behavior>/$ENV{ENGINEERING_BEHAVIOR}/s' \
        <<< "$body"
    )"
  else
    err "missing" "source has no <engineering_behavior>: $source"
    return 1
  fi

  if $DRY_RUN; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    info "would-gen" "$dest (vscode instructions file)"
    return 0
  fi

  if [[ -L "$dest" || -f "$dest" ]]; then rm "$dest"; fi

  if [[ "$scope" == "project" ]]; then
    {
      printf '%s\n' '---'
      if [[ ${#description_lines[@]} -gt 0 ]]; then
        emit_yaml_description "${description_lines[@]}"
      fi
      printf '%s\n' 'applyTo: "**"'
      printf '%s\n\n' '---'
      printf '%s\n' "$body"
    } > "$dest"
  else
    printf '%s\n' "$body" > "$dest"
  fi

  ok "generated" "$dest (vscode instructions file)"
  SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
  append_deployed_artifact_log "$dest" "$target_id" "$artifact_type" "$source"
}

# ---------------------------------------------------------------------------
# Generate an OpenCode instructions style file from a Claude output-style source.
#
# OpenCode's instructions array appends each listed file's prose to the prompt
# tail, so the style competes with OpenCode's base prompt rather than
# displacing it. Strip the Claude frontmatter, emit the body alone, and rewrite
# <engineering_behavior> so the wording rules govern prose surfaces, coding
# stays with OpenCode's defaults, and the harness only appends.
# ---------------------------------------------------------------------------
generate_opencode_style_file() {
  local source="$1"
  local dest="$2"
  local target_id="$3"
  local artifact_type="$4"

  if [[ ! -f "$source" ]]; then
    err "missing" "source not found: $source"
    return 1
  fi

  local in_frontmatter=false frontmatter_done=false
  local body=""
  local line=""

  while IFS= read -r line || [[ -n "$line" ]]; do
    if ! $frontmatter_done && [[ "$line" == "---" ]]; then
      if $in_frontmatter; then
        in_frontmatter=false
        frontmatter_done=true
      else
        in_frontmatter=true
      fi
      continue
    fi

    if $in_frontmatter; then
      continue
    fi

    body+="${line}"$'\n'
  done < "$source"

  body="${body%$'\n'}"

  local opencode_engineering
  opencode_engineering='<engineering_behavior>The wording rules govern the named prose surfaces. Coding and tool-use behaviour stay with OpenCode'\''s defaults. This harness only appends.</engineering_behavior>'

  if [[ "$body" == *"<engineering_behavior>"* ]]; then
    body="$(
      ENGINEERING_BEHAVIOR="$opencode_engineering" perl -0pe \
        's/<engineering_behavior>.*?<\/engineering_behavior>/$ENV{ENGINEERING_BEHAVIOR}/s' \
        <<< "$body"
    )"
  else
    err "missing" "source has no <engineering_behavior>: $source"
    return 1
  fi

  if $DRY_RUN; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    info "would-gen" "$dest (opencode style file)"
    return 0
  fi

  if [[ -L "$dest" || -f "$dest" ]]; then rm "$dest"; fi

  printf '%s\n' "$body" > "$dest"

  ok "generated" "$dest (opencode style file)"
  SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
  append_deployed_artifact_log "$dest" "$target_id" "$artifact_type" "$source"
}

# ---------------------------------------------------------------------------
# TOML-aware edit of one top-level key.
#
# Codex's user configuration is TOML, so the JSON merge helpers cannot carry
# model_instructions_file: a JSON round-trip would drop every comment and
# reorder the file. Python 3's tomllib reads the document and validates every
# edit, and a line-level write replaces or inserts the one assignment so every
# other key, table, and comment stays in place. A document that does not parse,
# or an edit that would not parse, is rejected without writing.
#
# Modes: get prints the key as compact JSON or @absent; set writes a string
# value from a JSON-encoded argument; strip removes the key.
# ---------------------------------------------------------------------------
toml_python_available() {
  command -v python3 >/dev/null 2>&1 || return 1
  python3 -c 'import tomllib' >/dev/null 2>&1
}

toml_edit_python() {
  python3 - "$@" <<'PY'
import json, os, re, sys, tempfile
try:
    import tomllib
except ImportError:
    sys.exit(2)

mode = sys.argv[1]
path = sys.argv[2]
key = sys.argv[3]
value_json = sys.argv[4] if len(sys.argv) > 4 else None

def read_text():
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return handle.read()
    except FileNotFoundError:
        return ""

def parse(text):
    return tomllib.loads(text) if text.strip() else {}

text = read_text()
try:
    data = parse(text)
except Exception as error:
    print(f"{path} is not valid TOML: {error}", file=sys.stderr)
    sys.exit(4)

if mode == "get":
    if key in data:
        print(json.dumps(data[key]))
    else:
        print("@absent")
    sys.exit(0)

if mode not in ("set", "strip"):
    sys.exit(6)

lines = text.splitlines(keepends=True)
table_start = None
for index, line in enumerate(lines):
    if re.match(r"^\s*\[", line):
        table_start = index
        break
limit = table_start if table_start is not None else len(lines)
key_re = re.compile(r"^\s*" + re.escape(key) + r"\s*=")
found = None
for index in range(limit):
    if key_re.match(lines[index]):
        found = index
        break

if mode == "strip":
    if found is None:
        sys.exit(0)
    del lines[found]
else:
    value = json.loads(value_json)
    if not isinstance(value, str):
        print("only a string value is supported", file=sys.stderr)
        sys.exit(5)
    assignment = f"{key} = {json.dumps(value)}\n"
    if found is not None:
        lines[found] = assignment
    else:
        insert_at = table_start if table_start is not None else len(lines)
        block = [assignment]
        if insert_at == 0 or lines[insert_at - 1].strip() != "":
            block.append("\n")
        lines[insert_at:insert_at] = block

result = "".join(lines)
try:
    updated = parse(result)
except Exception as error:
    print(f"edited {path} would not parse as TOML: {error}", file=sys.stderr)
    sys.exit(5)
if mode == "set" and updated.get(key) != value:
    print(f"edited {path} did not set {key}", file=sys.stderr)
    sys.exit(5)
if mode == "strip" and key in updated:
    print(f"edited {path} still carries {key}", file=sys.stderr)
    sys.exit(5)

directory = os.path.dirname(os.path.abspath(path))
os.makedirs(directory, exist_ok=True)
handle = tempfile.NamedTemporaryFile(
    "w", encoding="utf-8", dir=directory, prefix=".toml-", delete=False
)
try:
    handle.write(result)
    handle.close()
    os.replace(handle.name, path)
except Exception:
    try:
        os.unlink(handle.name)
    except OSError:
        pass
    raise
sys.exit(0)
PY
}

toml_get_key() {
  toml_edit_python get "$1" "$2"
}

toml_set_key() {
  toml_edit_python set "$1" "$2" "$3"
}

toml_strip_key() {
  toml_edit_python strip "$1" "$2"
}

restore_toml_key() {
  local target="$1"
  local key="$2"
  local prior_value="$3"

  if [[ "$prior_value" == "@absent" ]]; then
    toml_strip_key "$target" "$key"
    return $?
  fi

  toml_set_key "$target" "$key" "$prior_value"
}

# Merge a top-level TOML string key into a Codex configuration file.
# The prior value, or @absent, is recorded on the first write and reused on a
# later deploy, so uninstall restores what the user had before this deploy.
merge_toml_key() {
  local source="$1"
  local target="$2"
  local key="$3"
  local value="$4"
  local target_id="$5"
  local artifact_type="$6"
  local log_path="${target}[${key}]"

  if $DRY_RUN; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    info "would-merge" "${target} <- ${key} = \"${value}\""
    return 0
  fi

  if ! toml_python_available; then
    warn "skip" "Python 3 with tomllib is unavailable; ${key} not merged into ${target}"
    return 0
  fi

  local prior_value=""
  if prior_value="$(lookup_logged_prior "$log_path")"; then
    :
  else
    if ! prior_value="$(toml_get_key "$target" "$key" 2>/dev/null)"; then
      err "failed" "cannot read ${key} from ${target}; no key written"
      return 0
    fi
  fi

  local value_json
  value_json="$(jq -cn --arg v "$value" '$v')"
  if ! toml_set_key "$target" "$key" "$value_json"; then
    err "failed" "${key} not merged into ${target}; the file was left unchanged"
    return 0
  fi

  ok "merged" "${target} <- ${key}"
  SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
  append_deployed_artifact_log "$log_path" "$target_id" "$artifact_type" "$source" "$prior_value"
}

# ---------------------------------------------------------------------------
# Codex style target.
#
# Codex carries one whole-prompt instructions slot, so the style has to displace
# the built-in personality and formatting guidance rather than append to it. The
# deploy re-derives the configured model's base instructions from the installed
# binary on every run, substitutes the style-owned headings in place, removes
# the two headings whose guidance the style reverses, and points
# model_instructions_file at the result.
# ---------------------------------------------------------------------------
find_codex_binary() {
  local candidate

  if [[ -n "${CODEX_BIN:-}" && -x "${CODEX_BIN}" ]]; then
    printf '%s' "${CODEX_BIN}"
    return 0
  fi

  for candidate in \
    "${HOME_DIR}/Applications/ChatGPT.app/${CODEX_BUNDLE_BIN_REL}" \
    "${CODEX_SYSTEM_BUNDLE_ROOT}/ChatGPT.app/${CODEX_BUNDLE_BIN_REL}"; do
    if [[ -x "$candidate" ]]; then
      printf '%s' "$candidate"
      return 0
    fi
  done

  return 1
}

# Read the top-level model key from a Codex config.toml. A key inside a table is
# not the user's selected model, so the scan stops at the first table header.
codex_configured_model() {
  local config_file="$1"
  local model=""

  [[ -f "$config_file" ]] || return 1

  model="$(awk '
    /^[[:space:]]*\[/ { exit }
    /^[[:space:]]*model[[:space:]]*=/ {
      value = $0
      sub(/^[^=]*=[[:space:]]*/, "", value)
      if (value ~ /^"/) {
        sub(/^"/, "", value)
        sub(/".*$/, "", value)
      } else if (value ~ /^\047/) {
        sub(/^\047/, "", value)
        sub(/\047.*$/, "", value)
      } else {
        sub(/[[:space:]]*#.*$/, "", value)
        sub(/[[:space:]]*$/, "", value)
      }
      print value
      exit
    }
  ' "$config_file")"

  [[ -n "$model" ]] || return 1
  printf '%s' "$model"
}

generate_codex_style_file() {
  local source="$1"
  local dest="$2"
  local target_id="$3"
  local artifact_type="$4"

  if [[ ! -f "$source" ]]; then
    err "missing" "source not found: $source"
    return 0
  fi

  local style_name
  style_name="$(basename "$source")"
  style_name="${style_name%.md}"

  local codex_bin=""
  if ! codex_bin="$(find_codex_binary)"; then
    warn "skip" "[$style_name] no Codex binary found (CODEX_BIN, \$HOME/Applications/ChatGPT.app, ${CODEX_SYSTEM_BUNDLE_ROOT}/ChatGPT.app); Codex style skipped"
    return 0
  fi

  local config_file="${CODEX_DIR}/config.toml"
  local model=""
  if ! model="$(codex_configured_model "$config_file")"; then
    warn "skip" "[$style_name] no model key in ${config_file}; Codex style skipped"
    return 0
  fi

  local version=""
  if ! version="$("$codex_bin" --version 2>/dev/null)"; then
    warn "skip" "[$style_name] ${codex_bin} --version failed; Codex style skipped"
    return 0
  fi
  version="${version%"${version##*[![:space:]]}"}"

  local catalog=""
  if ! catalog="$("$codex_bin" debug models 2>/dev/null)"; then
    warn "skip" "[$style_name] ${codex_bin} debug models failed; Codex style skipped"
    return 0
  fi

  local derived=""
  derived="$(printf '%s' "$catalog" | jq -r --arg m "$model" '[.models[]? | select(.slug == $m) | .base_instructions // empty] | .[0] // empty' 2>/dev/null)" || derived=""
  if [[ -z "$derived" ]]; then
    warn "skip" "[$style_name] model '${model}' has no base_instructions in the ${version} catalog; Codex style skipped"
    return 0
  fi

  if ! toml_python_available; then
    warn "skip" "[$style_name] Python 3 with tomllib is unavailable; Codex style skipped"
    return 0
  fi

  if $DRY_RUN; then
    SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
    info "would-gen" "$dest (codex instructions file)"
    merge_toml_key "$DEPLOYMENT_CONF" "$config_file" "model_instructions_file" "$dest" "$target_id" "$artifact_type"
    return 0
  fi

  local derived_file generated
  derived_file="$(mktemp)"
  if ! printf '%s\n' "$derived" > "$derived_file"; then
    rm -f "$derived_file"
    err "failed" "[$style_name] could not stage the derived Codex instructions"
    return 0
  fi

  if ! generated="$(
    perl - "$source" "$derived_file" "$model" "$version" "$style_name" <<'PERL'
use strict;
use warnings;

my ($style_file, $derived_file, $model, $version, $style_name) = @ARGV;

sub slurp {
  my $path = shift;
  open my $handle, '<', $path or die "cannot read $path: $!\n";
  local $/;
  my $text = <$handle>;
  close $handle;
  return defined $text ? $text : '';
}

my $style = slurp($style_file);
$style =~ s/\A---\r?\n.*?\r?\n---\r?\n//s;

my $root = { tag => 'root', children => [] };
my @stack = ($root);
while ($style =~ /\G(?:<([A-Za-z_][A-Za-z0-9_-]*)>|<\/([A-Za-z_][A-Za-z0-9_-]*)>|([^<]+))/gc) {
  my ($open, $close, $text) = ($1, $2, $3);
  if (defined $open) {
    my $node = { tag => $open, children => [] };
    push @{ $stack[-1]{children} }, $node;
    push @stack, $node;
  } elsif (defined $close) {
    pop @stack if @stack > 1;
  } else {
    push @{ $stack[-1]{children} }, { text => $text };
  }
}

sub child {
  my ($node, $tag) = @_;
  return undef unless $node;
  for my $candidate (@{ $node->{children} }) {
    return $candidate if defined $candidate->{tag} && $candidate->{tag} eq $tag;
  }
  return undef;
}

sub element_children {
  my $node = shift;
  return () unless $node;
  return grep { defined $_->{tag} } @{ $node->{children} };
}

sub node_text {
  my $node = shift;
  return '' unless $node;
  my $text = '';
  for my $candidate (@{ $node->{children} }) {
    $text .= defined $candidate->{text} ? $candidate->{text} : node_text($candidate);
  }
  $text =~ s/\A\s+//;
  $text =~ s/\s+\z//;
  return $text;
}

sub lead_in {
  my $node = shift;
  return '' unless $node;
  my $text = '';
  for my $candidate (@{ $node->{children} }) {
    last if defined $candidate->{tag};
    $text .= $candidate->{text} if defined $candidate->{text};
  }
  $text =~ s/\A\s+//;
  $text =~ s/\s+\z//;
  return $text;
}

my $natural = child($root, 'natural_language');
die "style body has no <natural_language> element\n" unless $natural;

my @personality;
push @personality, node_text(child($natural, 'objective'));
my $scope = child($natural, 'scope');
push @personality, node_text(child($scope, 'prose'));
push @personality, node_text(child($scope, 'verbatim_content'));
push @personality, '<engineering_behavior>The wording rules govern prose. Coding, tool-use, and verification behaviour come from the Codex operating sections kept from the derived text.</engineering_behavior>';
for my $candidate (element_children(child($natural, 'focus'))) {
  push @personality, node_text($candidate);
}
for my $candidate (element_children(child($natural, 'keep_the_meaning'))) {
  push @personality, node_text($candidate);
}
push @personality, node_text(child($natural, 'goal_statements'));
for my $candidate (element_children(child($natural, 'policy'))) {
  push @personality, node_text($candidate);
}
@personality = grep { length } @personality;

my @writing;
for my $group (qw(sentence_style paragraphs technical_vocabulary worn_phrasing)) {
  my $node = child($natural, $group);
  my $lead = lead_in($node);
  push @writing, $lead if length $lead;
  for my $candidate (element_children($node)) {
    push @writing, node_text($candidate);
  }
}
@writing = grep { length } @writing;

my @final;
my $contract = child($natural, 'output_contract');
push @final, node_text(child($contract, 'format'));
for my $candidate (element_children(child($contract, 'validations'))) {
  push @final, node_text($candidate);
}
@final = grep { length } @final;

my $derived = slurp($derived_file);
$derived =~ s/\r\n/\n/g;
my @lines = split /\n/, $derived, -1;
pop @lines while @lines && $lines[-1] eq '';

sub heading_level {
  my $line = shift;
  return 0 unless $line =~ /\A(#{1,6})[ \t]+\S/;
  return length $1;
}

sub heading_text {
  my $line = shift;
  return '' unless $line =~ /\A#{1,6}[ \t]+(.*?)[ \t]*\z/;
  return $1;
}

my @heads;
for my $index (0 .. $#lines) {
  my $level = heading_level($lines[$index]);
  push @heads, { index => $index, level => $level, text => heading_text($lines[$index]) } if $level;
}

sub find_head {
  my ($level, $text) = @_;
  for my $head (@heads) {
    return $head if $head->{level} == $level && $head->{text} eq $text;
  }
  return undef;
}

sub next_head_after {
  my ($index, $max_level) = @_;
  for my $head (@heads) {
    next if $head->{index} <= $index;
    return $head->{index} if !defined $max_level || $head->{level} <= $max_level;
  }
  return scalar @lines;
}

my %action;
my @replaced;
my @substitutions = (
  [1, 'Personality', \@personality],
  [2, 'Writing style', \@writing],
  [2, 'Final answer', \@final],
);
my @missing;
for my $spec (@substitutions) {
  my ($level, $text, $body) = @$spec;
  my $head = find_head($level, $text);
  if (!$head) {
    push @missing, ('#' x $level) . ' ' . $text;
    next;
  }
  $action{ $head->{index} } = {
    kind => 'replace',
    end => next_head_after($head->{index}, undef),
    body => $body,
  };
  push @replaced, ('#' x $level) . ' ' . $text;
}
if (@missing) {
  print STDERR "missing style-owned heading(s) " . join(', ', map { "'$_'" } @missing)
    . " in the Codex $version catalog; wrote nothing\n";
  exit 3;
}

my @removals = (
  [2, 'Technical communication'],
  [3, 'Writing PR descriptions'],
);
for my $spec (@removals) {
  my ($level, $text) = @$spec;
  my $head = find_head($level, $text);
  next unless $head;
  $action{ $head->{index} } = {
    kind => 'remove',
    end => next_head_after($head->{index}, $level),
  };
  push @replaced, ('#' x $level) . ' ' . $text;
}

my @untouched;
for my $head (@heads) {
  my $consumed = 0;
  for my $start (keys %action) {
    my $entry = $action{$start};
    if ($head->{index} >= $start && $head->{index} < $entry->{end}) {
      $consumed = 1;
      last;
    }
  }
  next if $consumed;
  push @untouched, ('#' x $head->{level}) . ' ' . $head->{text};
}

my @out;
my $index = 0;
while ($index <= $#lines) {
  if (my $entry = $action{$index}) {
    if ($entry->{kind} eq 'replace') {
      push @out, $lines[$index];
      push @out, '';
      my $first = 1;
      for my $paragraph (@{ $entry->{body} }) {
        push @out, '' unless $first;
        push @out, $paragraph;
        $first = 0;
      }
      push @out, '';
    }
    $index = $entry->{end};
    next;
  }
  push @out, $lines[$index];
  $index++;
}
pop @out while @out && $out[-1] eq '';

print "<!--\n";
print "Generated by ai-modules deployment.sh from the $style_name output style.\n";
print "Model: $model\n";
print "Codex version: $version\n";
print "Replaced headings: " . join(', ', @replaced) . "\n";
print "Untouched headings: " . join(', ', @untouched) . "\n";
print "-->\n\n";
print join("\n", @out), "\n";
PERL
  )"; then
    rm -f "$derived_file"
    err "failed" "[$style_name] Codex style generation failed; no file or key written"
    return 0
  fi
  rm -f "$derived_file"

  ensure_dir "$(dirname "$dest")"
  if [[ -L "$dest" || -f "$dest" ]]; then rm -f "$dest"; fi
  printf '%s\n' "$generated" > "$dest"

  ok "generated" "$dest (codex instructions file)"
  SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
  append_deployed_artifact_log "$dest" "$target_id" "$artifact_type" "$source"

  merge_toml_key "$DEPLOYMENT_CONF" "$config_file" "model_instructions_file" "$dest" "$target_id" "$artifact_type"
}

# ---------------------------------------------------------------------------
# Report a settings file that shadows the outputStyle a run just merged.
#
# Claude resolves outputStyle from three settings files, where local project
# settings outrank checked-in project settings, which in turn outrank the
# user-level file. A divergent value in a file that outranks the merge target
# therefore wins silently, and the run's own merge report would read as success.
# This reports the shadow with the facts an operator needs to clear it.
#
# Args: settings_file deployed_style context
#   context: "project" for the tree a --project-dir run was pointed at,
#            "repo" for this checkout under a --global run.
#
# A file that is absent, unparseable, carries no outputStyle, or already agrees
# stays silent, so the report never claims more than the file it read.
# ---------------------------------------------------------------------------
report_shadowed_output_style() {
  local settings_file="$1"
  local deployed_style="$2"
  local context="$3"

  [[ -f "$settings_file" ]] || return 0

  local shadow_value
  shadow_value="$(jq -r 'if (type == "object") and has("outputStyle") then (.outputStyle | select(type == "string")) else empty end' "$settings_file" 2>/dev/null || true)"
  [[ -n "$shadow_value" ]] || return 0
  [[ "$shadow_value" != "$deployed_style" ]] || return 0

  local frame="this project's local settings shadow the style just deployed"
  if [[ "$context" == "repo" ]]; then
    frame="this deploy's own repository shadows the style it just installed"
  fi

  warn "shadow" "${frame}: ${settings_file} sets outputStyle to '${shadow_value}', which overrides the '${deployed_style}' deployed here; remove the key from that file or select the style through /config, which writes it there and takes effect immediately"
}

# ---------------------------------------------------------------------------
# Install a single artifact into one app target
# ---------------------------------------------------------------------------
install_for_app() {
  local app_id="$1" app_dir="$2" name="$3" type="$4" source_abs="$5" rel_path="$6"
  local replacement_specs=()
  local spec=""

  while IFS= read -r spec; do
    [[ -n "$spec" ]] && replacement_specs+=("$spec")
  done < <(get_matching_replacements "$app_id" "$rel_path")

  case "$type" in
    command)
      case "$app_id" in
        vscode)
          ensure_dir "$VSCODE_PROMPTS_DIR"
          local dest_path="${VSCODE_PROMPTS_DIR}/${name}.prompt.md"
          copy_path_with_replacements "$source_abs" "$dest_path" "$app_id" "$type" ${replacement_specs[@]+"${replacement_specs[@]}"}
          ;;
        antigravity)
          info "skip" "[$name] Antigravity command workflow deployment is not supported"
          ;;
        codex)
          local dest_dir="${app_dir}/prompts"
          ensure_dir "$dest_dir"
          local dest_path="${dest_dir}/${name}.md"
          copy_path_with_replacements "$source_abs" "$dest_path" "$app_id" "$type" ${replacement_specs[@]+"${replacement_specs[@]}"}
          ;;
        *)
          local dest_dir="${app_dir}/commands"
          ensure_dir "$dest_dir"
          local dest_path="${dest_dir}/${name}.md"
          copy_path_with_replacements "$source_abs" "$dest_path" "$app_id" "$type" ${replacement_specs[@]+"${replacement_specs[@]}"}
          ;;
      esac
      ;;
    skill)
      # Codex project-level skills go to .agents/skills/ not .codex/skills/
      local dest_dirs=()
      local log_owner="$app_id"
      if [[ "$app_id" == "codex" && -n "$CODEX_SKILLS_DIR" ]]; then
        dest_dirs=("$CODEX_SKILLS_DIR")
      elif [[ "$app_id" == "antigravity" && -n "$PROJECT_DIR" ]]; then
        if target_is_active "codex"; then
          info "skip" "[$name] shared .agents/skills tree owned by codex in project-dir mode"
          return 0
        fi
        dest_dirs=("${ANTIGRAVITY_DIR}/skills")
        log_owner="codex"
      elif [[ "$app_id" == "antigravity" ]]; then
        dest_dirs=(
          "${ANTIGRAVITY_TREE_DIR}/config/skills"
          "${ANTIGRAVITY_TREE_DIR}/antigravity/skills"
          "${ANTIGRAVITY_TREE_DIR}/antigravity-cli/skills"
        )
      else
        dest_dirs=("${app_dir}/skills")
      fi
      local dest_dir
      for dest_dir in "${dest_dirs[@]}"; do
        ensure_dir "$dest_dir"
        local dest_path="${dest_dir}/${name}"
        copy_path_with_replacements "$source_abs" "$dest_path" "$log_owner" "$type" ${replacement_specs[@]+"${replacement_specs[@]}"}
      done
      ;;
    agent)
      case "$app_id" in
        vscode)
          local dest_dir="${app_dir}/agents"
          ensure_dir "$dest_dir"
          local dest_path="${dest_dir}/${name}.agent.md"
          rewrite_agent_frontmatter "$source_abs" "$dest_path" "$app_id"
          $DRY_RUN || append_deployed_artifact_log "$dest_path" "$app_id" "$type" "$source_abs"
          maybe_apply_replacements "$dest_path" ${replacement_specs[@]+"${replacement_specs[@]}"}
          ;;
        cursor|claude)
          local dest_dir="${app_dir}/agents"
          ensure_dir "$dest_dir"
          local dest_path="${dest_dir}/${name}.md"
          rewrite_agent_frontmatter "$source_abs" "$dest_path" "$app_id"
          $DRY_RUN || append_deployed_artifact_log "$dest_path" "$app_id" "$type" "$source_abs"
          maybe_apply_replacements "$dest_path" ${replacement_specs[@]+"${replacement_specs[@]}"}
          ;;
        codex)
          local dest_dir="${app_dir}/agents"
          ensure_dir "$dest_dir"
          local dest_path="${dest_dir}/${name}.toml"
          generate_toml_agent "$source_abs" "$dest_path" "$app_id" "$type"
          maybe_apply_replacements "$dest_path" ${replacement_specs[@]+"${replacement_specs[@]}"}
          ;;
        opencode)
          local dest_dir="${app_dir}/agents"
          ensure_dir "$dest_dir"
          local dest_path="${dest_dir}/${name}.md"
          generate_opencode_agent "$source_abs" "$dest_path" "$app_id" "$type"
          maybe_apply_replacements "$dest_path" ${replacement_specs[@]+"${replacement_specs[@]}"}
          ;;
        antigravity)
          local dest_dir="${app_dir}/agents"
          ensure_dir "$dest_dir"
          local dest_path="${dest_dir}/${name}.md"
          generate_antigravity_agent "$source_abs" "$dest_path" "$app_id" "$type"
          maybe_apply_replacements "$dest_path" ${replacement_specs[@]+"${replacement_specs[@]}"}
          ;;
      esac
      ;;
    hook)
      local src_ext="${source_abs##*.}"
      case "$src_ext" in
        sh|json) ;;
        *)
          info "skip" "[$name] not an executable hook or hook config"
          return 0
          ;;
      esac
      case "$app_id" in
        vscode)
          local source_file
          source_file="$(basename "$source_abs")"
          if [[ "$src_ext" == "json" ]]; then
            # Only deploy the Copilot-native config; skip every other harness's
            # JSON config, which Copilot cannot load.
            [[ "$source_file" == vscode-hooks* ]] || { info "skip" "[$name] not a VS Code Copilot hook config"; return 0; }
          fi
          local dest_dir="${app_dir}/hooks"
          ensure_dir "$dest_dir"
          local dest_file
          dest_file="${dest_dir}/${source_file}"
          if [[ ${#replacement_specs[@]} -gt 0 ]]; then
            copy_path_with_replacements "$source_abs" "$dest_file" "$app_id" "$type" ${replacement_specs[@]+"${replacement_specs[@]}"}
          else
            copy_file "$source_abs" "$dest_file" "$app_id" "$type"
          fi
          if [[ "$src_ext" == "json" ]]; then
            # The config is copied rather than merged, so its relative
            # ./hooks/ command is rewritten here to the same target the merge
            # routes compute: absolute at global scope, project-relative under
            # --project-dir.
            #
            # No settings switch is written here. chat.hookFilesLocations
            # configures the Local harness only, while the Copilot harness keeps
            # reading the repository .claude/settings.json and
            # .claude/settings.local.json files, so no documented setting closes
            # that route. This native config is the route that works regardless
            # of Local settings, and a second guard run from the Claude sources
            # is harmless because the guard denies idempotently.
            local hooks_dir
            if [[ -n "$PROJECT_DIR" ]]; then
              hooks_dir=".github/hooks"
            else
              hooks_dir="${app_dir}/hooks"
            fi
            rewrite_hook_command_paths "$dest_file" "$hooks_dir"
          fi
          if [[ "$src_ext" == "sh" && ! $DRY_RUN ]]; then chmod +x "$dest_file"; fi
          ;;
        cursor)
          if [[ "$src_ext" == "json" ]]; then
            # Only deploy the Cursor-specific config; skip other JSON configs
            [[ "$source_abs" == *cursor-hooks* ]] || { info "skip" "[$name] not a Cursor hook config"; return 0; }
            local hooks_dir
            if [[ -n "$PROJECT_DIR" ]]; then
              hooks_dir=".cursor/hooks"
            else
              hooks_dir="${app_dir}/hooks"
            fi
            merge_hook_entries "$source_abs" "${app_dir}/hooks.json" "$app_id" "$type" "$hooks_dir" ${replacement_specs[@]+"${replacement_specs[@]}"}
          elif [[ "$src_ext" == "sh" ]]; then
            local dest_dir="${app_dir}/hooks"
            ensure_dir "$dest_dir"
            local dest_file
            dest_file="${dest_dir}/$(basename "$source_abs")"
            if [[ ${#replacement_specs[@]} -gt 0 ]]; then
              copy_path_with_replacements "$source_abs" "$dest_file" "$app_id" "$type" ${replacement_specs[@]+"${replacement_specs[@]}"}
            else
              copy_file "$source_abs" "$dest_file" "$app_id" "$type"
            fi
            if ! $DRY_RUN; then chmod +x "$dest_file"; fi
          fi
          ;;
        claude)
          if [[ "$src_ext" == "json" ]]; then
            # Only deploy the Claude Code-specific config; skip other JSON configs
            [[ "$source_abs" == *claude-code-hooks* ]] || { info "skip" "[$name] not a Claude hook config"; return 0; }
            # Merge ai-modules' hook entries into settings.json, leaving every
            # foreign entry in place. Global deployment uses absolute
            # script paths; project-dir uses paths relative to the project root so
            # the repo stays portable across machines.
            local hooks_dir
            if [[ -n "$PROJECT_DIR" ]]; then
              hooks_dir=".claude/hooks"
            else
              hooks_dir="${app_dir}/hooks"
            fi
            merge_hook_entries "$source_abs" "${app_dir}/settings.json" "$app_id" "$type" "$hooks_dir" ${replacement_specs[@]+"${replacement_specs[@]}"}
          elif [[ "$src_ext" == "sh" ]]; then
            local dest_dir="${app_dir}/hooks"
            ensure_dir "$dest_dir"
            local dest_file
            dest_file="${dest_dir}/$(basename "$source_abs")"
            if [[ ${#replacement_specs[@]} -gt 0 ]]; then
              copy_path_with_replacements "$source_abs" "$dest_file" "$app_id" "$type" ${replacement_specs[@]+"${replacement_specs[@]}"}
            else
              copy_file "$source_abs" "$dest_file" "$app_id" "$type"
            fi
            if ! $DRY_RUN; then chmod +x "$dest_file"; fi
          fi
          ;;
        codex)
          if [[ "$src_ext" == "json" ]]; then
            # Only deploy the Codex config-layer hook config; skip Claude/plugin configs.
            local source_file
            source_file="$(basename "$source_abs")"
            if [[ "$source_file" != "codex-custom-deploy-hooks.json" ]]; then
              info "skip" "[$name] not a Codex custom deploy hook config"
              return 0
            fi
            local hooks_dir="${app_dir}/hooks"
            merge_hook_entries "$source_abs" "${app_dir}/hooks.json" "$app_id" "$type" "$hooks_dir" ${replacement_specs[@]+"${replacement_specs[@]}"}
          elif [[ "$src_ext" == "sh" ]]; then
            local dest_dir="${app_dir}/hooks"
            ensure_dir "$dest_dir"
            local dest_file
            dest_file="${dest_dir}/$(basename "$source_abs")"
            if [[ ${#replacement_specs[@]} -gt 0 ]]; then
              copy_path_with_replacements "$source_abs" "$dest_file" "$app_id" "$type" ${replacement_specs[@]+"${replacement_specs[@]}"}
            else
              copy_file "$source_abs" "$dest_file" "$app_id" "$type"
            fi
            if ! $DRY_RUN; then chmod +x "$dest_file"; fi
          fi
          ;;
        antigravity)
          if [[ "$src_ext" == "json" ]]; then
            local source_file
            source_file="$(basename "$source_abs")"
            if [[ "$source_file" != "antigravity-hooks.json" ]]; then
              info "skip" "[$name] not an Antigravity hook config"
              return 0
            fi
            local hooks_dir
            if [[ -n "$PROJECT_DIR" ]]; then
              hooks_dir=".agents/hooks"
            else
              hooks_dir="${app_dir}/hooks"
            fi
            merge_json_key "$source_abs" "${app_dir}/hooks.json" "charter_guardrail" "$app_id" "$type" "$hooks_dir"
          elif [[ "$src_ext" == "sh" ]]; then
            local dest_dir="${app_dir}/hooks"
            ensure_dir "$dest_dir"
            local dest_file
            dest_file="${dest_dir}/$(basename "$source_abs")"
            if [[ ${#replacement_specs[@]} -gt 0 ]]; then
              copy_path_with_replacements "$source_abs" "$dest_file" "$app_id" "$type" ${replacement_specs[@]+"${replacement_specs[@]}"}
            else
              copy_file "$source_abs" "$dest_file" "$app_id" "$type"
            fi
            if ! $DRY_RUN; then chmod +x "$dest_file"; fi
          fi
          ;;
        opencode)
          # OpenCode has no declarative hook config: a hook is plugin code. The
          # bridge plugin package invokes this script from its permission hook,
          # resolving it beside the deployed package. Copy the script only and
          # skip every JSON hook config, which OpenCode cannot load.
          if [[ "$src_ext" == "json" ]]; then
            info "skip" "[$name] OpenCode has no declarative hook config"
            return 0
          fi
          local dest_dir="${app_dir}/hooks"
          ensure_dir "$dest_dir"
          local dest_file
          dest_file="${dest_dir}/$(basename "$source_abs")"
          if [[ ${#replacement_specs[@]} -gt 0 ]]; then
            copy_path_with_replacements "$source_abs" "$dest_file" "$app_id" "$type" ${replacement_specs[@]+"${replacement_specs[@]}"}
          else
            copy_file "$source_abs" "$dest_file" "$app_id" "$type"
          fi
          if ! $DRY_RUN; then chmod +x "$dest_file"; fi
          ;;
        *)
          info "skip" "[$name] Hook deployment not implemented for $app_id"
          ;;
      esac
      ;;
    plugin)
      case "$app_id" in
        opencode)
          local dest_dir="${app_dir}/plugins"
          ensure_dir "$dest_dir"
          local dest_path="${dest_dir}/${name}"
          copy_path_with_replacements "$source_abs" "$dest_path" "$app_id" "$type" ${replacement_specs[@]+"${replacement_specs[@]}"}
          prune_plugin_vendor_tree "$dest_path"
          ;;
        *)
          info "skip" "[$name] plugin deployment not implemented for $app_id"
          ;;
      esac
      ;;
    style)
      case "$app_id" in
        claude)
          local dest_dir="${app_dir}/output-styles"
          ensure_dir "$dest_dir"
          local dest_path="${dest_dir}/${name}.md"
          if [[ ${#replacement_specs[@]} -gt 0 ]]; then
            copy_path_with_replacements "$source_abs" "$dest_path" "$app_id" "$type" ${replacement_specs[@]+"${replacement_specs[@]}"}
          else
            copy_file "$source_abs" "$dest_path" "$app_id" "$type"
          fi

          local active_style=""
          if [[ ${#STYLE_MAP[@]} -gt 0 ]]; then
            active_style="$(table_get "$app_id" "${STYLE_MAP[@]}" || true)"
          fi
          if [[ -z "$active_style" ]]; then
            warn "skip" "[$name] no style:<name> in the deploy config for $app_id; file copied, outputStyle not set"
          elif [[ "$active_style" != "$name" ]]; then
            info "skip" "[$name] active style for $app_id is '${active_style}'; file copied only"
          else
            # Conf-sourced scalar: empty hooks_dir, scalar as 7th arg.
            # source for the log column is the deploy config (no JSON file read).
            merge_json_key "$DEPLOYMENT_CONF" "${app_dir}/settings.json" "outputStyle" "$app_id" "$type" "" "$active_style"

            # Report resolution reality after the merge, never inside
            # merge_json_key, whose dry-run early return precedes its
            # first-write prior capture and would hide this from a preview.
            # What outranks the merge target differs by scope.
            if [[ -n "$PROJECT_DIR" ]]; then
              # The run was handed this very tree, so its local settings file
              # is the one file that outranks the merge target here.
              report_shadowed_output_style "${app_dir}/settings.local.json" "$active_style" "project"
            else
              # A global merge lands at user level, which every project
              # settings file outranks. The run can open only this checkout,
              # so it checks its own settings files and states the override
              # rule for every repository it cannot read.
              report_shadowed_output_style "${REPO_ROOT}/.claude/settings.local.json" "$active_style" "repo"
              report_shadowed_output_style "${REPO_ROOT}/.claude/settings.json" "$active_style" "repo"
              info "caveat" "outputStyle '${active_style}' merged at user level; a project-level outputStyle in any repository overrides it — check .claude/settings.local.json in that project"
            fi
          fi
          ;;
        codex)
          # Codex has one whole-prompt instructions slot, so this arm runs at
          # global scope only: a project-scoped file would change every
          # contributor's operating instructions and stay inert until the
          # project is trusted.
          if [[ -n "$PROJECT_DIR" ]]; then
            warn "skip" "[$name] Codex style deployment is rejected for project scope; run --global instead"
            return 0
          fi
          local active_style=""
          if [[ ${#STYLE_MAP[@]} -gt 0 ]]; then
            active_style="$(table_get "$app_id" "${STYLE_MAP[@]}" || true)"
          fi
          if [[ -z "$active_style" ]]; then
            warn "skip" "[$name] no style:<name> under #codex in the deploy config; Codex style skipped"
            return 0
          elif [[ "$active_style" != "$name" ]]; then
            info "skip" "[$name] active style for codex is '${active_style}'; skipped"
            return 0
          fi
          local dest_dir="${CODEX_DIR}/instructions"
          local dest_path="${dest_dir}/${name}.md"
          generate_codex_style_file "$source_abs" "$dest_path" "$app_id" "$type"
          ;;
        vscode)
          # VSCODE_COPILOT_DIR is ~/.copilot under --global and <project>/.github
          # under --project-dir, so one destination expression serves both
          # scopes. Copilot's own instructions root is the only write: the
          # Claude tree is an adoption path, not a delivery target.
          local dest_dir="${VSCODE_COPILOT_DIR}/instructions"
          ensure_dir "$dest_dir"
          local dest_path="${dest_dir}/${name}.instructions.md"
          local style_scope="global"
          if [[ -n "$PROJECT_DIR" ]]; then
            style_scope="project"
          fi
          generate_vscode_style_rule "$source_abs" "$dest_path" "$app_id" "$type" "$style_scope"

          # Under --global, narrow the editor-side adoption of the Claude rules
          # folder: chat.instructionsFilesLocations maps a path to a boolean and
          # a false removes a documented default, so this keeps ~/.claude/rules
          # out of what the editor forwards to Agent Host harnesses. The merge
          # is entry-grain, so every other location the user set survives, and
          # its recorded prior restores on uninstall. A --project-dir run writes
          # no settings key, because that file is the user's own VS Code
          # settings outside the project.
          if [[ -z "$PROJECT_DIR" ]]; then
            local settings_file
            settings_file="$(dirname "$VSCODE_PROMPTS_DIR")/settings.json"
            ensure_dir "$(dirname "$settings_file")"
            merge_settings_map_entries "$DEPLOYMENT_CONF" "$settings_file" \
              "chat.instructionsFilesLocations" "$app_id" "$type" \
              '{"~/.claude/rules": false}'
          fi
          ;;
        cursor)
          if [[ -z "$PROJECT_DIR" ]]; then
            info "skip" "[$name] Cursor has no deployable machine-wide rule-file path that print mode injects; paste the generated body into Customize → Rules (User Rules)"
          else
            local dest_dir="${app_dir}/rules"
            ensure_dir "$dest_dir"
            local dest_path="${dest_dir}/${name}.mdc"
            generate_cursor_style_rule "$source_abs" "$dest_path" "$app_id" "$type"
            maybe_apply_replacements "$dest_path" ${replacement_specs[@]+"${replacement_specs[@]}"}
          fi
          ;;
        antigravity)
          # ANTIGRAVITY_DIR is <project>/.agents under --project-dir and
          # ~/.gemini/config under --global, so the rule lands in the rules/
          # directory both scopes read.
          local dest_dir="${app_dir}/rules"
          ensure_dir "$dest_dir"
          local dest_path="${dest_dir}/${name}.md"
          generate_antigravity_style_rule "$source_abs" "$dest_path" "$app_id" "$type" || exit 1
          ;;
        opencode)
          # OPENCODE_DIR is <project>/.opencode under --project-dir and
          # ~/.config/opencode under --global, so the generated style file and
          # the configuration entry resolve against the same tree at either
          # scope.
          local dest_dir="${app_dir}/output-styles"
          ensure_dir "$dest_dir"
          local dest_path="${dest_dir}/${name}.md"
          generate_opencode_style_file "$source_abs" "$dest_path" "$app_id" "$type"

          local active_style=""
          if [[ ${#STYLE_MAP[@]} -gt 0 ]]; then
            active_style="$(table_get "$app_id" "${STYLE_MAP[@]}" || true)"
          fi
          if [[ -z "$active_style" ]]; then
            warn "skip" "[$name] no style:<name> in the deploy config for $app_id; file generated only, instructions list left as it is"
            return 0
          elif [[ "$active_style" != "$name" ]]; then
            info "skip" "[$name] active style for $app_id is '${active_style}'; file generated only"
            return 0
          fi

          local config_file="${app_dir}/opencode.json"
          local existing="{}"
          local normalized=false
          if [[ -f "$config_file" ]]; then
            existing="$(cat "$config_file")"
            if ! printf '%s' "$existing" | jq -e 'type == "object"' >/dev/null 2>&1; then
              local relaxed
              relaxed="$(printf '%s' "$existing" | strip_jsonc)"
              if printf '%s' "$relaxed" | jq -e 'type == "object"' >/dev/null 2>&1; then
                existing="$relaxed"
                normalized=true
                warn "normalize" "${config_file} carries comments or trailing commas; the merge rewrites it as strict JSON"
              else
                warn "skip" "${config_file} is not a JSON object or is not parseable; .instructions left as it is"
                return 0
              fi
            fi
            if printf '%s' "$existing" | jq -e 'has("instructions") and ((.instructions | type) != "array")' >/dev/null 2>&1; then
              warn "skip" "${config_file} .instructions is not an array; left as it is"
              return 0
            fi
          fi

          local instructions_json
          instructions_json="$(printf '%s' "$existing" | jq -c \
            --arg dir "$dest_dir" --arg style_path "$dest_path" '
            (if has("instructions") and (.instructions | type) == "array" then .instructions else [] end)
            | map(select((type == "string" and startswith($dir + "/")) | not))
            | . + [$style_path]
          ')"

          if $DRY_RUN; then
            SUMMARY_DEPLOY_ACTIONS=$((SUMMARY_DEPLOY_ACTIONS + 1))
            info "would-merge" "${config_file} <- .instructions = ${instructions_json}"
            return 0
          fi

          mkdir -p "$AI_ASSET_DEPLOY_STATE_DIR"
          local staged="${AI_ASSET_DEPLOY_STATE_DIR}/opencode-instructions.json"
          jq -cn --argjson list "$instructions_json" '{instructions: $list}' > "$staged"

          if $normalized; then
            printf '%s\n' "$existing" > "$config_file"
          fi

          if ! merge_json_key "$staged" "$config_file" "instructions" "$app_id" "$type"; then
            return 1
          fi
          ;;
        *)
          info "skip" "[$name] style deployment not implemented for $app_id"
          ;;
      esac
      ;;
    *)
      err "unknown" "artifact type: $type"
      return 1
      ;;
  esac
}

# ---------------------------------------------------------------------------
# Backup — only activated targets
# ---------------------------------------------------------------------------
TIMESTAMP="$(date '+%Y%m%d_%H%M%S')"

is_managed_backup_path() {
  local app_dir="$1"
  local candidate="$2"
  local backup_name_override="${3:-}"

  [[ "$candidate" = /* ]] || return 1
  [[ "$(dirname "$candidate")" == "$HOME_DIR" ]] || return 1
  [[ "$candidate" != "$app_dir" ]] || return 1

  local app_name backup_name suffix
  if [[ -n "$backup_name_override" ]]; then
    app_name="$backup_name_override"
  else
    app_name="$(basename "$app_dir")"
  fi
  backup_name="$(basename "$candidate")"

  [[ "$backup_name" == "${app_name}_"* ]] || return 1
  suffix="${backup_name#"${app_name}"_}"
  [[ "$suffix" =~ ^[0-9]{8}_[0-9]{6}$ ]]
}

clear_old_backups_for_app_dir() {
  local app_dir="$1"
  local backup_name_override="${2:-}"
  local app_name
  if [[ -n "$backup_name_override" ]]; then
    app_name="$backup_name_override"
  else
    app_name="$(basename "$app_dir")"
  fi

  local _old_nullglob
  _old_nullglob="$(shopt -p nullglob)" || true
  shopt -s nullglob

  local candidate
  for candidate in "${HOME_DIR}/${app_name}_"*; do
    if ! is_managed_backup_path "$app_dir" "$candidate" "$backup_name_override"; then
      continue
    fi

    if $DRY_RUN; then
      SUMMARY_CLEARED_BACKUPS=$((SUMMARY_CLEARED_BACKUPS + 1))
      info "would-clr" "$candidate"
      continue
    fi

    if [[ -L "$candidate" || -f "$candidate" ]]; then
      rm -f "$candidate"
    elif [[ -d "$candidate" ]]; then
      rm -rf "$candidate"
    else
      continue
    fi

    ok "cleared" "$candidate"
    SUMMARY_CLEARED_BACKUPS=$((SUMMARY_CLEARED_BACKUPS + 1))
  done

  eval "$_old_nullglob"
}

# Copy a live config tree for backup without aborting on uncopyable nodes.
#
# Both Samba rsync and openrsync treat -a as archive plus devices/specials
# (-D). Using -rlptgo is archive without -D, so sockets, FIFOs, and device
# nodes are omitted. Samba rsync uses exit 24 when a source file vanishes
# mid-copy (live sqlite WAL/SHM); that is treated as success. Current macOS
# ships openrsync as /usr/bin/rsync; Linux typically ships Samba rsync.
# openrsync uses exit 23 for the same vanished-file case (its man page
# documents exit 1 for any error; observed on macOS 26.6.2). Exit 23 is
# success only when every captured error line is a vanished-file report
# ("No such file or directory"). Other 23s, such as a permission error,
# still fail the backup.
backup_rsync_errors_are_vanished_files() {
  local text="$1"
  local line
  local saw=0

  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ -z "$line" ]] && continue
    case "$line" in
      *'No such file or directory'*)
        saw=1
        ;;
      *)
        return 1
        ;;
    esac
  done <<< "$text"

  [[ "$saw" -eq 1 ]]
}

copy_tree_for_backup() {
  local source="$1"
  local dest="$2"
  local rc=0
  local err_file
  local err_text

  mkdir -p "$dest"
  err_file="$(mktemp "${TMPDIR:-/tmp}/deploy-rsync.XXXXXX")"
  rsync -rlptgo "$source/" "$dest/" 2>"$err_file" || rc=$?
  err_text="$(cat "$err_file")"
  rm -f "$err_file"

  if [[ "$rc" -eq 0 || "$rc" -eq 24 ]]; then
    [[ -n "$err_text" ]] && printf '%s\n' "$err_text" >&2
    return 0
  fi
  if [[ "$rc" -eq 23 ]] && backup_rsync_errors_are_vanished_files "$err_text"; then
    warn "backup-copy" "$err_text"
    return 0
  fi
  [[ -n "$err_text" ]] && printf '%s\n' "$err_text" >&2
  err "backup-copy" "rsync exited $rc copying $source to $dest"
  return 1
}

clear_backups_for_active_targets() {
  declare -a cleared_roots=()
  for target in "${APP_TARGETS[@]}"; do
    IFS='|' read -r app_id _label base_dir <<< "$target"
    # Each backup_roots entry is "path|backup_name". An empty backup_name
    # falls back to basename(path). Override the name only when the basename
    # isn't tool-distinctive — see the header comment for context.
    local backup_roots=("$base_dir|")
    if [[ "$app_id" == "antigravity" ]]; then
      backup_roots=("${ANTIGRAVITY_TREE_DIR}|")
    elif [[ "$app_id" == "opencode" ]]; then
      backup_roots=("${OPENCODE_DIR}|.opencode-config")
    elif [[ "$app_id" == "vscode" ]]; then
      backup_roots=("${VSCODE_COPILOT_DIR}|" "${VSCODE_PROMPTS_DIR}|.vscode-prompts")
    fi

    local backup_root_entry local_backup_root local_backup_name
    for backup_root_entry in "${backup_roots[@]}"; do
      local_backup_root="${backup_root_entry%%|*}"
      local_backup_name="${backup_root_entry#*|}"
      if [[ ${#cleared_roots[@]} -eq 0 ]] || ! array_has_exact "$local_backup_root" "${cleared_roots[@]}"; then
        clear_old_backups_for_app_dir "$local_backup_root" "$local_backup_name"
        cleared_roots+=("$local_backup_root")
      fi
    done
  done
}

backup_app_dir() {
  local app_dir="$1"
  local backup_name_override="${2:-}"
  local app_name
  if [[ -n "$backup_name_override" ]]; then
    app_name="$backup_name_override"
  else
    app_name="$(basename "$app_dir")"
  fi
  local backup_dir="${HOME_DIR}/${app_name}_${TIMESTAMP}"

  if [[ ! -d "$app_dir" ]]; then
    info "no backup" "$app_dir does not exist yet"
    return 0
  fi

  if $DRY_RUN; then
    SUMMARY_BACKUPS=$((SUMMARY_BACKUPS + 1))
    info "would-bak" "$app_dir -> $backup_dir"
    return 0
  fi

  copy_tree_for_backup "$app_dir" "$backup_dir"
  ok "backup" "$backup_dir"
  SUMMARY_BACKUPS=$((SUMMARY_BACKUPS + 1))
}

logged_type_matches_filter() {
  local artifact_type="$1"
  matches_filter "$artifact_type" "$TYPE_FILTER"
}

# Derive the deployment scope of one logged entry from its deployed path and
# target id. A path[key] JSON-merge entry is read from the settings file it
# merges into.
#
# Prints the literal "global" when the path lies under one of the target's
# global-form roots, the recovered absolute project directory when the path
# lies under "<project>/<suffix>" for one of the target's project-relative
# suffixes, and the empty string when it fits neither form. Always returns 0;
# the outcome rides on the printed string alone, so the empty string means
# "no derivable scope".
#
# The global-form roots are recomputed from HOME_DIR and the OS branch rather
# than read from the scope-dependent *_DIR variables the project branch
# reassigns, so the helper reads any logged line whichever scope wrote it. A
# non-empty CODEX_HOME adds a second codex root beside the HOME_DIR-derived one,
# because a deploy under CODEX_HOME logs paths there and an uninstall or update
# that reads them exports the same CODEX_HOME.
logged_path_scope() {
  local raw_path="${1:-}"
  local target_id="${2:-}"

  local path="$raw_path"
  if [[ "$path" =~ ^(.+)\[([a-zA-Z_][a-zA-Z0-9_.]*)\]$ ]]; then
    path="${BASH_REMATCH[1]}"
  fi

  if [[ -z "$path" || -z "$target_id" ]]; then
    printf ''
    return 0
  fi

  # The OS branch picks the VS Code prompts root; the settings directory that
  # holds it is the prompts root's parent. That root is a forward provision:
  # no vscode merge writes a path[key] entry there today, and the output-style
  # route's chat.instructionsFilesLocations merge is the one that will write
  # one into that same user settings file.
  local vscode_prompts_root=""
  if [[ "$OSTYPE" == darwin* ]]; then
    vscode_prompts_root="${HOME_DIR}/Library/Application Support/Code/User/prompts"
  else
    vscode_prompts_root="${HOME_DIR}/.config/Code/User/prompts"
  fi

  # Per-target sets, laid out in the ASSET_FOLDERS "id|value" style. Bash 3.2
  # has no associative arrays, so each entry carries its own target id. An
  # unknown target id simply matches none of them.
  local global_roots=(
    "claude|${HOME_DIR}/.claude"
    "cursor|${HOME_DIR}/.cursor"
    "codex|${HOME_DIR}/.codex"
    "antigravity|${HOME_DIR}/.gemini"
    "opencode|${HOME_DIR}/.config/opencode"
    "vscode|${HOME_DIR}/.copilot"
    "vscode|${vscode_prompts_root}"
    "vscode|${vscode_prompts_root%/*}"
  )
  # CODEX_HOME relocates the Codex tree, so a path under it derives global
  # beside the literal ~/.codex root the array already carries.
  if [[ -n "${CODEX_HOME:-}" ]]; then
    global_roots+=("codex|${CODEX_HOME}")
  fi
  local project_suffixes=(
    "claude|.claude"
    "cursor|.cursor"
    "codex|.codex"
    "codex|.agents/skills"
    "antigravity|.agents"
    "opencode|.opencode"
    "vscode|.github"
    "vscode|.github/prompts"
  )

  # Global form is tested before project form, so a path that fits both — as
  # --project-dir "$HOME" produces — derives global.
  local entry entry_id entry_root
  for entry in "${global_roots[@]}"; do
    entry_id="${entry%%|*}"
    entry_root="${entry#*|}"
    [[ "$entry_id" == "$target_id" ]] || continue
    if [[ "$path" == "$entry_root" || "$path" == "$entry_root"/* ]]; then
      printf 'global'
      return 0
    fi
  done

  # Project form: match the suffix at its LAST whole-component occurrence and
  # return the prefix before it, so a project directory that itself ends in
  # the suffix recovers at that directory rather than one level above it.
  local suffix prefix path_len suffix_len i
  for entry in "${project_suffixes[@]}"; do
    entry_id="${entry%%|*}"
    suffix="${entry#*|}"
    [[ "$entry_id" == "$target_id" ]] || continue
    path_len="${#path}"
    suffix_len="${#suffix}"
    for (( i = path_len - suffix_len; i >= 0; i-- )); do
      [[ "${path:i:suffix_len}" == "$suffix" ]] || continue
      prefix="${path:0:i}"
      if [[ -z "$prefix" || "$prefix" != */ ]]; then
        continue
      fi
      if [[ $((i + suffix_len)) -lt "$path_len" && "${path:i+suffix_len:1}" != "/" ]]; then
        continue
      fi
      printf '%s' "${prefix%/}"
      return 0
    done
  done

  printf ''
  return 0
}

# Base config directory a target uses inside one project directory, mirroring
# the project-dir branch of the target directory setup above.
project_target_base_dir() {
  local target_id="$1"
  local scope="$2"
  case "$target_id" in
    claude) printf '%s/.claude' "$scope" ;;
    cursor) printf '%s/.cursor' "$scope" ;;
    codex) printf '%s/.codex' "$scope" ;;
    antigravity) printf '%s/.agents' "$scope" ;;
    opencode) printf '%s/.opencode' "$scope" ;;
    vscode) printf '%s/.github' "$scope" ;;
  esac
}

# Report regular files in one managed agent directory that the deploy log does
# not record, naming the target and path and leaving each file untouched.
scan_agent_dir_for_unlogged() {
  local app_id="$1"
  local app_label="$2"
  local agent_dir="$3"

  [[ -d "$agent_dir" ]] || return 0
  if array_has_exact "$agent_dir" ${REPORT_SCANNED_DIRS[@]+"${REPORT_SCANNED_DIRS[@]}"}; then
    return 0
  fi
  REPORT_SCANNED_DIRS+=("$agent_dir")

  local file=""
  while IFS= read -r file; do
    [[ -n "$file" ]] || continue
    if array_has_exact "$file" ${REPORT_LOGGED_PATHS[@]+"${REPORT_LOGGED_PATHS[@]}"}; then
      continue
    fi
    warn "unmanaged" "${app_label} (${app_id}): ${file} is not in the deploy log; left untouched"
  done < <(find "$agent_dir" -type f | LC_ALL=C sort)
}

# Scan one project scope's managed agent directories for unlogged files.
scan_project_scope_agent_dirs() {
  local scope="$1"
  [[ -d "$scope" ]] || return 0
  local target app_id app_label base_dir project_base
  for target in "${APP_TARGETS[@]}"; do
    IFS='|' read -r app_id app_label base_dir <<< "$target"
    project_base="$(project_target_base_dir "$app_id" "$scope")"
    [[ -n "$project_base" ]] || continue
    scan_agent_dir_for_unlogged "$app_id" "$app_label" "${project_base}/agents"
  done
}

# Scan every managed agent directory the run's target filter and scope touch
# for files the deploy log does not record. A file logged for any target or
# scope counts as logged; an unlogged file is reported and left in place.
report_unlogged_agent_files() {
  # An --update replay child is reported by the parent update run once, over
  # every selected scope, rather than once per replayed target.
  [[ "${DEPLOYMENT_UPDATE_REPLAY:-}" == "1" ]] && return 0
  REPORT_LOGGED_PATHS=()
  REPORT_SCANNED_DIRS=()

  if [[ -f "$DEPLOYED_ARTIFACTS_LOG" ]]; then
    local logged_path=""
    while IFS=$'\t' read -r logged_path _ || [[ -n "$logged_path" ]]; do
      [[ -n "$logged_path" ]] || continue
      REPORT_LOGGED_PATHS+=("$logged_path")
    done < "$DEPLOYED_ARTIFACTS_LOG"
  fi

  local target app_id app_label base_dir
  for target in "${APP_TARGETS[@]}"; do
    IFS='|' read -r app_id app_label base_dir <<< "$target"
    scan_agent_dir_for_unlogged "$app_id" "$app_label" "${base_dir}/agents"
  done

  # A scopeless --uninstall or an --update carries no PROJECT_DIR, so beside
  # the global directories it scans every project scope the log selection
  # named.
  local scope
  if [[ "$NO_SCOPE_UNINSTALL" == true ]]; then
    for scope in ${UNINSTALL_TOUCHED_PROJECT_SCOPES[@]+"${UNINSTALL_TOUCHED_PROJECT_SCOPES[@]}"}; do
      scan_project_scope_agent_dirs "$scope"
    done
  fi
  if [[ "$UPDATE" == true ]]; then
    for scope in ${UPDATE_TOUCHED_PROJECT_SCOPES[@]+"${UPDATE_TOUCHED_PROJECT_SCOPES[@]}"}; do
      scan_project_scope_agent_dirs "$scope"
    done
  fi
}

remove_logged_path() {
  local path="$1"
  local prior_value="${2:-}"

  # Handle path[key] notation — restore recorded prior or strip the key
  if [[ "$path" =~ ^(.+)\[([a-zA-Z_][a-zA-Z0-9_.]*)\]$ ]]; then
    local json_file="${BASH_REMATCH[1]}"
    local json_key="${BASH_REMATCH[2]}"
    # A .toml destination takes the TOML-aware branch: the prior is a JSON
    # encoding of the value this deploy replaced, and restoring it must edit
    # TOML rather than JSON.
    if [[ "$json_file" == *.toml ]]; then
      if [[ -n "$prior_value" ]]; then
        restore_toml_key "$json_file" "$json_key" "$prior_value"
        return $?
      fi
      toml_strip_key "$json_file" "$json_key"
      return $?
    fi
    if [[ -n "$prior_value" ]]; then
      restore_json_key "$json_file" "$json_key" "$prior_value"
      return $?
    fi
    strip_json_key "$json_file" "$json_key"
    return $?
  fi

  if [[ "$path" == "$REPO_ROOT/"* ]]; then
    local repo_rel="${path#"$REPO_ROOT"/}"
    if git -C "$REPO_ROOT" ls-files --error-unmatch -- "$repo_rel" >/dev/null 2>&1; then
      git -C "$REPO_ROOT" rm -r --force -- "$repo_rel" >/dev/null 2>&1
      return $?
    fi
  fi

  if [[ -L "$path" || -f "$path" ]]; then
    rm -f "$path"
  elif [[ -d "$path" ]]; then
    rm -rf "$path"
  else
    return 1
  fi
}

# Success check after uninstalling a logged path.
# For path[key] with a recorded prior value, the key may still be present
# after restore; absence is success only for @absent or legacy four-field strips.
json_key_uninstall_succeeded() {
  local path="$1"
  local prior_value="${2:-}"

  if [[ "$path" =~ ^(.+)\[([a-zA-Z_][a-zA-Z0-9_.]*)\]$ ]]; then
    local json_file="${BASH_REMATCH[1]}"
    local json_key="${BASH_REMATCH[2]}"

    # A .toml destination verifies through the TOML branch: a recorded prior is
    # a JSON encoding compared against the parsed value, and @absent means the
    # key must be gone.
    if [[ "$json_file" == *.toml ]]; then
      local toml_current=""
      if ! toml_current="$(toml_get_key "$json_file" "$json_key" 2>/dev/null)"; then
        return 1
      fi
      if [[ -n "$prior_value" && "$prior_value" != "@absent" ]]; then
        [[ "$toml_current" == "$prior_value" ]]
        return $?
      fi
      [[ "$toml_current" == "@absent" ]]
      return $?
    fi

    if [[ -n "$prior_value" && "$prior_value" != "@absent" ]]; then
      [[ -f "$json_file" ]] || return 1
      local current
      current="$(jq -c --arg k "$json_key" '.[$k]' "$json_file" 2>/dev/null)" || return 1
      [[ "$current" == "$prior_value" ]]
      return $?
    fi

    # @absent or legacy four-field: key must be gone
    if [[ -f "$json_file" ]] && jq -e --arg k "$json_key" 'has($k)' "$json_file" >/dev/null 2>&1; then
      return 1
    fi
    return 0
  fi

  ! path_exists "$path"
}

uninstall_logged_artifacts() {
  echo "Uninstalling logged artifacts..."
  echo ""

  if [[ ! -f "$DEPLOYED_ARTIFACTS_LOG" ]]; then
    info "skip" "No deploy log found at $DEPLOYED_ARTIFACTS_LOG"
    return 0
  fi

  local remaining_entries=()
  local removed_count=0
  local logged_entry=""

  while IFS= read -r logged_entry || [[ -n "$logged_entry" ]]; do
    [[ -n "$logged_entry" ]] || continue

    local logged_path="" logged_target_id="" logged_type="" logged_source="" logged_prior=""
    IFS=$'\t' read -r logged_path logged_target_id logged_type logged_source logged_prior <<< "$logged_entry"

    if [[ -z "$logged_path" || -z "$logged_target_id" || -z "$logged_type" || -z "$logged_source" ]]; then
      warn "skip" "Malformed log entry: $logged_entry"
      remaining_entries+=("$logged_entry")
      continue
    fi

    if ! logged_path_matches_active_targets "$logged_target_id"; then
      if [[ -z "$TARGET_FILTER" ]]; then
        info "stale" "$logged_path targets removed app '$logged_target_id'"
      else
        remaining_entries+=("$logged_entry")
        continue
      fi
    fi

    if ! logged_type_matches_filter "$logged_type"; then
      remaining_entries+=("$logged_entry")
      continue
    fi

    # Remember every project scope the selected log entries name before the
    # log is rewritten, so a scopeless uninstall can scan those scopes after
    # their logged paths are removed.
    local entry_scope=""
    entry_scope="$(logged_path_scope "$logged_path" "$logged_target_id")"
    if [[ -n "$entry_scope" && "$entry_scope" != "global" ]]; then
      if ! array_has_exact "$entry_scope" ${UNINSTALL_TOUCHED_PROJECT_SCOPES[@]+"${UNINSTALL_TOUCHED_PROJECT_SCOPES[@]}"}; then
        UNINSTALL_TOUCHED_PROJECT_SCOPES+=("$entry_scope")
      fi
    fi

    # A scope flag limits the run to its own scope: an entry whose deployed
    # path derives another scope, or no scope at all, stays deployed and in
    # the log. A scopeless run keeps today's selection and reaches every
    # scope, empty-string derived scopes included.
    if [[ "$GLOBAL_MODE" == true || -n "$PROJECT_DIR" ]]; then
      local logged_scope scope_selected=false
      logged_scope="$(logged_path_scope "$logged_path" "$logged_target_id")"
      if [[ "$GLOBAL_MODE" == true ]]; then
        [[ "$logged_scope" == "global" ]] && scope_selected=true
      elif [[ "$logged_scope" == "$PROJECT_DIR" ]]; then
        scope_selected=true
      fi
      if ! $scope_selected; then
        info "skip" "out-of-scope for this uninstall: $logged_path"
        remaining_entries+=("$logged_entry")
        continue
      fi
    fi

    if $DRY_RUN; then
      SUMMARY_UNINSTALL_ACTIONS=$((SUMMARY_UNINSTALL_ACTIONS + 1))
      if [[ "$logged_path" =~ ^(.+)\[([a-zA-Z_][a-zA-Z0-9_.]*)\]$ ]]; then
        if [[ "$logged_prior" == "@entries:"* ]]; then
          info "would-restore" "$logged_path (owned hook entries)"
        elif [[ -n "$logged_prior" && "$logged_prior" != "@absent" ]]; then
          info "would-restore" "$logged_path"
        else
          info "would-strip" "$logged_path"
        fi
      else
        info "would-rm" "$logged_path"
      fi
      remaining_entries+=("$logged_entry")
      continue
    fi

    # A path[key] line carrying an @entries: manifest removes exactly the
    # entries ai-modules owns and branches ahead of the shared restore
    # dispatch, which would otherwise write a whole-key prior back.
    if [[ "$logged_path" =~ ^(.+)\[([a-zA-Z_][a-zA-Z0-9_.]*)\]$ && "$logged_prior" == "@entries:"* ]]; then
      local manifest_file="${BASH_REMATCH[1]}"
      local manifest_key="${BASH_REMATCH[2]}"
      local manifest_json="${logged_prior#@entries:}"
      local manifest_shape
      manifest_shape="$(hook_shape_for_target "$logged_target_id")"
      if ! remove_hook_entries_by_manifest "$manifest_file" "$manifest_key" "$manifest_json" "$manifest_shape"; then
        err "failed" "Could not remove owned hook entries from $logged_path"
        remaining_entries+=("$logged_entry")
        continue
      fi
      if ! hook_manifest_uninstall_succeeded "$manifest_file" "$manifest_key" "$manifest_json" "$manifest_shape"; then
        err "failed" "$logged_path still exists after removal"
        remaining_entries+=("$logged_entry")
        continue
      fi
      ok "removed" "$logged_path"
      SUMMARY_UNINSTALL_ACTIONS=$((SUMMARY_UNINSTALL_ACTIONS + 1))
      removed_count=$((removed_count + 1))
      continue
    fi

    # path[key] with a restore prior: key absence is not "already cleaned"
    # when we still need to write the prior back.
    local skip_absent_shortcircuit=false
    if [[ "$logged_path" =~ \[.*\]$ && -n "$logged_prior" && "$logged_prior" != "@absent" ]]; then
      skip_absent_shortcircuit=true
    fi

    if ! $skip_absent_shortcircuit && ! path_exists "$logged_path"; then
      ok "cleaned" "$logged_path already absent"
      SUMMARY_UNINSTALL_ACTIONS=$((SUMMARY_UNINSTALL_ACTIONS + 1))
      removed_count=$((removed_count + 1))
      continue
    fi

    # A manifest line kept because an owned entry survived its event keeps the
    # script that entry points at. Removing the script would leave the user's
    # config naming a missing file, so the script stays too and its line stays
    # for a later run that can retry the removal.
    if [[ "$logged_path" != *"["* && -f "$logged_path" ]]; then
      local kept_manifest
      for kept_manifest in "${remaining_entries[@]+"${remaining_entries[@]}"}"; do
        [[ "$kept_manifest" == *"@entries:"* ]] || continue
        if printf '%s' "${kept_manifest#*@entries:}" \
             | jq -e --arg id "$logged_path" 'any(.[]?; .identity == $id)' >/dev/null 2>&1; then
          info "skip" "$logged_path is still referenced by a kept hook manifest"
          remaining_entries+=("$logged_entry")
          continue 2
        fi
      done
    fi

    if ! remove_logged_path "$logged_path" "$logged_prior"; then
      err "failed" "Could not remove $logged_path"
      remaining_entries+=("$logged_entry")
      continue
    fi

    if ! json_key_uninstall_succeeded "$logged_path" "$logged_prior"; then
      err "failed" "$logged_path still exists after removal"
      remaining_entries+=("$logged_entry")
      continue
    fi

    ok "removed" "$logged_path"
    SUMMARY_UNINSTALL_ACTIONS=$((SUMMARY_UNINSTALL_ACTIONS + 1))
    removed_count=$((removed_count + 1))
  done < "$DEPLOYED_ARTIFACTS_LOG"

  if $DRY_RUN; then
    return 0
  fi

  local tmp
  tmp="$(mktemp)"
  if [[ ${#remaining_entries[@]} -gt 0 ]]; then
    printf '%s\n' "${remaining_entries[@]}" > "$tmp"
  fi
  mv "$tmp" "$DEPLOYED_ARTIFACTS_LOG"
  info "log" "Removed ${removed_count} item(s); kept ${#remaining_entries[@]} item(s)"
}

# Append a value to a comma-separated list when it is not already present.
append_unique_csv() {
  local current="$1"
  local value="$2"
  local item=""
  local IFS=','

  if [[ -z "$current" ]]; then
    printf '%s' "$value"
    return 0
  fi

  for item in $current; do
    if [[ "$item" == "$value" ]]; then
      printf '%s' "$current"
      return 0
    fi
  done

  printf '%s,%s' "$current" "$value"
}

# Derive the artefact name discover_artifacts emits for one logged source path.
# Prints the name and returns 0 only when the source lies under this checkout,
# still exists, and discovery emits the derived name, so every name handed to
# --only is one the script accepts.
logged_source_artifact_name() {
  local source_path="${1:-}"
  local artifact_type="${2:-}"
  local known_names="${3:-}"
  local name=""

  [[ -n "$source_path" && -n "$artifact_type" ]] || return 1
  [[ "$source_path" == "$REPO_ROOT/"* ]] || return 1
  [[ -e "$source_path" ]] || return 1

  if [[ "$artifact_type" == "skill" ]]; then
    name="$(basename "$source_path")"
  else
    local base
    base="$(basename "$source_path")"
    name="${base%.*}"
  fi
  [[ -n "$name" ]] || return 1

  grep -Fqx -- "$name" <<< "$known_names" || return 1
  printf '%s' "$name"
}

# Redeploy every scope the deploy log records. Each (scope, target, type) group
# is replayed only when at least one of its sources lies in this checkout, and
# each (scope, target) pair is replayed by re-invoking this script once with the
# scope flag, target, recorded types, and recorded artefact names, so discovery,
# the deploy config's rules, generated formats, and backups behave as on a manual
# deploy. Project scopes whose directory no longer exists are dropped from the
# log before the first replay; orphaned entries and entries deployed from
# another checkout stay in the log untouched.
update_logged_artifacts() {
  echo "Updating logged scopes..."
  echo ""

  if [[ ! -f "$DEPLOYED_ARTIFACTS_LOG" ]]; then
    info "skip" "No deploy log found at $DEPLOYED_ARTIFACTS_LOG"
    return 0
  fi

  local known_names
  known_names="$(TYPE_FILTER="" discover_artifacts | cut -d'|' -f1)"

  local remaining_entries=()
  local selected_entries=()
  local scope_order=()
  local dropped_scopes=()
  local dropped_counts=()
  local logged_entry=""
  local i=0

  while IFS= read -r logged_entry || [[ -n "$logged_entry" ]]; do
    [[ -n "$logged_entry" ]] || continue

    local logged_path="" logged_target_id="" logged_type="" logged_source="" logged_prior=""
    IFS=$'\t' read -r logged_path logged_target_id logged_type logged_source logged_prior <<< "$logged_entry"

    if [[ -z "$logged_path" || -z "$logged_target_id" || -z "$logged_type" || -z "$logged_source" ]]; then
      warn "skip" "Malformed log entry: $logged_entry"
      remaining_entries+=("$logged_entry")
      continue
    fi

    if ! logged_path_matches_active_targets "$logged_target_id"; then
      if [[ -z "$TARGET_FILTER" ]]; then
        info "stale" "$logged_path targets removed app '$logged_target_id'"
      fi
      remaining_entries+=("$logged_entry")
      continue
    fi

    if ! logged_type_matches_filter "$logged_type"; then
      remaining_entries+=("$logged_entry")
      continue
    fi

    local logged_scope
    logged_scope="$(logged_path_scope "$logged_path" "$logged_target_id")"
    if [[ -z "$logged_scope" ]]; then
      warn "unrecognized" "$logged_path (no derivable scope)"
      remaining_entries+=("$logged_entry")
      continue
    fi

    if [[ "$GLOBAL_MODE" == true && "$logged_scope" != "global" ]]; then
      info "skip" "out-of-scope for this update: $logged_path"
      remaining_entries+=("$logged_entry")
      continue
    fi
    if [[ -n "$PROJECT_DIR" && "$logged_scope" != "$PROJECT_DIR" ]]; then
      info "skip" "out-of-scope for this update: $logged_path"
      remaining_entries+=("$logged_entry")
      continue
    fi

    if [[ "$logged_scope" != "global" && ! -d "$logged_scope" ]]; then
      if ! array_has_exact "$logged_scope" ${scope_order[@]+"${scope_order[@]}"}; then
        scope_order+=("$logged_scope")
      fi
      local drop_index=-1
      for (( i = 0; i < ${#dropped_scopes[@]}; i++ )); do
        if [[ "${dropped_scopes[$i]}" == "$logged_scope" ]]; then
          drop_index=$i
          break
        fi
      done
      if [[ $drop_index -ge 0 ]]; then
        dropped_counts[drop_index]=$(( dropped_counts[drop_index] + 1 ))
      else
        dropped_scopes+=("$logged_scope")
        dropped_counts+=(1)
      fi
      if $DRY_RUN; then
        remaining_entries+=("$logged_entry")
      fi
      continue
    fi

    remaining_entries+=("$logged_entry")
    selected_entries+=("$logged_entry")
    if ! array_has_exact "$logged_scope" ${scope_order[@]+"${scope_order[@]}"}; then
      scope_order+=("$logged_scope")
    fi
    if [[ "$logged_scope" != "global" ]]; then
      if ! array_has_exact "$logged_scope" ${UPDATE_TOUCHED_PROJECT_SCOPES[@]+"${UPDATE_TOUCHED_PROJECT_SCOPES[@]}"}; then
        UPDATE_TOUCHED_PROJECT_SCOPES+=("$logged_scope")
      fi
    fi
  done < "$DEPLOYED_ARTIFACTS_LOG"

  for (( i = 0; i < ${#dropped_scopes[@]}; i++ )); do
    if $DRY_RUN; then
      warn "would-drop" "${dropped_scopes[$i]} (project directory missing; ${dropped_counts[$i]} entry(s) kept)"
    else
      warn "drop-scope" "${dropped_scopes[$i]} (project directory missing; ${dropped_counts[$i]} entry(s) dropped)"
    fi
  done

  # Write the drop before the first replay, so the replay's own log appends
  # survive. A dry run keeps the log byte for byte.
  if ! $DRY_RUN && [[ ${#dropped_scopes[@]} -gt 0 ]]; then
    local tmp
    tmp="$(mktemp)"
    if [[ ${#remaining_entries[@]} -gt 0 ]]; then
      printf '%s\n' "${remaining_entries[@]}" > "$tmp"
    fi
    mv "$tmp" "$DEPLOYED_ARTIFACTS_LOG"
  fi

  # Group the selected entries by scope, target, and type.
  local group_keys=()
  local entry=""
  for entry in ${selected_entries[@]+"${selected_entries[@]}"}; do
    local g_path="" g_target="" g_type=""
    IFS=$'\t' read -r g_path g_target g_type _ <<< "$entry"
    local g_scope
    g_scope="$(logged_path_scope "$g_path" "$g_target")"
    local key="${g_scope}"$'\t'"${g_target}"$'\t'"${g_type}"
    if ! array_has_exact "$key" ${group_keys[@]+"${group_keys[@]}"}; then
      group_keys+=("$key")
    fi
  done

  local pair_keys=()
  local pair_types=()
  local pair_names=()
  local skip_groups=()
  local replay_failed=false

  local key=""
  for key in ${group_keys[@]+"${group_keys[@]}"}; do
    local k_scope="" k_target="" k_type=""
    IFS=$'\t' read -r k_scope k_target k_type <<< "$key"

    local group_entries=()
    local e=""
    for e in ${selected_entries[@]+"${selected_entries[@]}"}; do
      local e_path="" e_target="" e_type=""
      IFS=$'\t' read -r e_path e_target e_type _ _ <<< "$e"
      local e_scope
      e_scope="$(logged_path_scope "$e_path" "$e_target")"
      if [[ "$e_scope" == "$k_scope" && "$e_target" == "$k_target" && "$e_type" == "$k_type" ]]; then
        group_entries+=("$e")
      fi
    done

    local has_local=false
    for e in "${group_entries[@]}"; do
      local s_source=""
      IFS=$'\t' read -r _ _ _ s_source _ <<< "$e"
      if [[ "$s_source" == "$REPO_ROOT/"* ]]; then
        has_local=true
        break
      fi
    done

    if [[ "$has_local" != true ]]; then
      info "foreign" "${k_scope} ${k_target} ${k_type} group is deployed from another checkout"
      skip_groups+=("${k_scope}"$'\t'"${k_target}"$'\t'"${k_type}"$'\t'"deployed from another checkout")
      continue
    fi

    local group_names=()
    for e in "${group_entries[@]}"; do
      local n_path="" n_type="" n_source=""
      IFS=$'\t' read -r n_path _ n_type n_source _ <<< "$e"
      if [[ "$n_source" == "$REPO_ROOT/"* && ! -e "$n_source" ]]; then
        warn "orphan" "$n_path (source missing: $n_source)"
      fi
      local derived=""
      if derived="$(logged_source_artifact_name "$n_source" "$n_type" "$known_names")"; then
        if ! array_has_exact "$derived" ${group_names[@]+"${group_names[@]}"}; then
          group_names+=("$derived")
        fi
      fi
    done

    if [[ ${#group_names[@]} -eq 0 ]]; then
      info "skip" "${k_scope} ${k_target} ${k_type}: no replayable artefact names"
      skip_groups+=("${k_scope}"$'\t'"${k_target}"$'\t'"${k_type}"$'\t'"no replayable artefact names")
      continue
    fi

    local pair_key="${k_scope}"$'\t'"${k_target}"
    local pair_index=-1
    local j=0
    for (( j = 0; j < ${#pair_keys[@]}; j++ )); do
      if [[ "${pair_keys[$j]}" == "$pair_key" ]]; then
        pair_index=$j
        break
      fi
    done
    if [[ $pair_index -lt 0 ]]; then
      pair_keys+=("$pair_key")
      pair_types+=("")
      pair_names+=("")
      pair_index=$(( ${#pair_keys[@]} - 1 ))
    fi
    pair_types[pair_index]="$(append_unique_csv "${pair_types[pair_index]}" "$k_type")"
    local name=""
    for name in "${group_names[@]}"; do
      pair_names[pair_index]="$(append_unique_csv "${pair_names[pair_index]}" "$name")"
    done
  done

  local p=0
  for (( p = 0; p < ${#pair_keys[@]}; p++ )); do
    local p_scope="" p_target=""
    IFS=$'\t' read -r p_scope p_target <<< "${pair_keys[$p]}"
    local p_types="${pair_types[$p]}"
    local p_names="${pair_names[$p]}"

    local replay_args=()
    if [[ "$p_scope" == "global" ]]; then
      replay_args+=(--global)
    else
      replay_args+=(--project-dir "$p_scope")
    fi
    replay_args+=(--target "$p_target" --type "$p_types" --only "$p_names")
    if $DRY_RUN; then
      replay_args+=(--dry-run)
    fi
    if $CLEAR_BACKUPS; then
      replay_args+=(--clear-backups)
    fi

    info "replay" "${p_scope} ${p_target} (types: ${p_types}; artefacts: ${p_names})"
    if ! DEPLOYMENT_UPDATE_REPLAY=1 "${BASH_SOURCE[0]}" "${replay_args[@]}"; then
      err "replay" "deployment failed for ${p_scope} ${p_target}"
      replay_failed=true
    fi
  done

  local s=""
  for s in ${scope_order[@]+"${scope_order[@]}"}; do
    local s_drop_index=-1
    for (( i = 0; i < ${#dropped_scopes[@]}; i++ )); do
      if [[ "${dropped_scopes[$i]}" == "$s" ]]; then
        s_drop_index=$i
        break
      fi
    done
    if [[ $s_drop_index -ge 0 ]]; then
      if $DRY_RUN; then
        warn "scope" "${s}: would drop ${dropped_counts[$s_drop_index]} entry(s) (project directory missing)"
      else
        warn "scope" "${s}: dropped ${dropped_counts[$s_drop_index]} entry(s) (project directory missing)"
      fi
      continue
    fi

    local replayed_targets=""
    for (( p = 0; p < ${#pair_keys[@]}; p++ )); do
      local pk_scope="" pk_target=""
      IFS=$'\t' read -r pk_scope pk_target <<< "${pair_keys[$p]}"
      [[ "$pk_scope" == "$s" ]] || continue
      replayed_targets="$(append_unique_csv "$replayed_targets" "$pk_target")"
    done

    local skip_reasons=""
    local skip_entry=""
    for skip_entry in ${skip_groups[@]+"${skip_groups[@]}"}; do
      local sk_scope="" sk_rest=""
      IFS=$'\t' read -r sk_scope sk_rest <<< "$skip_entry"
      local sk_reason="${sk_rest#*$'\t'*$'\t'}"
      [[ "$sk_scope" == "$s" ]] || continue
      skip_reasons="$(append_unique_csv "$skip_reasons" "$sk_reason")"
    done

    local scope_summary=""
    if [[ -n "$replayed_targets" ]]; then
      if $DRY_RUN; then
        scope_summary="would replay ${replayed_targets}"
      else
        scope_summary="replayed ${replayed_targets}"
      fi
    fi
    if [[ -n "$skip_reasons" ]]; then
      if [[ -n "$scope_summary" ]]; then
        scope_summary="${scope_summary}; skipped (${skip_reasons})"
      else
        scope_summary="skipped (${skip_reasons})"
      fi
    fi
    if [[ -z "$scope_summary" ]]; then
      scope_summary="skipped (nothing to replay)"
    fi
    info "scope" "${s}: ${scope_summary}"
  done

  if $replay_failed; then
    return 1
  fi
  return 0
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
# Tests may source this file as a library after setting argv, then stop here.
if [[ "${DEPLOYMENT_SH_SKIP_MAIN:-}" == "1" ]]; then
  if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then
    return 0
  fi
  exit 0
fi

# Every --only name must be one discover_artifacts emits for some type, so a
# typo stops the run before any backup or copy instead of deploying nothing
# for that name. A name that --type filters out is still known.
if [[ -n "$ONLY_FILTER" ]]; then
  _known_names="$(TYPE_FILTER="" discover_artifacts | cut -d'|' -f1)"
  IFS=',' read -ra _only_items <<< "$ONLY_FILTER"
  if [[ ${#_only_items[@]} -gt 0 ]]; then
    for _name in "${_only_items[@]}"; do
      _name="${_name// /}"
      [[ -n "$_name" ]] || continue
      if ! grep -Fqx -- "$_name" <<< "$_known_names"; then
        err "abort" "Unknown artefact name '${_name}' in --only (use a skill directory basename, or an agent or style file basename without its extension)"
        exit 1
      fi
    done
  fi
  unset _known_names _only_items _name
fi

echo ""
echo "Repo root:     $REPO_ROOT"
if [[ -n "$PROJECT_DIR" ]]; then
  echo "Project dir:   $PROJECT_DIR"
elif [[ "$GLOBAL_MODE" == true ]]; then
  echo "Global mode:   enabled"
else
  echo "Home:          $HOME_DIR"
fi
$DRY_RUN && echo "Mode:          DRY RUN (simulated only, no changes written)"
$UNINSTALL && echo "Uninstall:     enabled"
$UPDATE && echo "Update:        enabled"
$CLEAR_BACKUPS && echo "Clear backups: enabled"
[[ -n "$TYPE_FILTER" ]] && echo "Types:         $TYPE_FILTER"
[[ -n "$TARGET_FILTER" ]] && echo "Targets:       $TARGET_FILTER"
[[ -n "$ONLY_FILTER" ]] && echo "Only:          $ONLY_FILTER"
echo "Config:        $DEPLOYMENT_CONF"
echo "Deploy log:    $DEPLOYED_ARTIFACTS_LOG"
if [[ ! -f "$DEPLOYMENT_CONF" && -f "$DEPLOYMENT_CONF_TEMPLATE" ]]; then
  echo "Config source: $DEPLOYMENT_CONF_TEMPLATE (bundled defaults; no home config yet)"
fi
echo ""

# Parse the per-tool deploy config
parse_deployment_conf

# ---------------------------------------------------------------------------
# Update logged scopes before the backup section, so the update run itself
# backs up nothing and each replay performs its own equivalent deploy's backup.
# ---------------------------------------------------------------------------
if $UPDATE; then
  update_rc=0
  update_logged_artifacts || update_rc=$?
  echo ""
  report_unlogged_agent_files
  echo ""
  echo "Done."
  exit "$update_rc"
fi

# ---------------------------------------------------------------------------
# Backup activated targets only (disabled in project-dir mode)
# ---------------------------------------------------------------------------
if [[ -n "$PROJECT_DIR" ]]; then
  info "skip" "Backups are disabled in project-dir mode"
  echo ""
elif $BACKUP_CLEANUP_ONLY; then
  echo "Clearing managed backups for activated target directories..."
  echo ""
  clear_backups_for_active_targets
  echo ""
  print_summary
  echo ""
  echo "Done."
  exit 0
else
  echo "Backing up activated target directories..."
  echo ""

  declare -a backed_up=()
  for target in "${APP_TARGETS[@]}"; do
    IFS='|' read -r app_id _label base_dir <<< "$target"
    # Each backup_roots entry is "path|backup_name". An empty backup_name
    # falls back to basename(path). Override the name only when the basename
    # isn't tool-distinctive — see the header comment for context.
    backup_roots=("$base_dir|")
    if [[ "$app_id" == "antigravity" ]]; then
      backup_roots=("${ANTIGRAVITY_TREE_DIR}|")
    elif [[ "$app_id" == "opencode" ]]; then
      backup_roots=("${OPENCODE_DIR}|.opencode-config")
    elif [[ "$app_id" == "vscode" ]]; then
      backup_roots=("${VSCODE_COPILOT_DIR}|" "${VSCODE_PROMPTS_DIR}|.vscode-prompts")
    fi

    for backup_root_entry in "${backup_roots[@]}"; do
      local_backup_root="${backup_root_entry%%|*}"
      local_backup_name="${backup_root_entry#*|}"
      if [[ ${#backed_up[@]} -eq 0 ]] || ! array_has_exact "$local_backup_root" "${backed_up[@]}"; then
        if $CLEAR_BACKUPS; then
          clear_old_backups_for_app_dir "$local_backup_root" "$local_backup_name"
        fi
        if [[ "$NO_SCOPE_UNINSTALL" == true && "$CLEAR_BACKUPS" == true ]]; then
          info "skip" "Fresh backup disabled for no-scope --clear-backups --uninstall"
        else
          backup_app_dir "$local_backup_root" "$local_backup_name"
        fi
        backed_up+=("$local_backup_root")
      fi
    done
  done

  echo ""
fi

if $UNINSTALL; then
  uninstall_logged_artifacts
  echo ""
  report_unlogged_agent_files
  echo ""
  print_summary
  echo ""
  echo "Done."
  exit 0
fi

# ---------------------------------------------------------------------------
# Discover artifacts
# ---------------------------------------------------------------------------
echo "Discovering artifacts..."
echo ""

ARTIFACTS=()
while IFS= read -r line; do
  [[ -n "$line" ]] && ARTIFACTS+=("$line")
done < <(discover_artifacts)

if [[ -n "$ONLY_FILTER" && ${#ARTIFACTS[@]} -gt 0 ]]; then
  _only_filtered=()
  for _entry in "${ARTIFACTS[@]}"; do
    IFS='|' read -r _only_name _only_type _only_rel <<< "$_entry"
    if matches_filter "$_only_name" "$ONLY_FILTER"; then
      _only_filtered+=("$_entry")
    fi
  done
  ARTIFACTS=()
  if [[ ${#_only_filtered[@]} -gt 0 ]]; then
    ARTIFACTS=("${_only_filtered[@]}")
  fi
  unset _only_filtered _entry _only_name _only_type _only_rel
fi

if [[ ${#ARTIFACTS[@]} -eq 0 ]]; then
  warn "empty" "No artifacts found matching the given filters"
  echo ""
  report_unlogged_agent_files
  echo ""
  echo "Done (nothing to deploy)."
  exit 0
fi

echo "  Found ${#ARTIFACTS[@]} artifact(s):"
for entry in "${ARTIFACTS[@]}"; do
  IFS='|' read -r name type _rel <<< "$entry"
  printf "    \033[36m%-30s\033[0m %s\n" "$name" "$type"
done
echo ""

# ---------------------------------------------------------------------------
# Ensure base directories exist for activated targets
# ---------------------------------------------------------------------------
for target in "${APP_TARGETS[@]}"; do
  IFS='|' read -r _id _label base_dir <<< "$target"
  ensure_dir "$base_dir"
done

echo ""
echo "Installing artifacts..."
echo ""

for entry in "${ARTIFACTS[@]}"; do
  IFS='|' read -r name type rel_path <<< "$entry"
  source_abs="${REPO_ROOT}/${rel_path}"
  printf "  \033[1m%s\033[0m (%s)\n" "$name" "$type"

  for target in "${APP_TARGETS[@]}"; do
    IFS='|' read -r app_id _ base_dir <<< "$target"

    # Check the deploy config's disallow rules
    if is_disallowed "$app_id" "$rel_path"; then
      info "disallow" "[$name] excluded for $app_id (deploy config)"
      continue
    fi

    install_for_app "$app_id" "$base_dir" "$name" "$type" "$source_abs" "$rel_path"
  done

  echo ""
done

echo ""
report_unlogged_agent_files
echo ""
print_summary
echo ""
echo "Done."
