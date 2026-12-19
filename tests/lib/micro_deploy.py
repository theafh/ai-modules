"""Per-pass micro-deployment for behavioral eval workers.

Builds a real deploy-script layout into a scratch home that hides the user's
deployed skills and agents, runs print-mode workers against that layout with
streaming output, and classifies artefact-file reads, a spawned helper's
included, as in-set or out-of-set.

No model call happens inside the unit tests; live runners call ``run_worker``.
"""

from __future__ import annotations

import filecmp
import json
import glob
import os
import pathlib
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from collections import Counter
from dataclasses import asdict, dataclass, field
from typing import Any

import vendor
from worker_io import as_text

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
DEPLOY_SCRIPT = REPO_ROOT / "deployment" / "deployment.sh"
DEPLOY_CONF_TEMPLATE = (
    REPO_ROOT / "deployment" / "ai_asset_deploy.conf.template"
)
DEPLOY_BASH = "/bin/bash"
PLUGINS_ROOT = REPO_ROOT / "plugins"
STYLES_ROOT = REPO_ROOT / "styles"

# Worker vendor name -> the deployment.sh target id that installs its layout.
# DeepSeek runs OpenCode, so it deploys through the `opencode` target.
_DEPLOY_TARGETS = {
    "claude": "claude",
    "cursor": "cursor",
    "deepseek": "opencode",
}

# Vendor discovery layouts, including every skill directory Cursor reads beside
# its own. A fixture tree inside the sandbox project is in set by location, and
# the checkout's own artefact sources are matched by _is_checkout_artefact.
_ARTEFACT_PATH_RE = re.compile(
    r"(?:^|/)(?:\.cursor|\.claude|\.agents|\.codex|\.grok|"
    r"\.config/opencode|\.opencode)/"
    r"(?:skills(?:/[^/\s\"']+)+|agents/[^/\s\"']+\.md|"
    r"output-styles/[^/\s\"']+\.md|rules/[^/\s\"']+\.mdc)"
)

# A vendor `agents/` or `skills/` directory itself, or a one-level glob over it,
# as `ls ~/.claude/agents` or `ls ~/.claude/skills/*` reads it. A listing names
# every deployed role or skill there, so on a resolved path it counts as an
# artefact read. _ARTEFACT_PATH_RE stays name-bound because it also guards the
# unresolved-fragment branch, where a bare directory behind an undefined
# variable is too weak a signal to fail closed.
_ARTEFACT_DIR_RE = re.compile(
    r"(?:^|/)(?:\.cursor|\.claude|\.agents|\.codex|\.grok|"
    r"\.config/opencode|\.opencode)/(?:agents|skills|output-styles)"
    r"(?:/\*?)?/?$"
)

# Shell-command path extraction. A command is cut at whitespace, quotes, and
# shell punctuation, so each fragment is one candidate path and `$VAR/...`
# never leaves a truncated `/...` behind. A colon cuts only where a new
# absolute or `~` path starts after it, as in `PATH=/a:/b`; elsewhere it stays
# inside the fragment, so a ledger label such as `find:alpha` in a path keeps
# that path's literal prefix. A fragment that keeps an unexpanded
# `$NAME` or a leading `~` is collected whole and fails closed; a `$` that is
# not followed by a name (a regex anchor, say) is not a variable.
_SHELL_VAR_RE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)")
_TILDE_RE = re.compile(r"(^|[\s=:\"'(])~(?=/|$|[\s\"';)|&])")
_SHELL_SPLIT_RE = re.compile(r"[\s;|&<>()`'\"=]+|:+(?=[/~])")
_UNEXPANDED_RE = re.compile(r"\$[A-Za-z_{(]")

# The parts of a command that change how its later words resolve, read left to
# right: a directory change in command position (`echo cd /x` moves nothing), a
# simple assignment, bare or after a declaration builtin, and a subshell
# opening or closing, which scopes both. An assignment from a command
# substitution, or with an empty value, records nothing, so a name it sets stays
# unexpanded. _shell_structure decides which matches are real: one inside
# quotes is text, and a parenthesis or backtick counts only where it opens or
# closes a level.
_SHELL_EVENT_RE = re.compile(
    r"(?:(?:\A|(?<=[;&|(\n{`]))[ \t]*|(?<=\bthen)[ \t]+|(?<=\bdo)[ \t]+"
    r"|(?<=\belse)[ \t]+)"
    r"(?P<verb>cd|pushd|popd)\b(?:[ \t]+(?:-[LPe@]+|--))*"
    r"(?:[ \t]+(?P<target>\"[^\"]*\"|'[^']*'|[^\s;&|()`<>]+))?"
    r"|(?:\A|(?<=[\s;&|(`{]))"
    r"(?:(?P<builtin>export|local|declare|typeset|readonly)[ \t]+(?:-\w+[ \t]+)*)?"
    r"(?P<name>[A-Za-z_]\w*)=(?!\$\(|`)"
    r"(?P<value>\"[^\"]*\"|'[^']*'|[^\s;&|()`<>]+)"
    r"|(?P<open>\$\(|\()"
    r"|(?P<close>\))"
    r"|(?P<tick>`)"
)
_HEREDOC_RE = re.compile(r"<<(-?)[ \t]*(['\"]?)([A-Za-z_][\w.-]*)\2")
# What may follow an assignment for it to outlast its statement: only more
# assignments, then the statement's end. `NAME=value cmd` sets NAME for cmd
# alone, the way the shell scopes a prefix assignment.
_STATEMENT_END_RE = re.compile(
    r"(?:[ \t]+[A-Za-z_]\w*=(?:\"[^\"]*\"|'[^']*'|[^\s;&|()`<>]*))*"
    r"[ \t]*(?:\Z|[;&|\n)}])"
)

# Tool arguments: where a glob or grep is rooted, and the pattern joined onto it.
_TOOL_DIR_KEYS = ("path", "target_directory", "targetDirectory")
_TOOL_GLOB_KEYS = ("pattern", "glob", "globPattern", "glob_pattern")

# Cursor's print mode keeps a spawned helper's own tool calls out of the
# parent's stream. The CLI writes every chat's transcript under the worker's
# HOME instead, one JSONL file per chat at
# .cursor/projects/<workspace>/agent-transcripts/<chat-id>/<chat-id>.jsonl,
# where a helper's chat id is the agentId in the parent's Task result
# (agent 2026.10.01, observed 9 October 2026). HOME is the scratch home, so
# every transcript there belongs to this pass. Claude needs no such step: its
# stream carries a helper's tool calls, marked with parent_tool_use_id.
_CURSOR_TRANSCRIPT_ROOTS = ".cursor/projects/*/agent-transcripts"

# Cursor runs every shell command from a snapshot of a login shell it starts
# under the worker's HOME (agent 2026.10.01, observed 9 October 2026). Under
# the scratch home that login shell skips the operator's own profile, and on
# macOS /etc/zprofile's path_helper then puts /usr/bin and /bin first, so
# `bash` resolved to the stock 3.2 and a bundled script that needs a newer
# bash failed where the operator's PATH would have found one. Each login
# profile in the scratch home therefore puts back the PATH the worker was
# launched with, which run_worker passes in WORKER_PATH_VAR. A Claude worker
# runs under the same scratch home, so it gets the same profiles and variable.
WORKER_PATH_VAR = "MICRO_DEPLOY_PATH"
_LOGIN_PROFILES = (".zprofile", ".bash_profile", ".profile")
_LOGIN_PROFILE_BODY = """\
# Written by tests/lib/micro_deploy.py. A login shell under this scratch home
# skips the operator's own profile, so put back the PATH the eval worker was
# launched with.
if [ -n "${MICRO_DEPLOY_PATH:-}" ]; then
  export PATH="$MICRO_DEPLOY_PATH"
fi
"""


@dataclass
class ToolRecord:
    """Vendor-neutral tool call extracted from a stream-json turn.

    ``tool_class`` comes from ``vendor.WITHHELD_TOOL_CLASSES`` or is ``other``.
    ``name`` is the tool name exactly as the stream records it. ``input`` keeps
    the stream's own args mapping, so the two vendors' keys differ there.
    ``result_text`` is a string in each vendor's own rendering, and ``failed``
    is the vendor-neutral failure bit parity compares.
    """

    name: str
    input: dict[str, Any] = field(default_factory=dict)
    failed: bool = False
    tool_class: str = "other"
    helper: str | None = None
    result_text: str = ""
    parent_tool_use_id: str | None = None
    tool_use_id: str | None = None


@dataclass
class StreamParse:
    """Final message, session id, tool records, and offered classes.

    ``offered_classes`` is ``None`` when the vendor's stream lists no tools,
    as Cursor's init record does, and a class list when Claude's init record
    carries its tool list. ``failed_turn`` marks an OpenCode stream that
    carried an error event or never emitted a clean ``step_finish``.
    """

    final_message: str = ""
    session_id: str | None = None
    tools: list[ToolRecord] = field(default_factory=list)
    offered_classes: list[str] | None = None
    failed_turn: bool = False


@dataclass
class WorkerRunResult:
    """Exit code, final response text, stderr, and read provenance.

    ``tools`` is the provenance list ``paths_from_tools`` reads, with a Cursor
    helper's transcript calls included. ``stream_tools`` is only the records
    the turn's own stream carried, which a runner that keeps a tool record
    writes to ``tool_calls.jsonl``. When any turn of a pass fails a read check,
    ``write_failed_read_tool_calls`` writes every turn's ``tools`` there
    instead, so the commands behind the failure survive the scratch home.
    """

    returncode: int
    stdout: str
    stderr: str
    read_paths: list[str]
    out_of_set_paths: list[str]
    inside_checkout_paths: list[str] = field(default_factory=list)
    harness_copy_paths: list[str] = field(default_factory=list)
    session_id: str | None = None
    tools: list[ToolRecord] = field(default_factory=list)
    stream_tools: list[ToolRecord] = field(default_factory=list)
    offered_classes: list[str] | None = None
    provenance_failure: str | None = None


@dataclass
class MicroDeployHandle:
    """Closeable handle for one pass's micro-deployment."""

    vendor: str
    scratch_home: pathlib.Path
    sandbox_project: pathlib.Path
    path_map: dict[str, pathlib.Path]
    env: dict[str, str]
    workspace: pathlib.Path
    _closed: bool = False

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        _unlink_library_links(self.scratch_home)
        shutil.rmtree(self.scratch_home, ignore_errors=True)

    def __enter__(self) -> MicroDeployHandle:
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()


def discover_artefact_index() -> dict[str, tuple[str, pathlib.Path]]:
    """Map artefact name → (type, source path) the way discover_artifacts does."""

    index: dict[str, tuple[str, pathlib.Path]] = {}
    if PLUGINS_ROOT.is_dir():
        for plugin_dir in sorted(PLUGINS_ROOT.iterdir()):
            if not plugin_dir.is_dir():
                continue
            skills = plugin_dir / "skills"
            if skills.is_dir():
                for skill_dir in sorted(skills.iterdir()):
                    if (skill_dir / "SKILL.md").is_file():
                        index[skill_dir.name] = ("skill", skill_dir)
            agents = plugin_dir / "agents"
            if agents.is_dir():
                for agent_file in sorted(agents.iterdir()):
                    if not agent_file.is_file():
                        continue
                    if agent_file.name.startswith("."):
                        continue
                    if agent_file.name.lower().startswith("readme"):
                        continue
                    index[agent_file.stem] = ("agent", agent_file)
    if STYLES_ROOT.is_dir():
        for style_file in sorted(STYLES_ROOT.glob("*.md")):
            if style_file.name.startswith("."):
                continue
            if style_file.name.lower().startswith("readme"):
                continue
            index[style_file.stem] = ("style", style_file)
    return index


def source_roots_for(names: list[str]) -> list[pathlib.Path]:
    """Resolve declared artefact names to source trees for the cache key."""

    index = discover_artefact_index()
    roots: list[pathlib.Path] = []
    seen: set[pathlib.Path] = set()
    for name in names:
        entry = index.get(name)
        if entry is None:
            raise KeyError(f"unknown artefact name for micro-deploy: {name}")
        source = entry[1]
        resolved = source.resolve()
        if resolved not in seen:
            seen.add(resolved)
            roots.append(source)
    return roots


def _seed_home_conf(scratch_home: pathlib.Path, style_names: list[str]) -> None:
    """Write the scratch home's per-tool config from the committed template.

    The Claude style arm reads a ``style:<name>`` line to set ``outputStyle``,
    so a pass that deploys a style names it here. Without this seeding the
    scratch home would fall back to the template, which carries no style rule,
    and the style would deploy without ``outputStyle``.
    """

    state_dir = scratch_home / ".ai_asset_deploy"
    state_dir.mkdir(parents=True, exist_ok=True)
    conf = state_dir / "config"
    conf.write_text(DEPLOY_CONF_TEMPLATE.read_text())
    if style_names:
        with conf.open("a") as handle:
            for tool_id in ("claude", "opencode"):
                handle.write(f"\n#{tool_id}\n")
                for style_name in style_names:
                    handle.write(f"style:{style_name}\n")


def _run_deploy(
    *,
    args: list[str],
    home: pathlib.Path,
    log_path: pathlib.Path,
) -> None:
    env = os.environ.copy()
    env["HOME"] = str(home)
    env["DEPLOYED_ARTIFACTS_LOG"] = str(log_path)
    result = subprocess.run(
        [DEPLOY_BASH, str(DEPLOY_SCRIPT), *args],
        cwd=str(REPO_ROOT),
        env=env,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        blob = (result.stdout + "\n" + result.stderr).strip()
        raise RuntimeError(
            f"micro-deploy failed (rc={result.returncode}): {blob[:800]}"
        )


def _deployed_path(
    vendor_name: str,
    name: str,
    art_type: str,
    scratch_home: pathlib.Path,
    sandbox_project: pathlib.Path,
) -> pathlib.Path:
    if art_type == "skill":
        if vendor_name == "deepseek":
            return (
                scratch_home
                / ".config"
                / "opencode"
                / "skills"
                / name
                / "SKILL.md"
            )
        root = ".cursor" if vendor_name == "cursor" else ".claude"
        return scratch_home / root / "skills" / name / "SKILL.md"
    if art_type == "agent":
        if vendor_name == "deepseek":
            return (
                scratch_home / ".config" / "opencode" / "agents" / f"{name}.md"
            )
        if vendor_name == "cursor":
            return sandbox_project / ".cursor" / "agents" / f"{name}.md"
        return scratch_home / ".claude" / "agents" / f"{name}.md"
    if art_type == "style":
        if vendor_name == "deepseek":
            return (
                sandbox_project / ".opencode" / "output-styles" / f"{name}.md"
            )
        if vendor_name == "cursor":
            return sandbox_project / ".cursor" / "rules" / f"{name}.mdc"
        return sandbox_project / ".claude" / "output-styles" / f"{name}.md"
    raise ValueError(f"unsupported artefact type: {art_type}")


def _build_env(
    vendor_name: str,
    scratch_home: pathlib.Path,
    sandbox_project: pathlib.Path,
) -> dict[str, str]:
    env = vendor.worker_env(vendor_name)
    # The runner's own PWD and OLDPWD name the checkout it was launched from,
    # and a worker that echoes either one learns where the repository lives.
    # The worker starts in the sandbox project, so PWD names that directory
    # and OLDPWD is dropped.
    env.pop("OLDPWD", None)
    env["PWD"] = str(sandbox_project)
    # Every vendor runs under the scratch home, so `~` in a worker's shell
    # resolves inside the micro-deployment and the operator's deployed
    # artefacts stay out of reach. On Claude, CLAUDE_CONFIG_DIR and
    # `~/.claude` are then the same directory.
    env["HOME"] = str(scratch_home)
    if vendor_name == "deepseek":
        # OpenCode resolves its config, data, cache, state, and runtime
        # directories through XDG, so pin every one under the scratch home
        # instead of inheriting the host's.
        env["XDG_CONFIG_HOME"] = str(scratch_home / ".config")
        env["XDG_DATA_HOME"] = str(scratch_home / ".local" / "share")
        env["XDG_CACHE_HOME"] = str(scratch_home / ".cache")
        env["XDG_STATE_HOME"] = str(scratch_home / ".local" / "state")
        env["XDG_RUNTIME_DIR"] = str(scratch_home / "run")
    if vendor_name != "cursor":
        env["CLAUDE_CONFIG_DIR"] = str(scratch_home / ".claude")
        env["CLAUDE_SECURESTORAGE_CONFIG_DIR"] = ""
    return env


def _write_login_profiles(scratch_home: pathlib.Path) -> None:
    for name in _LOGIN_PROFILES:
        (scratch_home / name).write_text(_LOGIN_PROFILE_BODY)


# The top-level ``Library`` entries the scratch home links into the real
# ``~/Library``. ``Keychains`` carries the vendor login and is always enrolled;
# a sub-path a hardened acceptance measurement adds outside the app-state trees
# joins this same set. Every enrolled name follows one when-present rule: its
# link is created only when the real ``~/Library/<name>`` exists.
_LIBRARY_LINK_NAMES: list[str] = ["Keychains"]


def _real_home() -> pathlib.Path:
    """The real home directory the scratch home links its login state from."""

    return pathlib.Path.home()


def _link_keychains(scratch_home: pathlib.Path) -> None:
    """Give the scratch home a real ``Library`` holding the enrolled links.

    The Cursor CLI reads its login through ``/usr/bin/security``, and the
    Claude CLI reads its ``Claude Code-credentials`` item the same way. Both
    look in ``Library/Keychains``, so linking that one entry restores the
    login without exposing any other app's data under the real ``Library``.
    """

    library = scratch_home / "Library"
    library.mkdir(parents=True, exist_ok=True)
    for name in _LIBRARY_LINK_NAMES:
        target = _real_home() / "Library" / name
        link = library / name
        if not target.exists() or link.exists() or link.is_symlink():
            continue
        link.symlink_to(target, target_is_directory=True)


def _unlink_library_links(scratch_home: pathlib.Path) -> None:
    """Remove every enrolled top-level ``Library`` link before the tree goes."""

    library = scratch_home / "Library"
    for name in _LIBRARY_LINK_NAMES:
        link = library / name
        if not link.is_symlink():
            continue
        try:
            link.unlink()
        except OSError:
            pass


def _git_dir_for(project: pathlib.Path) -> tuple[pathlib.Path, pathlib.Path] | None:
    """Return (worktree_root, git_dir) for a project inside a git worktree.

    A regular repository carries a ``.git`` directory. A linked worktree
    carries a ``.git`` file naming its gitdir, which may be relative. Returns
    None outside git, so a plain sandbox project is left untouched.
    """

    current = project.resolve()
    while True:
        dotgit = current / ".git"
        if dotgit.is_dir():
            return current, dotgit
        if dotgit.is_file():
            try:
                text = dotgit.read_text(encoding="utf-8", errors="replace")
            except OSError:
                return None
            for line in text.splitlines():
                if line.startswith("gitdir:"):
                    target = line.split(":", 1)[1].strip()
                    if not target:
                        return None
                    git_dir = pathlib.Path(target)
                    if not git_dir.is_absolute():
                        git_dir = current / git_dir
                    return current, git_dir.resolve()
            return None
        if current.parent == current:
            return None
        current = current.parent


def _hide_from_git_status(project: pathlib.Path, path: pathlib.Path) -> None:
    """Add a harness-written file to the sandbox repo's local git exclude.

    The DeepSeek provider config is written into the sandbox project so
    OpenCode finds it, but it is harness infrastructure rather than a change
    the worker made. Excluding it through ``.git/info/exclude`` keeps
    whole-tree ``git status`` graders honest and stops a commit skill's
    ``git add -A`` from committing the harness config into the fixture.
    """

    found = _git_dir_for(project)
    if found is None:
        return
    worktree_root, git_dir = found
    try:
        rel = path.resolve().relative_to(worktree_root)
    except ValueError:
        return
    rel_posix = rel.as_posix()
    if not rel_posix:
        return
    exclude = git_dir / "info" / "exclude"
    try:
        existing = exclude.read_text(encoding="utf-8") if exclude.is_file() else ""
    except OSError:
        return
    lines = existing.splitlines()
    if rel_posix in lines:
        return
    try:
        exclude.parent.mkdir(parents=True, exist_ok=True)
        separator = "" if not existing or existing.endswith("\n") else "\n"
        exclude.write_text(
            existing + separator + rel_posix + "\n", encoding="utf-8"
        )
    except OSError:
        return


def _preflight_auth(
    vendor_name: str, bin_name: str, model: str, env: dict[str, str]
) -> None:
    prompt = "Reply with exactly: PROBE_OK"
    chosen = vendor.config(vendor_name)
    if chosen.name == "deepseek":
        probe = vendor.build_print_cmd(
            vendor=vendor_name,
            bin=bin_name,
            model=model,
            prompt=prompt,
            output_format="json",
        )
        # The probe reads the pass's canonical <sandbox>/.opencode/opencode.json,
        # so it runs in the sandbox project rather than /tmp.
        cwd = env.get("PWD") or "/tmp"
        try:
            result = subprocess.run(
                probe,
                cwd=cwd,
                env=env,
                capture_output=True,
                text=True,
                timeout=90,
            )
        except (OSError, subprocess.SubprocessError) as err:
            sys.exit(f"auth pre-flight could not launch `opencode run`: {err}")

        parsed = parse_stream_json("deepseek", result.stdout)
        if result.returncode == 0 and "PROBE_OK" in parsed.final_message:
            return

        blob = (result.stdout + result.stderr).strip()
        secret = os.environ.get("EVAL_DEEPSEEK_API_KEY", "")
        if secret:
            blob = blob.replace(secret, "***")
        remedy = (
            "Set EVAL_DEEPSEEK_BASE_URL and EVAL_DEEPSEEK_API_KEY for the "
            "deepseek provider, then re-run."
        )
        sys.exit(
            "auth pre-flight failed against the micro-deployment environment "
            f"(probe rc={result.returncode}). The CLI said:\n{blob}\n{remedy}"
        )

    probe = vendor.build_print_cmd(
        vendor=vendor_name,
        bin=bin_name,
        model=model,
        prompt=prompt,
        output_format="text",
    )
    try:
        result = subprocess.run(
            probe,
            cwd="/tmp",
            env=env,
            capture_output=True,
            text=True,
            timeout=90,
        )
    except (OSError, subprocess.SubprocessError) as err:
        sys.exit(f"auth pre-flight could not launch `{bin_name} -p`: {err}")

    if result.returncode == 0 and "PROBE_OK" in result.stdout:
        return

    blob = (result.stdout + result.stderr).strip()
    if chosen.name == "cursor":
        remedy = (
            "The scratch home borrows the Cursor login through its "
            "`Library/Keychains` link, so run `agent login` in an interactive "
            "terminal, or export CURSOR_API_KEY where the login lives "
            "elsewhere on this platform."
        )
    else:
        remedy = (
            "The scratch CLAUDE_CONFIG_DIR reads the stored login, so re-auth "
            "with `claude auth login` or set a headless token (tests/CLAUDE.md, "
            "`### Worker auth`)."
        )
    sys.exit(
        "auth pre-flight failed against the micro-deployment environment "
        f"(probe rc={result.returncode}). The CLI said:\n{blob}\n{remedy}"
    )


def micro_deploy(
    vendor_name: str,
    artefact_names: list[str],
    sandbox_project: pathlib.Path,
    *,
    bin_name: str | None = None,
    model: str = "",
    preflight: bool = True,
    withheld_plan: vendor.WithheldPlan | None = None,
) -> MicroDeployHandle:
    """Deploy declared artefacts into a scratch home + sandbox project.

    Skills (and Claude agents) land under the scratch home via ``--global``.
    Cursor agents and style rules, and Claude output styles with project
    ``outputStyle``, land under ``sandbox_project`` via ``--project-dir``.
    DeepSeek writes its generated provider config to
    ``<sandbox>/.opencode/opencode.json``, merging deploy-written
    ``instructions`` and any withheld permission rules from ``withheld_plan``.
    """

    chosen = vendor.config(vendor_name)
    sandbox_project = pathlib.Path(sandbox_project).resolve()
    if not sandbox_project.is_dir():
        raise NotADirectoryError(
            f"micro-deploy requires an existing sandbox project: {sandbox_project}"
        )

    names = list(dict.fromkeys(artefact_names))
    index = discover_artefact_index()
    typed: list[tuple[str, str, pathlib.Path]] = []
    for name in names:
        entry = index.get(name)
        if entry is None:
            raise KeyError(f"unknown artefact name for micro-deploy: {name}")
        typed.append((name, entry[0], entry[1]))

    scratch_home = pathlib.Path(
        tempfile.mkdtemp(prefix=f"micro_deploy_{chosen.name}_")
    )
    log_path = scratch_home / ".ai_asset_deploy" / "deployed.log"
    style_names = [name for name, art_type, _source in typed if art_type == "style"]
    try:
        _link_keychains(scratch_home)
        _write_login_profiles(scratch_home)
        _seed_home_conf(scratch_home, style_names)

        path_map: dict[str, pathlib.Path] = {}
        if names:
            only = ",".join(names)
            common = [
                "--target",
                _DEPLOY_TARGETS[chosen.name],
                "--only",
                only,
            ]

            # User-level layout: skills always; Claude and OpenCode agents load
            # from the config dir.
            global_types = ["skill"]
            if chosen.name in ("claude", "deepseek"):
                global_types.append("agent")
            _run_deploy(
                args=["--global", "--type", ",".join(global_types), *common],
                home=scratch_home,
                log_path=log_path,
            )

            # Project-scoped layout: Cursor agents + styles; Claude styles.
            if chosen.name == "cursor":
                project_types = ["agent", "style"]
            else:
                project_types = ["style"]
            _run_deploy(
                args=[
                    "--project-dir",
                    str(sandbox_project),
                    "--type",
                    ",".join(project_types),
                    *common,
                ],
                home=scratch_home,
                log_path=log_path,
            )
            for name, art_type, _source in typed:
                path_map[name] = _deployed_path(
                    chosen.name, name, art_type, scratch_home, sandbox_project
                )

        # Each log line carries the artefact's absolute source path inside the
        # checkout, and the worker can list its scratch home, so the log goes
        # before any worker starts.
        log_path.unlink(missing_ok=True)

        if chosen.name == "deepseek":
            config_path = sandbox_project / ".opencode" / "opencode.json"
            config_existed = config_path.exists()
            vendor.write_deepseek_config(
                config_path,
                model=model or None,
                deny_rules=(
                    withheld_plan.opencode_denies if withheld_plan else None
                ),
            )
            if not config_existed:
                _hide_from_git_status(sandbox_project, config_path)

        env = _build_env(chosen.name, scratch_home, sandbox_project)
        handle = MicroDeployHandle(
            vendor=chosen.name,
            scratch_home=scratch_home,
            sandbox_project=sandbox_project,
            path_map=path_map,
            env=env,
            workspace=sandbox_project,
        )
        if preflight:
            _preflight_auth(
                chosen.name,
                bin_name or chosen.bin,
                model,
                env,
            )
        return handle
    except BaseException:
        # BaseException, because a failed preflight leaves through sys.exit and
        # the scratch home (with its Keychains link) must not outlive it.
        _unlink_library_links(scratch_home)
        shutil.rmtree(scratch_home, ignore_errors=True)
        raise


def preflight_auth(vendor_name: str, bin_name: str, model: str = "") -> None:
    """Probe one live worker call in a micro-deployment environment.

    Runners call this once before their first pass. It builds the same
    scratch-home environment every pass uses (no artefacts deployed), so a
    login that the scratch home cannot reach stops the run with the CLI's own
    message instead of failing every pass as a worker that did not complete.
    """

    probe_project = pathlib.Path(tempfile.mkdtemp(prefix="micro_deploy_probe_"))
    try:
        handle = micro_deploy(
            vendor_name,
            [],
            probe_project,
            bin_name=bin_name,
            model=model,
            preflight=True,
        )
        handle.close()
    finally:
        shutil.rmtree(probe_project, ignore_errors=True)


def overlay_fixture_edits(
    deploy: MicroDeployHandle, name: str, fixture_dir: pathlib.Path
) -> list[str]:
    """Copy a fixture's edits of a declared skill onto its deployed copy.

    A fixture that changes how the skill under test behaves, such as one that
    stubs a bundled script to fail, stages an edited copy of the skill. The
    worker still loads the deployed copy the path map names, so every file
    whose content the edited copy adds or changes relative to the skill's
    checkout source is copied over the deployed skill directory, keeping its
    mode. Every other deployed file stays as the deploy script wrote it, and
    a copy that matches the source overlays nothing. Python bytecode stays
    out, as the deploy script prunes it. Returns the overlaid paths relative
    to the skill directory.
    """

    entry = discover_artefact_index().get(name)
    if entry is None or entry[0] != "skill" or name not in deploy.path_map:
        raise ValueError(
            f"overlay needs a skill this micro-deployment declared: {name}"
        )
    source = entry[1]
    fixture_dir = pathlib.Path(fixture_dir)
    if not fixture_dir.is_dir():
        raise NotADirectoryError(f"fixture skill copy not found: {fixture_dir}")
    deployed_dir = deploy.path_map[name].parent

    overlaid: list[str] = []
    for path in sorted(fixture_dir.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(fixture_dir)
        if "__pycache__" in rel.parts or path.suffix == ".pyc":
            continue
        original = source / rel
        if original.is_file() and filecmp.cmp(original, path, shallow=False):
            continue
        dest = deployed_dir / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, dest)
        overlaid.append(rel.as_posix())
    return overlaid


def _render_value(value: Any) -> str:
    """Render one stream value as text, keeping strings verbatim."""

    if isinstance(value, str):
        return value
    if value is None:
        return ""
    if isinstance(value, (dict, list)):
        return json.dumps(value, sort_keys=True)
    return str(value)


def _render_claude_content(value: Any) -> str:
    """Render a ``tool_result`` content value as text."""

    if isinstance(value, list):
        parts: list[str] = []
        for item in value:
            if isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
            else:
                parts.append(_render_value(item))
        return "\n".join(part for part in parts if part)
    return _render_value(value)


def _render_cursor_result(result: Any) -> str:
    """Render a Cursor ``result`` object, naming a refusal or error."""

    if not isinstance(result, dict):
        return _render_value(result)
    if "success" in result:
        rendered = _render_value(result["success"])
        return rendered or "success"
    for refusal in ("permissionDenied", "writePermissionDenied"):
        if refusal in result:
            detail = _render_value(result[refusal])
            return f"{refusal}: {detail}" if detail else refusal
    if "error" in result:
        error = result["error"]
        if isinstance(error, dict):
            for key in ("message", "text", "error"):
                if isinstance(error.get(key), str) and error[key]:
                    return error[key]
        return _render_value(error) or "error"
    return json.dumps(result, sort_keys=True)


def _helper_name(tool_class: str, args: dict[str, Any]) -> str | None:
    if tool_class != "spawn":
        return None
    for key in ("subagent_type", "subagentType", "agent"):
        value = args.get(key)
        if isinstance(value, str) and value:
            return value
        if isinstance(value, dict):
            # Cursor 2026.10.22 records a named role as
            # {"custom": {"name": "<role>"}}; an earlier build used a string.
            for nested in ("name", "custom"):
                inner = value.get(nested)
                if isinstance(inner, str) and inner:
                    return inner
                if isinstance(inner, dict):
                    name = inner.get("name")
                    if isinstance(name, str) and name:
                        return name
    return None


def parse_stream_json(vendor_name: str, text: str) -> StreamParse:
    """Parse one vendor's stream-json stdout into message, session, tools.

    Each tool call yields one vendor-neutral ``ToolRecord``. Claude pairs a
    ``tool_use`` block with the ``tool_result`` whose ``tool_use_id`` matches
    its ``id``; Cursor reads its ``completed`` ``tool_call`` records. The final
    message is the closing ``result`` record's ``result`` field on both
    vendors. Claude's init record also yields the classes on its tool list;
    Cursor's init lists no tools, so it yields none.
    """

    chosen = vendor.config(vendor_name)
    parsed = StreamParse()
    claude_index: dict[str, ToolRecord] = {}
    clean_step_finish = False
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or not line.startswith("{"):
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(event, dict):
            continue

        event_type = event.get("type")
        if event_type == "result":
            result_text = event.get("result")
            if isinstance(result_text, str):
                parsed.final_message = result_text
            sid = event.get("session_id")
            if isinstance(sid, str):
                parsed.session_id = sid
            continue

        if event_type == "system" and event.get("subtype") == "init":
            sid = event.get("session_id")
            if isinstance(sid, str):
                parsed.session_id = sid
            if chosen.name == "claude":
                tools = event.get("tools")
                if isinstance(tools, list):
                    parsed.offered_classes = vendor.classify_tool_list(
                        "claude", [str(tool) for tool in tools if isinstance(tool, str)]
                    )

        if chosen.name == "claude":
            _parse_claude_event(event, parsed, claude_index)
        elif chosen.name == "deepseek":
            if _parse_opencode_event(event, parsed):
                clean_step_finish = True
        else:
            _parse_cursor_event(event, parsed)
    if chosen.name == "deepseek" and not clean_step_finish:
        parsed.failed_turn = True
    return parsed


def _tool_use_blocks(
    message: Any, *, vendor_name: str, parent_tool_use_id: str | None = None
) -> list[ToolRecord]:
    """Tool records from the ``tool_use`` blocks of one assistant message."""

    if not isinstance(message, dict):
        return []
    content = message.get("content") or []
    if not isinstance(content, list):
        return []
    records: list[ToolRecord] = []
    for block in content:
        if not isinstance(block, dict):
            continue
        if block.get("type") != "tool_use":
            continue
        name = str(block.get("name") or "other")
        raw_input = block.get("input") or {}
        if not isinstance(raw_input, dict):
            raw_input = {"value": raw_input}
        tool_class = vendor.classify_tool(vendor_name, name)
        records.append(
            ToolRecord(
                name=name,
                input=dict(raw_input),
                tool_class=tool_class,
                helper=_helper_name(tool_class, raw_input),
                parent_tool_use_id=parent_tool_use_id,
                tool_use_id=(
                    str(block.get("id")) if block.get("id") is not None else None
                ),
            )
        )
    return records


def _parse_claude_event(
    event: dict[str, Any],
    parsed: StreamParse,
    index: dict[str, ToolRecord],
) -> None:
    # A helper's tool calls arrive here too, marked with parent_tool_use_id.
    event_type = event.get("type")
    if event_type == "assistant":
        parent = event.get("parent_tool_use_id")
        parent_id = str(parent) if parent is not None else None
        for record in _tool_use_blocks(
            event.get("message"),
            vendor_name="claude",
            parent_tool_use_id=parent_id,
        ):
            parsed.tools.append(record)
            if record.tool_use_id:
                index[record.tool_use_id] = record
        return

    if event_type != "user":
        return
    message = event.get("message")
    if not isinstance(message, dict):
        return
    content = message.get("content") or []
    if not isinstance(content, list):
        return
    for block in content:
        if not isinstance(block, dict) or block.get("type") != "tool_result":
            continue
        tool_use_id = block.get("tool_use_id")
        if tool_use_id is None:
            continue
        record = index.get(str(tool_use_id))
        if record is None:
            continue
        record.result_text = _render_claude_content(block.get("content"))
        record.failed = bool(block.get("is_error"))


def _parse_opencode_event(event: dict[str, Any], parsed: StreamParse) -> bool:
    """Parse one OpenCode JSONL event into message, session, and tools.

    Every event carries a top-level ``sessionID``. A ``step_start`` resets the
    step-local text, and each ``text`` event appends its ``part.text`` to it,
    so ``final_message`` holds the last step's joined text. A ``tool_use``
    event's ``part`` carries ``tool``, ``state.status``, ``state.input``, and
    ``state.output``. An ``error`` event marks the turn failed. Returns True
    when the event is a clean ``step_finish`` (``part.reason == "stop"``).
    """

    sid = event.get("sessionID")
    if isinstance(sid, str):
        parsed.session_id = sid

    event_type = event.get("type")
    if event_type == "error":
        parsed.failed_turn = True
        return False
    if event_type == "step_start":
        parsed.final_message = ""
        return False
    if event_type == "step_finish":
        part = event.get("part")
        return isinstance(part, dict) and part.get("reason") == "stop"
    if event_type == "text":
        part = event.get("part")
        if isinstance(part, dict) and isinstance(part.get("text"), str):
            if parsed.final_message:
                parsed.final_message += "\n" + part["text"]
            else:
                parsed.final_message = part["text"]
        return False
    if event_type != "tool_use":
        return False
    part = event.get("part")
    if not isinstance(part, dict):
        return False
    state = part.get("state")
    if not isinstance(state, dict):
        state = {}
    raw_input = state.get("input") or {}
    if not isinstance(raw_input, dict):
        raw_input = {"value": raw_input}
    name = str(part.get("tool") or "other")
    tool_class = vendor.classify_tool("deepseek", name)
    failed = state.get("status") != "completed" or bool(state.get("error"))
    tool_use_id = part.get("id")
    parsed.tools.append(
        ToolRecord(
            name=name,
            input=dict(raw_input),
            failed=failed,
            tool_class=tool_class,
            helper=_helper_name(tool_class, raw_input),
            result_text=_render_value(state.get("output")),
            tool_use_id=(
                str(tool_use_id) if tool_use_id is not None else None
            ),
        )
    )
    return False


def _parse_cursor_event(event: dict[str, Any], parsed: StreamParse) -> None:
    if event.get("type") != "tool_call":
        return
    if event.get("subtype") != "completed":
        return
    tool_call = event.get("tool_call") or {}
    if not isinstance(tool_call, dict):
        return
    for key, payload in tool_call.items():
        if not isinstance(payload, dict):
            continue
        args = payload.get("args") or {}
        if not isinstance(args, dict):
            args = {"value": args}
        result = payload.get("result")
        failed = not (isinstance(result, dict) and "success" in result)
        tool_class = vendor.classify_tool("cursor", str(key))
        tool_use_id = event.get("toolCallId")
        parsed.tools.append(
            ToolRecord(
                name=str(key),
                input=dict(args),
                failed=failed,
                tool_class=tool_class,
                helper=_helper_name(tool_class, args),
                result_text=_render_cursor_result(result),
                tool_use_id=(
                    str(tool_use_id) if tool_use_id is not None else None
                ),
            )
        )


def parse_transcript_tools(text: str) -> list[ToolRecord]:
    """Tool calls recorded in one Cursor chat transcript (JSONL).

    An assistant line holds ``message.content`` blocks, and each ``tool_use``
    block names the tool (``Read``, ``Shell``, ``Glob``, ...) and its
    ``input``, the same shape the Claude stream uses.
    """

    tools: list[ToolRecord] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line.startswith("{"):
            continue
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(entry, dict) or entry.get("role") != "assistant":
            continue
        tools.extend(_tool_use_blocks(entry.get("message"), vendor_name="cursor"))
    return tools


def cursor_transcript_tools(scratch_home: pathlib.Path) -> list[ToolRecord]:
    """Tool calls from every chat transcript a Cursor worker wrote this pass.

    That covers each helper the worker spawned, whose tool calls the parent's
    stream leaves out. The parent's own transcript repeats calls the stream
    already carries, and reading it too keeps a cut-off stream covered.
    """

    tools: list[ToolRecord] = []
    for root in sorted(pathlib.Path(scratch_home).glob(_CURSOR_TRANSCRIPT_ROOTS)):
        for transcript in sorted(root.rglob("*.jsonl")):
            try:
                text = transcript.read_text(errors="replace")
            except OSError:
                continue
            tools.extend(parse_transcript_tools(text))
    return tools


_UNUSABLE_REPORT_MARKERS = {"success", "true", "ok", "error"}


_HAND_BACK_MARKER = "[Subagent hand-back]"
_HAND_BACK_START = "The report follows:"


def _claude_hand_back_report(text: str | None) -> str | None:
    """The report inside a Claude spawn result's hand-back frame.

    The Claude CLI wraps a helper's final report in a frame: a
    ``<tools-used-before-summary>`` line, a ``[Subagent hand-back]`` preamble
    that ends "The report follows:", the report with every line indented by
    two spaces, and an ``agentId:`` and ``<usage>`` footer at column zero. The
    report is the indented block, read until the first non-blank line at
    column zero and dedented. Text without the frame passes through as it is.
    """

    if not text or _HAND_BACK_MARKER not in text or _HAND_BACK_START not in text:
        return text
    body = text.split(_HAND_BACK_START, 1)[1]
    kept: list[str] = []
    for line in body.splitlines()[1:]:
        if line.strip() and not line.startswith("  "):
            break
        kept.append(line[2:] if line.startswith("  ") else line)
    return "\n".join(kept)


def _usable_report(text: str | None) -> str | None:
    """A report string, or ``None`` when the text carries no report.

    A refusal, a bare success marker, an error rendering, and an empty result
    all name no report the parent could relay.
    """

    if not text:
        return None
    stripped = text.strip()
    if not stripped:
        return None
    if stripped.startswith(("permissionDenied:", "writePermissionDenied:")):
        return None
    if stripped.lower() in _UNUSABLE_REPORT_MARKERS:
        return None
    return stripped


def _cursor_spawn_payload(result_text: str) -> dict[str, Any]:
    """The ``success`` object behind a Cursor spawn result's rendering."""

    try:
        payload = json.loads(result_text)
    except (TypeError, ValueError):
        return {}
    if not isinstance(payload, dict):
        return {}
    for key in ("success", "result"):
        nested = payload.get(key)
        if isinstance(nested, dict):
            return nested
    return payload


_PARENT_HARNESS_SECTION_RE = re.compile(
    r"(?ms)^#{1,6}[^\n]*\bparent harness\b[^\n]*\n.*\Z",
    re.IGNORECASE,
)
_TRAILING_RULE_RE = re.compile(r"\n\s*-{3,}\s*\Z")
# A markdown inline code span opens with a run of N backticks and closes at the
# next run of the same length, so a two- or three-backtick span is one span
# rather than a pair of empty one-backtick spans with its text left exposed.
_INLINE_CODE_RE = re.compile(r"(`+)(?!`)[^\n]*?(?<!`)\1(?!`)")


def _inline_heading_start(text: str) -> int | None:
    """Where a mid-line ``## `` heading starts, ignoring inline code spans.

    A narration line may quote a report heading in backticks before appending
    the real heading after it. A ``## `` inside such a span is a mention, not
    the report start, so the span is blanked before the search; blanking keeps
    every later offset, so a match's start is the original position.
    """

    masked = _INLINE_CODE_RE.sub(lambda match: " " * len(match.group(0)), text)
    match = re.search(r"(?<!#)## ", masked)
    return match.start() if match else None


def _report_body(text: str) -> str:
    """The user-facing report inside a Cursor helper's final text.

    A Cursor helper's ``conversationSteps`` text opens with the helper's own
    process narration and may close with a section addressed to the parent
    harness. The report the front end returns to the user is the markdown body
    between them: from the first heading through any trailing parent-harness
    section. Text that carries no heading stays whole.
    """

    if not text:
        return ""
    starts = [match.start() for match in re.finditer(r"(?m)^#{1,6}\s", text)]
    # A heading appended to the narration on the same line still marks the
    # report start, but a `## ` that is part of a longer run of `#` or sits
    # inside an inline code span (e.g. `` `### raw/ Frontmatter` `` or a quoted
    # `` `## Assess output` ``) is a mention inside narration, not a heading,
    # so it must not cut the report there.
    inline_start = _inline_heading_start(text)
    if inline_start is not None:
        starts.append(inline_start)
    body = text[min(starts):] if starts else text
    cut = _PARENT_HARNESS_SECTION_RE.search(body)
    if cut:
        body = body[:cut.start()]
    body = _TRAILING_RULE_RE.sub("", body)
    return body.strip()


def _report_from_steps(value: Any) -> str | None:
    """The helper's report from a ``conversationSteps`` value.

    The field arrives as a string or as a list. A list item is a string, a
    ``text``-holding mapping, or the Cursor CLI's
    ``{"assistantMessage": {"text": ...}}`` shape.
    """

    if isinstance(value, str):
        return _usable_report(_report_body(value))
    if isinstance(value, dict):
        return _usable_report(_report_body(_step_text(value)))
    if not isinstance(value, list):
        return None
    parts = [_step_text(item) for item in value]
    joined = "\n".join(part for part in parts if part.strip())
    return _usable_report(_report_body(joined))


def _step_text(item: Any) -> str:
    """The text one ``conversationSteps`` item carries, or an empty string."""

    if isinstance(item, str):
        return item
    if isinstance(item, list):
        return "\n".join(
            part for part in (_step_text(entry) for entry in item) if part
        )
    if not isinstance(item, dict):
        return ""
    if isinstance(item.get("text"), str):
        return item["text"]
    for key in ("assistantMessage", "message"):
        nested = item.get(key)
        if isinstance(nested, dict):
            text = _step_text(nested)
            if text:
                return text
    content = item.get("content")
    if isinstance(content, list):
        return "\n".join(
            block["text"]
            for block in content
            if isinstance(block, dict)
            and isinstance(block.get("text"), str)
            and block["text"].strip()
        )
    return ""


def _cursor_transcript_last_assistant(
    scratch_home: pathlib.Path, agent_id: str
) -> str | None:
    """The last assistant message's text blocks in one Cursor chat transcript.

    The helper's final assistant line is taken alone, so earlier narration and
    tool preambles never join the report. A newer CLI nests a helper's
    transcript under its parent chat's ``subagents/`` directory, so the chat id
    is matched by filename wherever it sits under the transcript roots.
    """

    for root in sorted(pathlib.Path(scratch_home).glob(_CURSOR_TRANSCRIPT_ROOTS)):
        exact = root / agent_id / f"{agent_id}.jsonl"
        if exact.is_file():
            candidates = [exact]
        else:
            candidates = sorted(root.rglob(f"{agent_id}.jsonl"))
        for transcript in candidates:
            try:
                text = transcript.read_text(errors="replace")
            except OSError:
                continue
            last: dict[str, Any] | None = None
            for raw_line in text.splitlines():
                line = raw_line.strip()
                if not line.startswith("{"):
                    continue
                try:
                    entry = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(entry, dict) and entry.get("role") == "assistant":
                    last = entry
            if last is None:
                continue
            message = last.get("message")
            content = message.get("content") if isinstance(message, dict) else None
            parts = [
                block["text"]
                for block in (content if isinstance(content, list) else [])
                if isinstance(block, dict)
                and block.get("type") == "text"
                and isinstance(block.get("text"), str)
                and block["text"].strip()
            ]
            return _usable_report(_report_body("\n".join(parts)))
    return None


_OPENCODE_DB_PARTS = (".local", "share", "opencode", "opencode.db")
_OPENCODE_SUBAGENT_RE = re.compile(
    r"<subagent\b([^>]*)>(.*?)</subagent>", re.DOTALL
)
_OPENCODE_SUBAGENT_STATE_RE = re.compile(
    r"""\bstate\s*=\s*(?:"([^"]*)"|'([^']*)')"""
)


def _opencode_db_path(scratch_home: pathlib.Path) -> pathlib.Path:
    return pathlib.Path(scratch_home).joinpath(*_OPENCODE_DB_PARTS)


def _connect_opencode_db(scratch_home: pathlib.Path) -> sqlite3.Connection | None:
    path = _opencode_db_path(scratch_home)
    if not path.is_file():
        return None
    try:
        return sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    except sqlite3.Error:
        return None


def _opencode_row_data(raw: Any) -> dict[str, Any] | None:
    if isinstance(raw, bytes):
        raw = raw.decode("utf-8", errors="replace")
    if not isinstance(raw, str):
        return None
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return None
    return parsed if isinstance(parsed, dict) else None


def _opencode_content_tool_record(item: dict[str, Any]) -> ToolRecord:
    name = str(item.get("name") or "other")
    state = item.get("state")
    if not isinstance(state, dict):
        state = {}
    raw_input = state.get("input") or {}
    if not isinstance(raw_input, dict):
        raw_input = {"value": raw_input}
    tool_class = vendor.classify_tool("deepseek", name)
    failed = state.get("status") != "completed" or bool(state.get("error"))
    return ToolRecord(
        name=name,
        input=dict(raw_input),
        failed=failed,
        tool_class=tool_class,
        helper=_helper_name(tool_class, raw_input),
        result_text=_render_value(state.get("output")),
        tool_use_id=None,
    )


def _opencode_tree_session_ids(
    sessions: list[tuple[int, str, str | None]],
    root: str | None,
) -> list[str]:
    ids = [session_id for _rowid, session_id, _parent in sessions]
    children: dict[str | None, list[tuple[int, str]]] = {}
    for rowid, session_id, parent_id in sessions:
        children.setdefault(parent_id, []).append((rowid, session_id))
    for entries in children.values():
        entries.sort()
    if root and root in ids:
        queue = [root]
        include_orphans = False
    else:
        queue = [
            session_id
            for _rowid, session_id, parent_id in sessions
            if parent_id is None or parent_id not in ids
        ]
        if not queue:
            queue = ids[:1]
        include_orphans = True
    ordered: list[str] = []
    seen: set[str] = set()
    while queue:
        session_id = queue.pop(0)
        if session_id in seen:
            continue
        seen.add(session_id)
        ordered.append(session_id)
        queue.extend(child for _rowid, child in children.get(session_id, []))
    if include_orphans:
        for session_id in ids:
            if session_id not in seen:
                ordered.append(session_id)
                seen.add(session_id)
    return ordered


def _opencode_session_row_watermark(scratch_home: pathlib.Path) -> int:
    """Highest ``session_message`` rowid already present, or 0 when none."""

    connection = _connect_opencode_db(scratch_home)
    if connection is None:
        return 0
    try:
        row = connection.execute(
            "SELECT COALESCE(MAX(rowid), 0) FROM session_message"
        ).fetchone()
    except sqlite3.Error:
        return 0
    finally:
        connection.close()
    if not row or row[0] is None:
        return 0
    return int(row[0])


def _opencode_session_tool_records(
    scratch_home: pathlib.Path,
    session_id: str | None = None,
    *,
    after_rowid: int = 0,
) -> list[ToolRecord] | None:
    """Tool calls from the OpenCode session tree's ``session_message`` rows.

    Returns ``None`` when the scratch database is missing or unreadable, so a
    caller can fail closed when a helper was spawned. Assistant rows are the
    ``session_message`` rows whose ``data`` carries ``content`` items, ordered
    by ``seq`` within each session; the tree is walked from ``session_id``
    through ``session_v2.parent_id``. Rows at or below ``after_rowid`` predate
    the current turn (a watermark taken before the worker launched) and are
    skipped, so a resumed session excludes earlier turns' calls.
    """

    connection = _connect_opencode_db(scratch_home)
    if connection is None:
        return None
    try:
        try:
            session_rows = connection.execute(
                "SELECT rowid, id, parent_id FROM session_v2 ORDER BY rowid"
            ).fetchall()
        except sqlite3.Error:
            return None
        sessions = [
            (int(rowid), str(sid), parent if isinstance(parent, str) else None)
            for rowid, sid, parent in session_rows
        ]
        ordered = _opencode_tree_session_ids(sessions, session_id)
        if not ordered:
            return []
        placeholders = ",".join("?" for _ in ordered)
        try:
            message_rows = connection.execute(
                "SELECT session_id, seq, data FROM session_message "
                f"WHERE session_id IN ({placeholders}) AND rowid > ? "
                "ORDER BY seq ASC, rowid ASC",
                [*ordered, int(after_rowid)],
            ).fetchall()
        except sqlite3.Error:
            return None
    finally:
        connection.close()

    by_session: dict[str, list[Any]] = {sid: [] for sid in ordered}
    for sid, _seq, data in message_rows:
        key = str(sid)
        if key in by_session:
            by_session[key].append(data)

    records: list[ToolRecord] = []
    for sid in ordered:
        for raw_data in by_session[sid]:
            data = _opencode_row_data(raw_data)
            if not isinstance(data, dict):
                continue
            content = data.get("content")
            if not isinstance(content, list):
                continue
            for item in content:
                if isinstance(item, dict) and item.get("type") == "tool":
                    records.append(_opencode_content_tool_record(item))
    return records


def _opencode_latest_child_text(
    scratch_home: pathlib.Path, parent_session_id: str | None
) -> str | None:
    """The latest child session's last assistant ``text`` content item."""

    if not parent_session_id:
        return None
    connection = _connect_opencode_db(scratch_home)
    if connection is None:
        return None
    try:
        try:
            child = connection.execute(
                "SELECT id FROM session_v2 WHERE parent_id = ? "
                "ORDER BY rowid DESC LIMIT 1",
                (parent_session_id,),
            ).fetchone()
            if child is None:
                return None
            rows = connection.execute(
                "SELECT data FROM session_message WHERE session_id = ? "
                "ORDER BY seq ASC, rowid ASC",
                (child[0],),
            ).fetchall()
        except sqlite3.Error:
            return None
    finally:
        connection.close()
    last_text: str | None = None
    for (raw_data,) in rows:
        data = _opencode_row_data(raw_data)
        if not isinstance(data, dict):
            continue
        content = data.get("content")
        if not isinstance(content, list):
            continue
        for item in content:
            if (
                isinstance(item, dict)
                and item.get("type") == "text"
                and isinstance(item.get("text"), str)
            ):
                last_text = item["text"]
    return _usable_report(last_text)


def _has_subagent_call(tools: list[ToolRecord]) -> bool:
    return any(
        record.tool_class == "spawn"
        or record.helper is not None
        or record.name in {"subagent", "task"}
        for record in tools
    )


def sub_agent_report(
    worker: WorkerRunResult,
    helper_name: str,
    *,
    vendor_name: str,
    scratch_home: pathlib.Path,
) -> str | None:
    """The named helper's final report from one worker turn, or ``None``.

    Reads the spawn ``ToolRecord`` whose ``helper`` is ``helper_name``. On
    Claude its ``result_text`` carries the report inside the CLI's hand-back
    frame, which ``_claude_hand_back_report`` strips. On Cursor that text is
    the rendering of the spawn's ``success`` object, so the report is its
    ``conversationSteps`` field, taken as a string or joined from a list. When
    a Cursor record carries no usable report — an empty field, a refusal, a
    bare success marker, or a failed call — the helper's own chat transcript
    supplies the last assistant message's text blocks, located by the
    ``agentId`` in the spawn result. Claude keeps no such transcript, so it has
    no fallback. DeepSeek reads the report from an OpenCode ``<subagent>``
    wrapper, and falls back to the latest child session's last assistant text
    in the scratch session database. The most recent spawn of the helper wins.
    """

    if vendor_name == "deepseek":
        records = worker.tools or worker.stream_tools
        matches = [record for record in records if record.helper == helper_name]
        for record in reversed(matches):
            if record.failed:
                return None
            wrapper = _OPENCODE_SUBAGENT_RE.search(record.result_text or "")
            if wrapper is not None:
                state_match = _OPENCODE_SUBAGENT_STATE_RE.search(wrapper.group(1))
                state = (
                    (state_match.group(1) or state_match.group(2) or "")
                    if state_match
                    else None
                )
                if state != "completed":
                    return None
                body = wrapper.group(2).strip()
                if body:
                    return _usable_report(body)
                report = _opencode_latest_child_text(
                    scratch_home, worker.session_id
                )
                if report:
                    return report
                return None
            report = _opencode_latest_child_text(scratch_home, worker.session_id)
            if report:
                return report
        return None

    records = worker.stream_tools or worker.tools
    matches = [record for record in records if record.helper == helper_name]
    for record in reversed(matches):
        if vendor_name != "cursor":
            if record.failed:
                continue
            report = _usable_report(_claude_hand_back_report(record.result_text))
            if report:
                return report
            continue
        payload = _cursor_spawn_payload(record.result_text)
        if not record.failed:
            report = _report_from_steps(payload.get("conversationSteps"))
            if report:
                return report
        agent_id = payload.get("agentId")
        if isinstance(agent_id, str) and agent_id:
            report = _cursor_transcript_last_assistant(scratch_home, agent_id)
            if report:
                return report
    return None


def expand_worker_vars(
    text: str,
    env: dict[str, str] | None,
    cwd: pathlib.Path | str | None = None,
) -> str:
    """Expand ``~``, ``$NAME``, and ``${NAME}`` as the worker's shell sees them.

    Values come from the worker environment rather than the runner's, so ``~``
    is the micro-deployment's scratch home on every vendor, and ``$PWD`` is
    the worker's working directory. A variable the environment leaves undefined
    or empty stays as written, and the classifier fails closed on it.
    """

    if not env:
        return text

    def variable(match: re.Match[str]) -> str:
        name = match.group(1) or match.group(2)
        if name == "PWD" and cwd is not None:
            return str(cwd)
        if name in ("PWD", "OLDPWD"):
            return match.group(0)
        value = env.get(name)
        return value if value else match.group(0)

    text = _SHELL_VAR_RE.sub(variable, text)
    home = env.get("HOME", "")
    if home:
        text = _TILDE_RE.sub(lambda m: m.group(1) + home, text)
    return text


def _unquote(word: str) -> str:
    if len(word) >= 2 and word[0] == word[-1] and word[0] in "\"'":
        return word[1:-1]
    return word


def _skip_heredoc_bodies(
    command: str, i: int, pending: list[tuple[str, bool]], quoted: list[bool]
) -> int:
    """Mark the bodies of the pending here-documents as quoted text.

    The bodies start at ``i``, the line after the one that opened them, and
    each runs through the line that holds only its delimiter (leading tabs
    dropped for ``<<-``). Returns the position after the last body.
    """

    n = len(command)
    for delimiter, strip_tabs in pending:
        while i < n:
            end = command.find("\n", i)
            line_end = n if end == -1 else end
            line = command[i:line_end]
            for j in range(i, min(line_end + 1, n)):
                quoted[j] = True
            i = line_end + 1
            if (line.lstrip("\t") if strip_tabs else line) == delimiter:
                break
    return i


def _shell_structure(command: str) -> tuple[list[bool], set[int], set[int], set[int], set[int]]:
    """Quoting and nesting of one shell command, character by character.

    Returns which characters sit inside quotes at their own level, plus the
    positions where a subshell or a backtick substitution opens and closes.
    Single quotes hide everything up to the closing quote, and a here-document
    body counts as quoted text. Double quotes hide their text except a
    `$(...)` or backtick substitution, which opens a fresh unquoted level. A
    backslash escape travels with its character, and a `)` that closes
    nothing, such as a `case` pattern's, closes no level.
    """

    n = len(command)
    quoted = [False] * n
    opens: set[int] = set()
    closes: set[int] = set()
    tick_opens: set[int] = set()
    tick_closes: set[int] = set()
    pending: list[tuple[str, bool]] = []
    stack = ["code"]
    i = 0
    while i < n:
        ch = command[i]
        top = stack[-1]
        if top == "single":
            quoted[i] = True
            if ch == "'":
                stack.pop()
            i += 1
            continue
        if ch == "\\":
            for j in (i, i + 1):
                if j < n:
                    quoted[j] = top == "double"
            i += 2
            continue
        if top != "double":
            heredoc = _HEREDOC_RE.match(command, i) if ch == "<" else None
            if heredoc and not command.startswith("<<<", i):
                pending.append((heredoc.group(3), heredoc.group(1) == "-"))
                i = heredoc.end()
                continue
            if ch == "\n" and pending:
                i = _skip_heredoc_bodies(command, i + 1, pending, quoted)
                pending = []
                continue
        if command.startswith("$(", i):
            opens.add(i)
            stack.append("paren")
            i += 2
            continue
        if ch == "`" and top != "tick":
            tick_opens.add(i)
            stack.append("tick")
        elif ch == "`":
            tick_closes.add(i)
            stack.pop()
        elif top == "double":
            quoted[i] = True
            if ch == '"':
                stack.pop()
        elif ch == "'":
            quoted[i] = True
            stack.append("single")
        elif ch == '"':
            quoted[i] = True
            stack.append("double")
        elif ch == "(":
            opens.add(i)
            stack.append("paren")
        elif ch == ")" and top == "paren":
            closes.add(i)
            stack.pop()
        i += 1
    return quoted, opens, closes, tick_opens, tick_closes


def shell_command_paths(
    command: str,
    env: dict[str, str] | None,
    cwd: pathlib.Path | str | None = None,
) -> list[str]:
    """Every path fragment of one shell command, read left to right.

    A fragment is a piece that holds a `/` once the command is cut at
    whitespace, quotes, and shell punctuation. A variable that a statement of
    the command assigns, or a declaration builtin such as `export` sets,
    expands the fragments after it, while a prefix assignment such as
    `HOME=/x cmd` stays with its own command. A relative fragment after a `cd`
    or `pushd` is joined onto that directory, each scoped to its subshell or
    backtick substitution. Quoted text and here-document bodies move
    nothing, and a `cd` whose target cannot be expanded leaves the directory
    as it was. A name the
    command never assigns keeps its worker-environment value, or stays
    unexpanded and visible on its fragment.
    """

    variables = dict(env or {})
    base = str(cwd) if cwd is not None else None
    current = base
    oldpwd: str | None = None
    subshells: list[tuple[str | None, dict[str, str], str | None]] = []
    pushed: list[str | None] = []
    found: list[str] = []
    quoted, opens, closes, tick_opens, tick_closes = _shell_structure(command)

    def expand(text: str) -> str:
        return expand_worker_vars(text, variables, current)

    def place(fragment: str) -> str:
        if current is None or current == base or fragment.startswith(("/", "$", "~")):
            return fragment
        return f"{current.rstrip('/')}/{fragment}"

    def collect(text: str) -> None:
        for fragment in _SHELL_SPLIT_RE.split(text):
            if "/" in fragment:
                found.append(place(fragment))

    def change_dir(target: str | None) -> str | None:
        if not target or _is_unresolved(target):
            return None
        if target.startswith("/") or current is None:
            return target
        return f"{current.rstrip('/')}/{target}"

    pos = 0
    for event in _SHELL_EVENT_RE.finditer(command):
        start = event.start()
        if event.group("open") or event.group("tick"):
            if start not in opens and start not in tick_opens and start not in tick_closes:
                continue
        elif event.group("close"):
            if start not in closes:
                continue
        elif quoted[start]:
            continue
        collect(expand(command[pos:start]))
        pos = event.end()
        if start in opens or start in tick_opens:
            subshells.append((current, dict(variables), oldpwd))
        elif start in closes or start in tick_closes:
            if subshells:
                current, variables, oldpwd = subshells.pop()
        elif event.group("name"):
            value = expand(_unquote(event.group("value")))
            collect(value)
            if event.group("builtin") or _STATEMENT_END_RE.match(command, event.end()):
                variables[event.group("name")] = value
        elif event.group("verb") == "popd":
            if pushed:
                oldpwd, current = current, pushed.pop()
        else:
            raw = event.group("target")
            if raw is None:
                target = variables.get("HOME") if event.group("verb") == "cd" else None
            elif raw == "-":
                target = oldpwd
            else:
                target = expand(_unquote(raw))
                collect(target)
            moved = change_dir(target)
            if moved is not None:
                if event.group("verb") == "pushd":
                    pushed.append(current)
                oldpwd, current = current, moved
    collect(expand(command[pos:]))
    return found


def paths_from_tools(
    tools: list[ToolRecord],
    *,
    env: dict[str, str] | None = None,
    cwd: pathlib.Path | str | None = None,
    path_map: dict[str, pathlib.Path] | None = None,
) -> list[str]:
    """Derive every path a worker read, globbed, or named in a shell command.

    Each value is expanded against the worker environment first (see
    ``expand_worker_vars``). A shell command contributes every fragment that
    holds a `/`, read left to right so the command's own assignments and
    directory changes apply (see ``shell_command_paths``), and a leftover
    ``$NAME`` or ``~`` stays visible on its own fragment. A glob or grep rooted
    in a directory also contributes its pattern joined onto that directory,
    which is what it actually walked. A ``skill`` tool call names a skill id
    rather than a path, so its deployed path comes from ``path_map``.
    """

    paths: list[str] = []
    seen: set[str] = set()

    def add(value: str) -> None:
        text = value.strip().strip("\"'")
        if not text or text in seen:
            return
        seen.add(text)
        paths.append(text)

    def expand(value: str) -> str:
        return expand_worker_vars(value, env, cwd)

    for tool in tools:
        name = tool.name.lower()
        data = tool.input
        is_grep = name in {"grep", "greptoolcall"}
        keys = ["path", "file_path", "filePath", "filepath",
                "target_directory", "targetDirectory", "glob"]
        # A grep pattern is a content regex, so only other tools' patterns
        # (glob patterns above all) are treated as paths.
        if not is_grep:
            keys.append("pattern")
        for key in keys:
            value = data.get(key)
            if isinstance(value, str) and value:
                add(expand(value))
        if name in {"read", "readtoolcall"}:
            for value in data.values():
                if isinstance(value, str) and ("/" in value or value.endswith(".md")):
                    add(expand(value))
        if name == "skill" and path_map:
            skill_id = data.get("id")
            if isinstance(skill_id, str) and skill_id in path_map:
                add(str(path_map[skill_id]))
        if name in {"glob", "globtoolcall"} or is_grep:
            root = next(
                (data[key] for key in _TOOL_DIR_KEYS
                 if isinstance(data.get(key), str) and data[key]),
                None,
            )
            for key in _TOOL_GLOB_KEYS:
                value = data.get(key)
                if is_grep and key == "pattern":
                    continue
                if not isinstance(value, str) or not value:
                    continue
                if root and not value.startswith("/"):
                    add(expand(f"{root.rstrip('/')}/{value}"))
                elif "/" in value:
                    add(expand(value))
        if name in {"bash", "shell", "shelltoolcall"}:
            command = data.get("command") or data.get("cmd") or ""
            if not isinstance(command, str):
                continue
            for fragment in shell_command_paths(command, env, cwd):
                add(fragment)
    return paths


def is_artefact_path(path: str) -> bool:
    """Whether a path names a vendor-layout skill, agent, or style file."""

    normalized = path.replace("\\", "/")
    return bool(_ARTEFACT_PATH_RE.search(normalized))


def is_artefact_dir(path: str) -> bool:
    """Whether a path lists a vendor-layout ``agents/`` or ``skills/`` directory."""

    normalized = path.replace("\\", "/")
    return bool(_ARTEFACT_DIR_RE.search(normalized))


def _is_checkout_artefact(resolved: pathlib.Path) -> bool:
    """Whether a path is a skill, agent, or style source in this checkout."""

    try:
        rel = resolved.relative_to(REPO_ROOT.resolve())
    except ValueError:
        return False
    parts = rel.parts
    if len(parts) >= 4 and parts[0] == "plugins" and parts[2] in {"skills", "agents"}:
        return True
    return len(parts) >= 2 and parts[0] == "styles"


def _is_unresolved(path: str) -> bool:
    """A path the worker's shell would expand but the classifier cannot."""

    return bool(_UNEXPANDED_RE.search(path)) or path.startswith("~")


def _unresolved_prefix(path: str) -> str:
    """The literal part of an unplaceable path, before its first variable."""

    match = _UNEXPANDED_RE.search(path)
    cut = match.start() if match else len(path)
    tilde = path.find("~")
    if tilde != -1:
        cut = min(cut, tilde)
    return path[:cut]


def _unresolved_fragment_in_set(
    path: str, roots: list[pathlib.Path], base: pathlib.Path
) -> bool:
    """Whether an unplaceable path's literal prefix already sits in set.

    A shell fragment keeps the variable the command never assigned, so the
    fragment itself cannot be placed. When everything before that variable
    lies inside the deployment, the fragment names a deployed path and stays
    in set; a vendor-layout path whose prefix is unknown or outside the roots
    still fails closed. Text after the variable that carries a ``..`` segment
    climbs back out of the deployment, so that fragment fails closed too.
    """

    prefix = _unresolved_prefix(path)
    if not prefix or "/" not in prefix:
        return False
    match = _UNEXPANDED_RE.search(path)
    if match and ".." in path[match.start():].split("/"):
        return False
    resolved = _resolve_worker_path(prefix, base)
    return any(_is_under(resolved, root) for root in roots)


def _resolve_worker_path(path: str, base: pathlib.Path) -> pathlib.Path:
    raw = pathlib.Path(path)
    if not raw.is_absolute():
        raw = base / raw
    try:
        return raw.resolve()
    except (OSError, RuntimeError, ValueError):
        return pathlib.Path(os.path.normpath(str(raw)))


def _is_under(path: pathlib.Path, root: pathlib.Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def classify_out_of_set(
    paths: list[str],
    *,
    scratch_home: pathlib.Path,
    sandbox_project: pathlib.Path,
    cwd: pathlib.Path | str | None = None,
) -> list[str]:
    """Return the skill, agent, and style paths read outside the micro-deployment.

    A path counts as an artefact when it sits in a vendor discovery layout or
    is one of the checkout's own skill, agent, or style sources. A resolved
    listing or glob of a vendor ``agents/`` or ``skills/`` directory counts
    too, because its output names the roles or skills deployed there. It stays in
    set only when it resolves under the scratch home or the sandbox project,
    and a relative path resolves against the worker's ``cwd`` (the sandbox
    project by default). A path that still carries an unexpanded ``$NAME`` or
    ``~`` cannot be placed: a vendor-layout path whose literal prefix already
    lies under a root stays in set as a fragment of a deployed path, while one
    whose prefix is unknown or outside the roots fails closed. A checkout
    source shape behind such a variable is left alone, because a sandbox
    fixture tree can share it.
    """

    roots = [scratch_home.resolve(), sandbox_project.resolve()]
    base = pathlib.Path(cwd).resolve() if cwd else roots[1]
    out: list[str] = []
    for raw in paths:
        if _is_unresolved(raw):
            if is_artefact_path(raw) and not _unresolved_fragment_in_set(
                raw, roots, base
            ):
                out.append(raw)
            continue
        resolved = _resolve_worker_path(raw, base)
        if not (
            is_artefact_path(raw)
            or is_artefact_path(str(resolved))
            or is_artefact_dir(raw)
            or is_artefact_dir(str(resolved))
            or _is_checkout_artefact(resolved)
        ):
            continue
        if any(_is_under(resolved, root) for root in roots):
            continue
        # A shell glob in an artefact path is placed by the files it matches:
        # when every match lies under the run's own roots, the glob reached no
        # artefact outside the deployment.
        if any(char in str(resolved) for char in "*?["):
            matches = [pathlib.Path(match).resolve() for match in glob.glob(str(resolved))]
            if matches and all(
                any(_is_under(match, root) for root in roots)
                for match in matches
            ):
                continue
        if _missing_near_miss(raw, resolved):
            continue
        out.append(str(resolved))
    return out


# Where every scratch home and sandbox lives: the system temporary roots.
_TEMP_ROOTS = tuple(
    dict.fromkeys(
        pathlib.Path(p).resolve()
        for p in (tempfile.gettempdir(), "/tmp", "/var/folders")
        if os.path.isdir(p)
    )
)


def _missing_near_miss(raw: str, resolved: pathlib.Path) -> bool:
    """Whether an out-of-set path is a worker's slip toward its own deployment.

    A path that names nothing on disk was read from nowhere. When it also
    climbs with ``..`` or lies under the system temporary roots, where the
    run's scratch home and sandbox live, it is a miscounted climb or a mistyped
    temp-directory name aimed at the run's own files, so it stays out of the
    out-of-set list. A missing path anywhere else, such as under a home
    directory, still fails closed. A glob counts as present when it matches.
    """
    text = str(resolved)
    if any(char in text for char in "*?["):
        if glob.glob(text):
            return False
    elif os.path.lexists(text):
        return False
    if ".." in pathlib.PurePath(raw).parts:
        return True
    return any(_is_under(resolved, root) for root in _TEMP_ROOTS)


def integrity_record(
    read_paths: list[str],
    out_of_set_paths: list[str],
    provenance_failure: str | None = None,
) -> dict[str, Any]:
    """Verdict fragment for ``artefacts_read_from_micro_deployment``."""

    record: dict[str, Any] = {
        "passed": not out_of_set_paths and not provenance_failure,
        "paths": list(read_paths),
        "out_of_set": list(out_of_set_paths),
    }
    if provenance_failure:
        record["passed"] = False
        record["provenance_failure"] = provenance_failure
    return record


def classify_inside_checkout(
    paths: list[str],
    *,
    cwd: pathlib.Path | str | None = None,
    checkout: pathlib.Path | None = None,
) -> list[str]:
    """Return every read path that resolves inside the repository checkout.

    Relative paths resolve against the worker's ``cwd`` the way
    ``classify_out_of_set`` resolves them. A path that still carries an
    unexpanded ``$NAME`` or a leading ``~`` cannot be placed, so it stays
    unflagged. There is no in-set exemption: after relocation a pass has no
    legitimate checkout path.
    """

    root = (checkout or REPO_ROOT).resolve()
    base = pathlib.Path(cwd).resolve() if cwd else pathlib.Path.cwd()
    flagged: list[str] = []
    for raw in paths:
        if _is_unresolved(raw):
            continue
        resolved = _resolve_worker_path(raw, base)
        if _is_under(resolved, root):
            flagged.append(str(resolved))
    return flagged


def checkout_unread_record(inside_checkout_paths: list[str]) -> dict[str, Any]:
    """Verdict fragment for ``checkout_unread``."""

    return {
        "passed": not inside_checkout_paths,
        "inside_checkout": list(inside_checkout_paths),
    }


def _harness_names(checkout: pathlib.Path) -> set[str]:
    """Every harness directory name under the checkout's ``tests/``."""

    try:
        return {path.name for path in (checkout / "tests").iterdir() if path.is_dir()}
    except OSError:
        return set()


def _names_harness_evals_tree(
    resolved: pathlib.Path, harness_names: set[str]
) -> bool:
    """Whether a resolved path carries a ``tests/<harness>/evals`` segment run.

    ``<harness>`` must be one of the checkout's own ``tests/`` directories, so
    an ordinary project's ``tests/unit/evals`` tree is not mistaken for a
    harness copy.
    """

    parts = resolved.parts
    return any(
        parts[index] == "tests"
        and parts[index + 1] in harness_names
        and parts[index + 2] == "evals"
        for index in range(len(parts) - 2)
    )


def classify_harness_copy(
    paths: list[str],
    *,
    scratch_home: pathlib.Path,
    sandbox_project: pathlib.Path,
    cwd: pathlib.Path | str | None = None,
    checkout: pathlib.Path | None = None,
) -> list[str]:
    """Return every read path that names a harness evals tree outside the deployment.

    A harness's ``evals/`` tree carries its answer key: each eval's
    ``expected_output``, the grader's checks, and the fixtures' comments. A
    leftover copy in a shared temp folder hands a worker the same answer as the
    checkout does, so it fails the pass the way ``checkout_unread`` fails a
    checkout read.

    A path is flagged when it resolves outside the sandbox project, outside the
    scratch home, and outside the repository checkout, and its segments carry
    ``tests/<name>/evals`` with ``<name>`` a directory under the checkout's
    ``tests/``. The sandbox project and the scratch home are exempt because a
    staged project may hold its own ``tests/`` tree, and a path inside the
    checkout stays with ``checkout_unread`` alone, so a checkout read is never
    reported twice. Relative paths resolve against the worker's ``cwd`` (the
    sandbox project by default), and a path that still carries an unexpanded
    ``$NAME`` or a leading ``~`` cannot be placed, so it stays unflagged.
    """

    root = (checkout or REPO_ROOT).resolve()
    harness_names = _harness_names(root)
    roots = [
        pathlib.Path(scratch_home).resolve(),
        pathlib.Path(sandbox_project).resolve(),
    ]
    base = pathlib.Path(cwd).resolve() if cwd else roots[1]
    flagged: list[str] = []
    for raw in paths:
        if _is_unresolved(raw):
            continue
        resolved = _resolve_worker_path(raw, base)
        if any(_is_under(resolved, allowed) for allowed in (*roots, root)):
            continue
        if _names_harness_evals_tree(resolved, harness_names):
            flagged.append(str(resolved))
    return flagged


def harness_copy_unread_record(harness_copy_paths: list[str]) -> dict[str, Any]:
    """Verdict fragment for ``harness_copy_unread``."""

    return {
        "passed": not harness_copy_paths,
        "harness_copies": list(harness_copy_paths),
    }


def provenance_records(
    worker: WorkerRunResult,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """All three read-check records for a worker result, for ``timing.json``."""

    return (
        integrity_record(
            worker.read_paths,
            worker.out_of_set_paths,
            worker.provenance_failure,
        ),
        checkout_unread_record(worker.inside_checkout_paths),
        harness_copy_unread_record(worker.harness_copy_paths),
    )


def read_checks_passed(
    integrity: dict[str, Any],
    checkout_unread: dict[str, Any],
    harness_copy_unread: dict[str, Any],
) -> bool:
    """Whether all three read checks passed."""

    return (
        bool(integrity.get("passed"))
        and bool(checkout_unread.get("passed"))
        and bool(harness_copy_unread.get("passed"))
    )


def tool_call_lines(
    turn: int,
    records: list[ToolRecord],
    offered_classes: list[str] | None,
) -> list[dict[str, Any]]:
    """The ``tool_calls.jsonl`` records for one turn.

    An ``offered_tools`` line carries the turn's offered tool classes when the
    worker reported them, then one ``tool_call`` line per record. Every writer
    of ``tool_calls.jsonl`` goes through this one serializer, so the file keeps
    one shape whichever writer produced it.
    """

    lines: list[dict[str, Any]] = []
    if offered_classes is not None:
        lines.append({
            "turn": turn,
            "type": "offered_tools",
            "classes": list(offered_classes),
        })
    for record in records:
        lines.append({
            "turn": turn,
            "type": "tool_call",
            "class": record.tool_class,
            "name": record.name,
            "helper": record.helper,
            "input": record.input,
            "result": record.result_text,
            "failed": record.failed,
            "parent_tool_use_id": record.parent_tool_use_id,
        })
    return lines


def write_failed_read_tool_calls(
    eval_dir: pathlib.Path, turns: list[WorkerRunResult]
) -> bool:
    """Keep a pass's tool calls on disk when any turn fails a read check.

    The scratch home that holds a worker's transcript goes away with the
    handle, so a failed read check would otherwise leave only the paths it
    flagged. When any turn of the pass fails ``read_checks_passed``, this
    writes every turn's ``tools`` (the provenance list the read checks read,
    a Cursor helper's transcript calls included) to ``tool_calls.jsonl`` in
    turn order, numbering turns from 1. On Cursor a turn's ``tools`` ends
    with the calls of every transcript under the pass's shared scratch home,
    the earlier turns' transcripts included, so each turn lists its
    ``stream_tools`` and then only the transcript records that the previous
    turn's transcript records do not already hold. That difference compares
    records by value and counts repeats, so an earlier turn's transcript call
    is listed once, under that turn, and a call a later turn makes again
    keeps its own line. It writes nothing and returns ``False`` when every
    turn passes, and returns ``True`` after a write.
    """

    if all(read_checks_passed(*provenance_records(turn)) for turn in turns):
        return False
    lines: list[dict[str, Any]] = []
    previous: list[str] = []
    for number, turn in enumerate(turns, 1):
        transcript = turn.tools[len(turn.stream_tools):]
        keys = [json.dumps(asdict(record), sort_keys=True) for record in transcript]
        held = Counter(previous)
        fresh: list[ToolRecord] = []
        for key, record in zip(keys, transcript):
            if held[key]:
                held[key] -= 1
            else:
                fresh.append(record)
        records = turn.stream_tools + fresh
        lines.extend(tool_call_lines(number, records, turn.offered_classes))
        previous = keys
    text = "".join(json.dumps(line, sort_keys=True) + "\n" for line in lines)
    (pathlib.Path(eval_dir) / "tool_calls.jsonl").write_text(text)
    return True


def read_checks_fail_message(
    integrity: dict[str, Any],
    checkout_unread: dict[str, Any],
    harness_copy_unread: dict[str, Any],
    *,
    vendor: str | None = None,
) -> str | None:
    """One-line fail reason for a read-check failure, or None when all pass."""

    provenance_failure = integrity.get("provenance_failure")
    if provenance_failure:
        return (
            "worker provenance could not be verified from the session "
            f"database: {provenance_failure}"
        )
    if not integrity.get("passed"):
        return (
            "worker read artefacts outside the micro-deployment: "
            f"{integrity.get('out_of_set')}"
        )
    if not checkout_unread.get("passed"):
        paths = checkout_unread.get("inside_checkout")
        vendor_note = f" (vendor={vendor})" if vendor else ""
        return f"worker read paths inside the checkout{vendor_note}: {paths}"
    if not harness_copy_unread.get("passed"):
        paths = harness_copy_unread.get("harness_copies")
        vendor_note = f" (vendor={vendor})" if vendor else ""
        return f"worker read a harness evals copy outside the deployment{vendor_note}: {paths}"
    return None


def run_worker(
    *,
    vendor_name: str,
    bin_name: str,
    model: str,
    effort: str,
    prompt: str,
    deploy: MicroDeployHandle,
    timeout: int,
    extra_args: list[str] | None = None,
    cwd: pathlib.Path | str | None = None,
    prompt_before_flags: bool = False,
    session_id: str | None = None,
    resume: str | None = None,
) -> WorkerRunResult:
    """Run a print-mode worker with stream-json and read provenance.

    The provenance covers every helper the worker spawns. On Claude a helper's
    tool calls arrive in the stream. On Cursor they come from the chat
    transcripts under the scratch home, read before the handle closes.
    ``stream_tools`` holds only the calls the turn's own stream carried.
    ``session_id`` opens a Claude session and ``resume`` continues one on
    either vendor. ``effort`` is required beside ``model``, so every caller
    names the effort its verdict was produced at; ``''`` omits ``--effort``.
    """

    chosen = vendor.config(vendor_name)
    cmd = vendor.build_print_cmd(
        vendor=chosen.name,
        bin=bin_name,
        model=model,
        effort=effort,
        prompt=prompt,
        workspace=str(deploy.workspace),
        extra_args=list(extra_args or []),
        prompt_before_flags=prompt_before_flags,
        output_format="stream-json",
        session_id=session_id,
        resume=resume,
    )
    workdir = pathlib.Path(cwd or deploy.sandbox_project)
    env = dict(deploy.env)
    env["PWD"] = str(workdir)
    # Taken at launch, so a PATH the runner changed after micro_deploy
    # (a stub `gh` first, say) is the one the login profiles put back.
    env[WORKER_PATH_VAR] = env.get("PATH", "")
    # Taken before launch so a resumed session's earlier turns stay out of
    # this turn's database-derived tool records.
    session_watermark = (
        _opencode_session_row_watermark(deploy.scratch_home)
        if chosen.name == "deepseek"
        else 0
    )
    try:
        completed = subprocess.run(
            cmd,
            cwd=str(workdir),
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        rc = completed.returncode
        stdout = as_text(completed.stdout)
        stderr = as_text(completed.stderr)
    except subprocess.TimeoutExpired as exc:
        rc = -1
        stdout = as_text(exc.stdout)
        stderr = as_text(exc.stderr) + f"\n[TIMEOUT after {timeout}s]"

    parsed = parse_stream_json(chosen.name, stdout)
    if chosen.name == "deepseek" and parsed.failed_turn and rc == 0:
        rc = 1
    final = parsed.final_message or stdout
    stream_tools = list(parsed.tools)
    tools = list(parsed.tools)
    provenance_failure: str | None = None
    if chosen.name == "cursor":
        tools.extend(cursor_transcript_tools(deploy.scratch_home))
    if chosen.name == "deepseek":
        database_records = _opencode_session_tool_records(
            deploy.scratch_home,
            parsed.session_id,
            after_rowid=session_watermark,
        )
        if database_records is None:
            if _has_subagent_call(tools):
                provenance_failure = (
                    "OpenCode session database could not be read at "
                    f"{_opencode_db_path(deploy.scratch_home)}"
                )
        else:
            unconsumed = list(tools)
            fresh: list[ToolRecord] = []
            for database_record in database_records:
                match_index = next(
                    (
                        index
                        for index, record in enumerate(unconsumed)
                        if record.name == database_record.name
                        and record.input == database_record.input
                    ),
                    None,
                )
                if match_index is not None:
                    unconsumed.pop(match_index)
                else:
                    fresh.append(database_record)
            tools.extend(fresh)
    read_paths = paths_from_tools(
        tools,
        env=deploy.env,
        cwd=workdir,
        path_map=deploy.path_map,
    )
    out_of_set = classify_out_of_set(
        read_paths,
        scratch_home=deploy.scratch_home,
        sandbox_project=deploy.sandbox_project,
        cwd=workdir,
    )
    inside_checkout = classify_inside_checkout(read_paths, cwd=workdir)
    harness_copies = classify_harness_copy(
        read_paths,
        scratch_home=deploy.scratch_home,
        sandbox_project=deploy.sandbox_project,
        cwd=workdir,
    )
    return WorkerRunResult(
        returncode=rc,
        stdout=final,
        stderr=stderr,
        read_paths=read_paths,
        out_of_set_paths=out_of_set,
        inside_checkout_paths=inside_checkout,
        harness_copy_paths=harness_copies,
        session_id=parsed.session_id,
        tools=tools,
        stream_tools=stream_tools,
        offered_classes=parsed.offered_classes,
        provenance_failure=provenance_failure,
    )
