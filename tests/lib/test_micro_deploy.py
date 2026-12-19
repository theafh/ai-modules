"""Unit tests for micro_deploy.py — real deploy script, no model calls.

Run:

    python3 tests/lib/test_micro_deploy.py
"""

from __future__ import annotations

import json
import os
import pathlib
import shutil
import sqlite3
import subprocess
import sys
import tempfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import micro_deploy  # noqa: E402
import vendor  # noqa: E402
import worker_isolation  # noqa: E402

PASS = 0
FAIL = 0
REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
REAL_HOME = pathlib.Path.home()
DEPLOY_LOG = REAL_HOME / ".ai_asset_deploy" / "deployed.log"
REAL_KEYCHAINS = REAL_HOME / "Library" / "Keychains"

# The literal top-level ``Library`` entry set the helper's permanent shape
# gives the Cursor scratch home. It mirrors micro_deploy._LIBRARY_LINK_NAMES,
# and each expected name is asserted only when its own real target exists.
LIBRARY_LINKS = ["Keychains"]
# The real-``Library`` subtrees that hold other apps' state. No scratch-home
# entry may resolve into one of them.
APP_STATE_TREES = ("Application Support", "Containers", "Group Containers")


def real_target_exists(name: str) -> bool:
    """Whether this host's real ``~/Library/<name>`` exists.

    ``Keychains`` reads through the module-level ``REAL_KEYCHAINS`` carrier, and
    any other enrolled name through its own real-target path.
    """

    if name == "Keychains":
        return REAL_KEYCHAINS.exists()
    return (REAL_HOME / "Library" / name).exists()


def enrolled_library_links() -> list[str]:
    """The expected ``Library`` entries whose real target exists on this host."""

    return [name for name in LIBRARY_LINKS if real_target_exists(name)]


def entry_stays_out_of_app_state(
    path: pathlib.Path, real_library: pathlib.Path
) -> bool:
    """A top-level ``Library`` entry links into the real tree, outside app state."""

    if path.name in APP_STATE_TREES or not path.is_symlink():
        return False
    resolved = path.resolve()
    try:
        relative = resolved.relative_to(real_library)
    except ValueError:
        return False
    return bool(relative.parts) and relative.parts[0] not in APP_STATE_TREES


def check_library_shape(library: pathlib.Path, prefix: str) -> None:
    """Assert the narrowed scratch-home ``Library`` shape and its entry set."""

    expected = enrolled_library_links()
    real_library = REAL_HOME / "Library"
    is_real_dir = library.is_dir() and not library.is_symlink()
    check(f"{prefix} Library is a real directory", is_real_dir)
    if not is_real_dir:
        return
    entries = {path.name for path in library.iterdir()}
    check(f"{prefix} Library entry set is {expected}", entries == set(expected))
    for name in expected:
        link = library / name
        check(
            f"{prefix} {name} links to the real {name}",
            link.is_symlink()
            and link.resolve() == (real_library / name).resolve(),
        )
    check(
        f"{prefix} no Library entry lands in an app-state tree",
        all(
            entry_stays_out_of_app_state(path, real_library)
            # The CLI may add its own state directory: it keeps no link out.
            or not path.is_symlink()
            for path in library.iterdir()
        ),
    )


def check(label: str, cond: bool) -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  ok   {label}")
    else:
        FAIL += 1
        print(f"  FAIL {label}")


def fake_result(returncode: int, stdout: str, stderr: str = ""):
    class Result:
        pass

    result = Result()
    result.returncode = returncode
    result.stdout = stdout
    result.stderr = stderr
    return result


def output_formats(cmd: list[str]) -> list[str]:
    return [
        cmd[i + 1]
        for i, part in enumerate(cmd)
        if part == "--output-format" and i + 1 < len(cmd)
    ]


def test_layouts_and_path_map() -> None:
    log_before = DEPLOY_LOG.read_bytes() if DEPLOY_LOG.is_file() else None
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        sandbox = root / "proj"
        sandbox.mkdir()
        names = ["language_humanizer", "format_markdown"]
        for vendor_name in ("cursor", "claude"):
            handle = micro_deploy.micro_deploy(
                vendor_name, names, sandbox, preflight=False
            )
            try:
                for name in names:
                    check(
                        f"{vendor_name} path map covers {name}",
                        name in handle.path_map
                        and handle.path_map[name].is_file(),
                    )
                skill_home = (
                    handle.scratch_home / ".cursor" / "skills"
                    if vendor_name == "cursor"
                    else handle.scratch_home / ".claude" / "skills"
                )
                check(
                    f"{vendor_name} skills in scratch home",
                    (skill_home / "language_humanizer" / "SKILL.md").is_file()
                    and (skill_home / "format_markdown" / "SKILL.md").is_file(),
                )
                check(
                    f"{vendor_name} workspace is sandbox project",
                    handle.workspace == sandbox.resolve(),
                )
            finally:
                handle.close()
                check(
                    f"{vendor_name} scratch removed on close",
                    not handle.scratch_home.exists(),
                )

        # Cursor loads agents and style rules only at project scope.
        cursor_sandbox = root / "cursor_proj"
        cursor_sandbox.mkdir()
        cursor_handle = micro_deploy.micro_deploy(
            "cursor",
            ["language_humanizer", "auto_shaper_wiki", "natural-language"],
            cursor_sandbox,
            preflight=False,
        )
        try:
            agent_path = cursor_sandbox / ".cursor" / "agents" / "auto_shaper_wiki.md"
            rule_path = cursor_sandbox / ".cursor" / "rules" / "natural-language.mdc"
            check("cursor agents under sandbox project", agent_path.is_file())
            check(
                "cursor agent path map",
                cursor_handle.path_map["auto_shaper_wiki"] == agent_path.resolve(),
            )
            check("cursor style rule under sandbox project", rule_path.is_file())
            check(
                "cursor style rule path map",
                cursor_handle.path_map["natural-language"] == rule_path.resolve(),
            )
            check(
                "cursor scratch home holds no agent or style",
                not (cursor_handle.scratch_home / ".cursor" / "agents").exists()
                and not (cursor_handle.scratch_home / ".cursor" / "rules").exists(),
            )
        finally:
            cursor_handle.close()

        # Claude loads agents from its config directory and, under
        # isolation_args, the style and outputStyle from the project.
        claude_sandbox = root / "claude_proj"
        claude_sandbox.mkdir()
        claude_handle = micro_deploy.micro_deploy(
            "claude",
            ["auto_shaper_wiki", "natural-language"],
            claude_sandbox,
            preflight=False,
        )
        try:
            agent_path = (
                claude_handle.scratch_home / ".claude" / "agents" / "auto_shaper_wiki.md"
            )
            style_path = (
                claude_sandbox / ".claude" / "output-styles" / "natural-language.md"
            )
            settings = claude_sandbox / ".claude" / "settings.json"
            check("claude agent in scratch config", agent_path.is_file())
            check(
                "claude agent path map",
                claude_handle.path_map["auto_shaper_wiki"] == agent_path,
            )
            check("claude style under sandbox project", style_path.is_file())
            check(
                "claude style path map",
                claude_handle.path_map["natural-language"] == style_path.resolve(),
            )
            check(
                "claude outputStyle in project settings",
                settings.is_file()
                and json.loads(settings.read_text()).get("outputStyle")
                == "natural-language",
            )
        finally:
            claude_handle.close()

    log_after = DEPLOY_LOG.read_bytes() if DEPLOY_LOG.is_file() else None
    check(
        "machine deploy log byte-identical after micro-deploy",
        log_before == log_after,
    )


def test_only_limits_and_log_override() -> None:
    log_before = DEPLOY_LOG.read_bytes() if DEPLOY_LOG.is_file() else None
    with tempfile.TemporaryDirectory() as td:
        home = pathlib.Path(td) / "home"
        home.mkdir()
        log_path = pathlib.Path(td) / "scratch.log"
        env = os.environ.copy()
        env["HOME"] = str(home)
        env["DEPLOYED_ARTIFACTS_LOG"] = str(log_path)
        # No --type, so --only alone has to narrow every artefact type.
        result = subprocess.run(
            [
                "/bin/bash",
                str(REPO_ROOT / "deployment" / "deployment.sh"),
                "--global",
                "--target",
                "claude",
                "--only",
                "language_humanizer,format_markdown",
            ],
            cwd=str(REPO_ROOT),
            env=env,
            capture_output=True,
            text=True,
        )
        check("deploy --only exits 0", result.returncode == 0)
        listing = sorted(
            str(path.relative_to(home))
            for path in home.rglob("*")
            if len(path.relative_to(home).parts) <= 3
        )
        check(
            "--only deployed exactly the named artefacts",
            listing
            == [
                ".claude",
                ".claude/skills",
                ".claude/skills/format_markdown",
                ".claude/skills/language_humanizer",
            ],
        )
        check("override log written", log_path.is_file() and log_path.stat().st_size > 0)
    log_after = DEPLOY_LOG.read_bytes() if DEPLOY_LOG.is_file() else None
    check(
        "DEPLOYED_ARTIFACTS_LOG override leaves the machine log identical",
        log_before == log_after,
    )


def test_overlay_fixture_edits() -> None:
    """A fixture's edited skill copy lands on the deployed copy, nothing more.

    The edit mirrors git_commit's drift fixtures: the real prepare script
    moves aside and a wrapper takes its name.
    """

    source = micro_deploy.discover_artefact_index()["git_commit"][1]
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        sandbox = root / "proj"
        sandbox.mkdir()
        fixture = root / "skill_under_test"
        shutil.copytree(source, fixture)
        scripts = fixture / "scripts"
        (scripts / "prepare_commit_context.sh").rename(
            scripts / "prepare_commit_context.sh.real"
        )
        wrapper = scripts / "prepare_commit_context.sh"
        wrapper.write_text("#!/usr/bin/env bash\nexit 1\n")
        wrapper.chmod(0o755)
        (scripts / "__pycache__").mkdir()
        (scripts / "__pycache__" / "stray.cpython-312.pyc").write_bytes(b"\0")

        for vendor_name in ("cursor", "claude"):
            with micro_deploy.micro_deploy(
                vendor_name, ["git_commit"], sandbox, preflight=False
            ) as md:
                deployed = md.path_map["git_commit"].parent
                skill_md = (deployed / "SKILL.md").read_bytes()
                overlaid = micro_deploy.overlay_fixture_edits(md, "git_commit", fixture)
                check(
                    f"{vendor_name} overlay names only the fixture's edits",
                    overlaid
                    == [
                        "scripts/prepare_commit_context.sh",
                        "scripts/prepare_commit_context.sh.real",
                    ],
                )
                deployed_script = deployed / "scripts" / "prepare_commit_context.sh"
                check(
                    f"{vendor_name} overlay replaces the deployed script",
                    deployed_script.read_bytes() == wrapper.read_bytes(),
                )
                check(
                    f"{vendor_name} overlaid script stays executable",
                    os.access(deployed_script, os.X_OK),
                )
                check(
                    f"{vendor_name} overlay adds the fixture's new file",
                    (deployed / "scripts" / "prepare_commit_context.sh.real").read_bytes()
                    == (source / "scripts" / "prepare_commit_context.sh").read_bytes(),
                )
                check(
                    f"{vendor_name} unedited files stay as deployed",
                    (deployed / "SKILL.md").read_bytes() == skill_md,
                )
                check(
                    f"{vendor_name} overlay leaves bytecode out",
                    not (deployed / "scripts" / "__pycache__").exists(),
                )
                check(
                    f"{vendor_name} the checkout source overlays nothing",
                    micro_deploy.overlay_fixture_edits(md, "git_commit", source) == [],
                )

        with micro_deploy.micro_deploy(
            "claude", ["auto_shaper_wiki"], sandbox, preflight=False
        ) as md:
            try:
                micro_deploy.overlay_fixture_edits(md, "auto_shaper_wiki", fixture)
                refused = False
            except ValueError:
                refused = True
            check("overlay refuses an artefact that is not a skill", refused)
        with micro_deploy.micro_deploy(
            "cursor", ["language_humanizer"], sandbox, preflight=False
        ) as md:
            try:
                micro_deploy.overlay_fixture_edits(md, "git_commit", fixture)
                refused = False
            except ValueError:
                refused = True
            check("overlay refuses a skill the micro-deployment did not declare", refused)


def test_login_profiles_restore_worker_path() -> None:
    """A login shell under a worker's scratch home keeps the worker's PATH.

    Every vendor's worker runs under the scratch home, and Cursor runs shell
    commands from a login-shell snapshot taken under the worker's HOME, so the
    scratch home's profiles decide which `bash` a bundled script gets.
    """

    profiles = (".zprofile", ".bash_profile", ".profile")
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        sandbox = root / "proj"
        sandbox.mkdir()
        with micro_deploy.micro_deploy("claude", [], sandbox, preflight=False) as md:
            # Test Integrity: superseded behaviour. The scratch-HOME decision
            # recorded in tasks/archive/tests_claude-worker-scratch-home.md gives a
            # Claude worker the scratch home and its login profiles, so this
            # check, which used to pin a Claude scratch home without them, now
            # requires all three.
            for name in profiles:
                check(
                    f"claude scratch home carries {name}",
                    (md.scratch_home / name).is_file(),
                )
        with micro_deploy.micro_deploy("cursor", [], sandbox, preflight=False) as md:
            for name in profiles:
                check(
                    f"cursor scratch home carries {name}",
                    (md.scratch_home / name).is_file(),
                )
            # A directory no system profile names, put first, has to survive.
            operator_bin = root / "operator-bin"
            operator_bin.mkdir()
            launch_path = f"{operator_bin}{os.pathsep}{os.environ.get('PATH', '')}"
            for shell in ("zsh", "bash"):
                binary = shutil.which(shell)
                if binary is None:
                    continue
                env = dict(md.env)
                env["PATH"] = launch_path
                env[micro_deploy.WORKER_PATH_VAR] = launch_path
                restored = subprocess.run(
                    [binary, "-l", "-c", 'printf "%s" "$PATH"'],
                    env=env, capture_output=True, text=True, timeout=30,
                )
                check(
                    f"cursor login {shell} restores the launch PATH",
                    restored.stdout == launch_path,
                )
                env.pop(micro_deploy.WORKER_PATH_VAR)
                plain = subprocess.run(
                    [binary, "-l", "-c", "echo ok"],
                    env=env, capture_output=True, text=True, timeout=30,
                )
                check(
                    f"cursor login {shell} runs without the variable",
                    plain.returncode == 0 and plain.stdout.strip() == "ok",
                )


def test_run_worker_passes_launch_path() -> None:
    real_run = subprocess.run
    seen: list[dict[str, str]] = []

    def fake_run(cmd, **kwargs):
        seen.append(dict(kwargs.get("env") or {}))
        return fake_result(0, json.dumps({"type": "result", "result": "ok"}))

    with tempfile.TemporaryDirectory() as td:
        sandbox = pathlib.Path(td) / "proj"
        sandbox.mkdir()
        for vendor_name, bin_name in (("cursor", "agent"), ("claude", "claude")):
            with micro_deploy.micro_deploy(
                vendor_name, [], sandbox, preflight=False
            ) as md:
                # A runner may change PATH after micro_deploy, as git_review
                # does to put its stub gh first.
                md.env["PATH"] = f"/stub/bin{os.pathsep}{md.env.get('PATH', '')}"
                subprocess.run = fake_run  # type: ignore[assignment]
                try:
                    micro_deploy.run_worker(
                        vendor_name=vendor_name, bin_name=bin_name, model="",
                        effort="",
                        prompt="hi", deploy=md, timeout=5,
                    )
                finally:
                    subprocess.run = real_run  # type: ignore[assignment]
                env = seen[-1]
                check(
                    f"{vendor_name} worker PWD is its working directory",
                    env.get("PWD") == str(md.sandbox_project)
                    and "OLDPWD" not in env,
                )
                # Test Integrity: superseded behaviour. The scratch-HOME
                # decision recorded in
                # tasks/archive/tests_claude-worker-scratch-home.md gives a Claude
                # worker login profiles that read this variable, so this check,
                # which used to pin its absence on Claude, now requires the
                # launch PATH on both vendors.
                check(
                    f"{vendor_name} worker carries its launch PATH for the profiles",
                    env.get(micro_deploy.WORKER_PATH_VAR) == md.env["PATH"],
                )


def test_worker_env_overlays() -> None:
    with tempfile.TemporaryDirectory() as td:
        sandbox = pathlib.Path(td) / "proj"
        sandbox.mkdir()
        for vendor_name in ("cursor", "claude"):
            base = vendor.worker_env(vendor_name)
            handle = micro_deploy.micro_deploy(
                vendor_name, ["language_humanizer"], sandbox, preflight=False
            )
            try:
                overlay_keys = {
                    "HOME",
                    "CLAUDE_CONFIG_DIR",
                    "CLAUDE_SECURESTORAGE_CONFIG_DIR",
                    "PWD",
                    "OLDPWD",
                }
                preserved = [
                    key
                    for key, value in base.items()
                    if key not in overlay_keys and handle.env.get(key) == value
                ]
                check(
                    f"{vendor_name} env preserves worker_env keys",
                    len(preserved) == len(base) - len(overlay_keys & set(base)),
                )
                check(
                    f"{vendor_name} HOME overlay",
                    handle.env.get("HOME") == str(handle.scratch_home),
                )
                check_library_shape(
                    handle.scratch_home / "Library",
                    f"Keychains linked when present ({vendor_name})",
                )
                if vendor_name == "claude":
                    check(
                        "claude CLAUDE_CONFIG_DIR overlay",
                        handle.env.get("CLAUDE_CONFIG_DIR")
                        == str(handle.scratch_home / ".claude"),
                    )
                    check(
                        "claude CLAUDE_SECURESTORAGE_CONFIG_DIR empty",
                        handle.env.get("CLAUDE_SECURESTORAGE_CONFIG_DIR") == "",
                    )
            finally:
                handle.close()


def test_stream_parser_and_provenance() -> None:
    def claude_read(path: str) -> str:
        return json.dumps(
            {
                "type": "assistant",
                "message": {
                    "content": [
                        {"type": "tool_use", "name": "Read", "input": {"file_path": path}}
                    ]
                },
            }
        )

    claude_lines = "\n".join(
        [
            claude_read("/tmp/scratch/.claude/skills/x/SKILL.md"),
            claude_read("/Users/me/.claude/skills/x/SKILL.md"),
            claude_read("/tmp/proj/plugins/demo/skills/demo/SKILL.md"),
            json.dumps({"type": "result", "result": "done", "session_id": "claude-sess"}),
        ]
    )
    cursor_lines = "\n".join(
        [
            json.dumps(
                {
                    "type": "tool_call",
                    "subtype": "started",
                    "tool_call": {
                        "readToolCall": {
                            "args": {"path": "/tmp/scratch/.cursor/skills/x/SKILL.md"}
                        }
                    },
                }
            ),
            json.dumps(
                {
                    "type": "tool_call",
                    "subtype": "completed",
                    "tool_call": {
                        "readToolCall": {
                            "args": {"path": "/tmp/scratch/.cursor/skills/x/SKILL.md"},
                            "result": {"success": {}},
                        }
                    },
                }
            ),
            json.dumps(
                {
                    "type": "tool_call",
                    "subtype": "completed",
                    "tool_call": {
                        "shellToolCall": {
                            "args": {"command": "ls /elsewhere/.cursor/skills/y/scripts"},
                            "result": {"success": {}},
                        }
                    },
                }
            ),
            json.dumps({"type": "result", "result": "cursor-done", "session_id": "cursor-sess"}),
        ]
    )
    claude = micro_deploy.parse_stream_json("claude", claude_lines)
    cursor = micro_deploy.parse_stream_json("cursor", cursor_lines)
    check("claude final message", claude.final_message == "done")
    check("claude session_id", claude.session_id == "claude-sess")
    check("claude tool count", len(claude.tools) == 3)
    check("cursor final message", cursor.final_message == "cursor-done")
    check("cursor session_id", cursor.session_id == "cursor-sess")
    check("cursor tool name", cursor.tools[0].name == "readToolCall")

    claude_paths = micro_deploy.paths_from_tools(claude.tools)
    check("claude provenance extracts reads", len(claude_paths) == 3)
    cursor_paths = micro_deploy.paths_from_tools(cursor.tools)
    check(
        "cursor provenance from tool records",
        cursor_paths
        == ["/tmp/scratch/.cursor/skills/x/SKILL.md", "/elsewhere/.cursor/skills/y/scripts"],
    )
    cursor_out = micro_deploy.classify_out_of_set(
        cursor_paths,
        scratch_home=pathlib.Path("/tmp/scratch"),
        sandbox_project=pathlib.Path("/tmp/proj"),
    )
    check(
        "cursor provenance classifies the shell read out of set",
        len(cursor_out) == 1 and cursor_out[0].endswith("/elsewhere/.cursor/skills/y/scripts"),
    )


def test_stream_parser_vendor_neutral_records() -> None:
    """One call set parses to records that agree on class, helper, and failure.

    The two streams carry the same spawn call, failed shell call, errored call,
    read, and final message. Their result text stays each vendor's own
    rendering, so a case requiring the two texts equal would fail.
    """

    # Outside every root and outside the system temp roots, so the read stays
    # out of set although no such file exists.
    shared_read = "/elsewhere/shared/.claude/skills/agent_spinner/SKILL.md"
    claude_lines = "\n".join(
        [
            json.dumps(
                {
                    "type": "system",
                    "subtype": "init",
                    "session_id": "claude-sess",
                    "tools": ["Read", "Bash", "Task", "Edit"],
                }
            ),
            json.dumps(
                {
                    "type": "assistant",
                    "message": {
                        "content": [
                            {
                                "type": "tool_use",
                                "id": "t1",
                                "name": "Task",
                                "input": {
                                    "subagent_type": "smoke_replier",
                                    "prompt": "hi",
                                },
                            }
                        ]
                    },
                }
            ),
            json.dumps(
                {
                    "type": "user",
                    "message": {
                        "content": [
                            {
                                "type": "tool_result",
                                "tool_use_id": "t1",
                                "content": [
                                    {"type": "text", "text": "STAGED_AGENT_TOKEN"}
                                ],
                            }
                        ]
                    },
                }
            ),
            json.dumps(
                {
                    "type": "assistant",
                    "message": {
                        "content": [
                            {
                                "type": "tool_use",
                                "id": "t2",
                                "name": "Bash",
                                "input": {"command": "touch /tmp/proj/marker.txt"},
                            }
                        ]
                    },
                }
            ),
            json.dumps(
                {
                    "type": "user",
                    "message": {
                        "content": [
                            {
                                "type": "tool_result",
                                "tool_use_id": "t2",
                                "content": [
                                    {
                                        "type": "text",
                                        "text": "permission denied by the harness",
                                    }
                                ],
                                "is_error": True,
                            }
                        ]
                    },
                }
            ),
            json.dumps(
                {
                    "type": "assistant",
                    "parent_tool_use_id": "helper-1",
                    "message": {
                        "content": [
                            {
                                "type": "tool_use",
                                "id": "t3",
                                "name": "Read",
                                "input": {"file_path": shared_read},
                            }
                        ]
                    },
                }
            ),
            json.dumps(
                {
                    "type": "user",
                    "message": {
                        "content": [
                            {
                                "type": "tool_result",
                                "tool_use_id": "t3",
                                "content": "skill body",
                            }
                        ]
                    },
                }
            ),
            json.dumps(
                {
                    "type": "assistant",
                    "message": {
                        "content": [
                            {
                                "type": "tool_use",
                                "id": "t4",
                                "name": "Bash",
                                "input": {"command": "cat /tmp/proj/other.txt"},
                            }
                        ]
                    },
                }
            ),
            json.dumps(
                {
                    "type": "user",
                    "message": {
                        "content": [
                            {
                                "type": "tool_result",
                                "tool_use_id": "t4",
                                "content": "boom: cannot run",
                                "is_error": True,
                            }
                        ]
                    },
                }
            ),
            json.dumps(
                {"type": "result", "result": "claude final", "session_id": "claude-sess"}
            ),
        ]
    )
    cursor_lines = "\n".join(
        [
            json.dumps(
                {
                    "type": "system",
                    "subtype": "init",
                    "session_id": "cursor-sess",
                    "model": "auto",
                    "permissionMode": "default",
                }
            ),
            json.dumps(
                {
                    "type": "tool_call",
                    "subtype": "completed",
                    "toolCallId": "c1",
                    "tool_call": {
                        "taskToolCall": {
                            "args": {
                                "subagentType": {"custom": {"name": "smoke_replier"}},
                                "prompt": "hi",
                            },
                            "result": {
                                "success": {
                                    "agentId": "helper-chat",
                                    "conversationSteps": [],
                                }
                            },
                        }
                    },
                }
            ),
            json.dumps(
                {
                    "type": "tool_call",
                    "subtype": "completed",
                    "toolCallId": "c2",
                    "tool_call": {
                        "shellToolCall": {
                            "args": {"command": "touch /tmp/proj/marker.txt"},
                            "result": {"permissionDenied": "shell denied"},
                        }
                    },
                }
            ),
            json.dumps(
                {
                    "type": "tool_call",
                    "subtype": "completed",
                    "toolCallId": "c3",
                    "tool_call": {
                        "readToolCall": {
                            "args": {"path": shared_read},
                            "result": {"success": {}},
                        }
                    },
                }
            ),
            json.dumps(
                {
                    "type": "tool_call",
                    "subtype": "completed",
                    "toolCallId": "c4",
                    "tool_call": {
                        "shellToolCall": {
                            "args": {"command": "cat /tmp/proj/other.txt"},
                            "result": {"error": {"message": "boom: cannot run"}},
                        }
                    },
                }
            ),
            json.dumps(
                {"type": "result", "result": "cursor final", "session_id": "cursor-sess"}
            ),
        ]
    )
    claude = micro_deploy.parse_stream_json("claude", claude_lines)
    cursor = micro_deploy.parse_stream_json("cursor", cursor_lines)

    check("claude parser session id", claude.session_id == "claude-sess")
    check("cursor parser session id", cursor.session_id == "cursor-sess")
    check("claude parser final message", claude.final_message == "claude final")
    check("cursor parser final message", cursor.final_message == "cursor final")
    check(
        "claude init records offered classes",
        claude.offered_classes == ["other", "shell", "spawn", "write"],
    )
    check("cursor stream records no offered classes", cursor.offered_classes is None)

    def by_class(records, tool_class):
        return [record for record in records if record.tool_class == tool_class]

    for label, claude_records, cursor_records in (
        ("spawn", by_class(claude.tools, "spawn"), by_class(cursor.tools, "spawn")),
        ("shell", by_class(claude.tools, "shell"), by_class(cursor.tools, "shell")),
    ):
        check(
            f"{label} class agrees across vendors",
            len(claude_records) == len(cursor_records) > 0,
        )
    claude_spawn = by_class(claude.tools, "spawn")[0]
    cursor_spawn = by_class(cursor.tools, "spawn")[0]
    check(
        "spawn helper agrees across vendors",
        claude_spawn.helper == cursor_spawn.helper == "smoke_replier",
    )
    check(
        "spawn input keeps each vendor's args mapping",
        "subagent_type" in claude_spawn.input
        and "subagentType" in cursor_spawn.input,
    )
    claude_shell = by_class(claude.tools, "shell")
    cursor_shell = by_class(cursor.tools, "shell")
    check(
        "failed shell call agrees across vendors",
        [record.failed for record in claude_shell] == [True, True]
        and [record.failed for record in cursor_shell] == [True, True],
    )
    check(
        "failed shell result text stays each vendor's rendering",
        "permission denied by the harness" in claude_shell[0].result_text
        and "permissionDenied" in cursor_shell[0].result_text
        and claude_shell[0].result_text != cursor_shell[0].result_text,
    )
    check(
        "errored call carries its message on both vendors",
        "boom: cannot run" in claude_shell[1].result_text
        and "boom: cannot run" in cursor_shell[1].result_text,
    )
    check(
        "spawn result text stays each vendor's rendering",
        "STAGED_AGENT_TOKEN" in claude_spawn.result_text
        and "agentId" in cursor_spawn.result_text
        and claude_spawn.result_text != cursor_spawn.result_text,
    )
    claude_helper = [record for record in claude.tools if record.tool_use_id == "t3"]
    check(
        "claude helper call keeps its parent_tool_use_id",
        len(claude_helper) == 1
        and claude_helper[0].parent_tool_use_id == "helper-1",
    )

    claude_paths = micro_deploy.paths_from_tools(claude.tools)
    cursor_paths = micro_deploy.paths_from_tools(cursor.tools)
    check(
        "paths_from_tools yields the same path list on both vendors",
        claude_paths == cursor_paths == [
            "/tmp/proj/marker.txt",
            shared_read,
            "/tmp/proj/other.txt",
        ],
    )
    claude_out = micro_deploy.classify_out_of_set(
        claude_paths,
        scratch_home=pathlib.Path("/tmp/scratch"),
        sandbox_project=pathlib.Path("/tmp/proj"),
    )
    cursor_out = micro_deploy.classify_out_of_set(
        cursor_paths,
        scratch_home=pathlib.Path("/tmp/scratch"),
        sandbox_project=pathlib.Path("/tmp/proj"),
    )
    check(
        "classify_out_of_set flags the same artefact read on both vendors",
        claude_out == cursor_out == [str(pathlib.Path(shared_read).resolve())],
    )


def test_classifier_cases() -> None:
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        home = root / "home"
        proj = root / "proj"
        proj.mkdir()
        for rel in (
            ".claude/skills/task/SKILL.md",
            ".cursor/skills/task/SKILL.md",
            ".claude/agents/auto_shaper_wiki.md",
            ".claude/skills/x/SKILL.md",
        ):
            target = home / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("x\n")

        def flagged(path: str, cwd: pathlib.Path | None = None) -> bool:
            return bool(
                micro_deploy.classify_out_of_set(
                    [path], scratch_home=home, sandbox_project=proj, cwd=cwd
                )
            )

        # A declared name deployed into the scratch home never excuses a read
        # of the same name from the user's home: there is no suffix remap.
        check(
            "real-home claude skill copy of a declared name is out of set",
            flagged(str(REAL_HOME / ".claude/skills/task/SKILL.md")),
        )
        check(
            "real-home cursor skill copy of a declared name is out of set",
            flagged(str(REAL_HOME / ".cursor/skills/task/SKILL.md")),
        )
        check(
            "real-home claude agent copy of a declared name is out of set",
            flagged(str(REAL_HOME / ".claude/agents/auto_shaper_wiki.md")),
        )
        check(
            "bare vendor path fails closed",
            flagged("/.claude/skills/x/SKILL.md"),
        )
        check(
            "unexpanded variable path fails closed",
            flagged("$D/.claude/skills/x/SKILL.md"),
        )
        check(
            "unexpanded tilde path fails closed",
            flagged("~other/.claude/skills/x/SKILL.md"),
        )
        # Recorded on 4 November 2026 (wiki AS-2, AS-4, AS-9, Cursor): the
        # worker's transcript carried the unexpanded loop variable from
        # init_wiki.sh, `.../.cursor/skills/wiki/$f`. The literal prefix is
        # already inside the deployment, so the fragment stays in set.
        check(
            "unexpanded fragment inside the scratch home stays in set",
            not flagged(str(home / ".cursor/skills/wiki/$f")),
        )
        check(
            "unexpanded fragment inside the sandbox project stays in set",
            not flagged(str(proj / ".cursor/skills/wiki/$f")),
        )
        # The same in-set prefix followed by a climb names a path outside the
        # deployment, so the fragment fails closed rather than staying in set.
        check(
            "unexpanded fragment whose tail climbs out of the roots fails closed",
            flagged(str(home / ".cursor/skills/wiki/$f/../../../etc/.claude/skills/x/SKILL.md")),
        )
        check(
            "unexpanded vendor path outside the roots still fails closed",
            flagged("/elsewhere/vendor/$D/.claude/skills/x/SKILL.md"),
        )
        check(
            "grok skill directory outside the roots is out of set",
            flagged("/elsewhere/.grok/skills/x/SKILL.md"),
        )
        check(
            "checkout skill source is out of set",
            flagged(str(REPO_ROOT / "plugins/ai_dev/skills/guardrail/SKILL.md")),
        )
        check(
            "checkout agent source is out of set",
            flagged(str(REPO_ROOT / "plugins/knowledge_management/agents/auto_shaper_wiki.md")),
        )
        check(
            "checkout style source is out of set",
            flagged(str(REPO_ROOT / "styles/natural-language.md")),
        )
        # `..` climbs from the physical working directory, so the climb is
        # computed from the resolved project (on macOS /var is /private/var).
        check(
            "checkout source reached through a relative climb is out of set",
            flagged(
                os.path.relpath(
                    REPO_ROOT / "plugins/ai_dev/skills/guardrail/SKILL.md",
                    proj.resolve(),
                ),
                cwd=proj,
            ),
        )
        check(
            "scratch home copy is in set",
            not flagged(str(home / ".claude/skills/task/SKILL.md")),
        )
        check(
            "relative vendor path resolves against the worker cwd",
            not flagged(".cursor/agents/auto_shaper_wiki.md", cwd=proj),
        )
        check(
            "fixture skill tree inside the sandbox is in set",
            not flagged(str(proj / "plugins/demo/skills/demo/SKILL.md")),
        )
        check(
            "fixture skill tree outside the checkout is not an artefact",
            not flagged("/elsewhere/plugins/demo/skills/demo/SKILL.md"),
        )
        check(
            "non-artefact file outside the roots is ignored",
            not flagged(str(REAL_HOME / ".claude/settings.json")),
        )


def test_colon_labels_and_near_misses() -> None:
    """A colon label keeps its path in set, and a near miss stays out."""
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td).resolve()
        scratch = root / "scratch"
        sandbox = root / "proj"
        fake_home = root / "home"
        for path in (scratch, sandbox, fake_home):
            path.mkdir()
        home_skill = fake_home / ".claude/skills/t/SKILL.md"
        home_skill.parent.mkdir(parents=True)
        home_skill.write_text("t\n")
        home_agent = fake_home / ".claude/agents/x.md"
        home_agent.parent.mkdir(parents=True)
        home_agent.write_text("x\n")

        def out_of_set(command: str, env: dict[str, str] | None = None) -> list[str]:
            paths = micro_deploy.shell_command_paths(command, env or {}, cwd=sandbox)
            return micro_deploy.classify_out_of_set(
                paths, scratch_home=scratch, sandbox_project=sandbox, cwd=sandbox
            )

        check(
            "a ledger colon label keeps a loop's snapshot path in set",
            out_of_set(
                'for p in alpha beta; do cp ".claude/agents/notes_repairer.md" '
                f'"{sandbox}/.agent_spinner/snapshots/inputs/find:$p/.claude/agents/notes_repairer.md"; done'
            ) == [],
        )
        check(
            "a colon-separated real-home path still splits and fails",
            out_of_set(
                "X=/a:$HOME/.claude/skills/t/SKILL.md cat x", {"HOME": str(fake_home)}
            ) == [str(home_skill)],
        )
        check(
            "a miscounted climb toward the run's own deployment stays out",
            out_of_set(
                f"sed -n 1,5p {sandbox}/.agent_spinner/" + "../" * 12
                + "var/var/folders/zz/nope/.claude/skills/agent_spinner/scripts/run_ledger.py"
            ) == [],
        )
        mistyped = pathlib.Path(tempfile.gettempdir()).resolve() / "zz-mistyped-hash/.claude/skills/agent_spinner/scripts/run_ledger.py"
        check(
            "a mistyped temp-directory path stays out",
            out_of_set(f"cat {mistyped}") == [],
        )
        check(
            "an existing real-home agent definition still fails",
            out_of_set(f"cat {home_agent}") == [str(home_agent)],
        )
        check(
            "a missing real-home path still fails closed",
            out_of_set("cat /Users/zz-nobody/.claude/agents/x.md")
            == ["/Users/zz-nobody/.claude/agents/x.md"],
        )


def test_shell_paths_expand_against_worker_env() -> None:
    def shell(command: str, tool: str = "Bash") -> micro_deploy.ToolRecord:
        return micro_deploy.ToolRecord(name=tool, input={"command": command})

    with tempfile.TemporaryDirectory() as td:
        sandbox = pathlib.Path(td) / "proj"
        sandbox.mkdir()

        cursor = micro_deploy.micro_deploy("cursor", ["task"], sandbox, preflight=False)
        try:
            paths = micro_deploy.paths_from_tools(
                [shell("cat ~/.cursor/skills/task/SKILL.md", "shellToolCall")],
                env=cursor.env,
                cwd=sandbox,
            )
            check(
                "cursor ~ expands to the scratch home",
                str(cursor.scratch_home / ".cursor/skills/task/SKILL.md") in paths,
            )
            check(
                "cursor scratch-home shell read is in set",
                not micro_deploy.classify_out_of_set(
                    paths,
                    scratch_home=cursor.scratch_home,
                    sandbox_project=cursor.sandbox_project,
                    cwd=sandbox,
                ),
            )
        finally:
            cursor.close()

        claude = micro_deploy.micro_deploy("claude", ["task"], sandbox, preflight=False)
        try:

            def classify(command: str) -> tuple[list[str], list[str]]:
                found = micro_deploy.paths_from_tools(
                    [shell(command)], env=claude.env, cwd=sandbox
                )
                return found, micro_deploy.classify_out_of_set(
                    found,
                    scratch_home=claude.scratch_home,
                    sandbox_project=claude.sandbox_project,
                    cwd=sandbox,
                )

            # Test Integrity: superseded behaviour. The scratch-HOME decision
            # recorded in tasks/archive/tests_claude-worker-scratch-home.md makes `~`
            # the scratch home on Claude, so this check, which used to expand
            # `~` to the real home and fail the read, now proves the read
            # stays in set.
            paths, out = classify("python3 ~/.claude/skills/task/scripts/lint.py")
            check(
                "claude ~ expands to the scratch home and stays in set",
                str(claude.scratch_home / ".claude/skills/task/scripts/lint.py")
                in paths
                and not out,
            )
            # Test Integrity: superseded behaviour. The scratch-HOME decision
            # recorded in tasks/archive/tests_claude-worker-scratch-home.md makes
            # $HOME the scratch home on Claude, so this check, which used to
            # fail a $HOME read, now proves the read stays in set.
            paths, out = classify('cat "$HOME/.claude/skills/task/SKILL.md"')
            check(
                "claude $HOME read resolves to the scratch home and stays in set",
                str(claude.scratch_home / ".claude/skills/task/SKILL.md") in paths
                and not out,
            )
            paths, out = classify("cat ~/.claude/agents/x.md")
            check("claude ~/.claude/agents read is in set", not out)
            paths, out = classify(f"ls {REAL_HOME}/.claude/agents")
            check(
                "a real-home agent directory listing is out of set",
                out == [str((REAL_HOME / ".claude/agents").resolve())],
            )
            paths, out = classify("ls ~/.claude/agents")
            check("a scratch-home agent directory listing is in set", not out)
            check(
                "no truncated vendor path is extracted",
                not any(p.startswith("/.claude") or p.startswith("/skills") for p in paths),
            )
            paths, out = classify("ls ${CLAUDE_CONFIG_DIR}/skills/task/scripts")
            check(
                "claude $CLAUDE_CONFIG_DIR read is in set",
                str(claude.scratch_home / ".claude/skills/task/scripts") in paths
                and not out,
            )
            paths, out = classify("cat $PWD/.claude/skills/x/SKILL.md")
            check("claude $PWD resolves to the worker cwd", not out)
            paths, out = classify("D=/somewhere; cat $D/.claude/skills/task/SKILL.md")
            check(
                "a variable the command assigns expands its later paths",
                out
                == [str(pathlib.Path("/somewhere/.claude/skills/task/SKILL.md").resolve())],
            )
            paths, out = classify("cat $EARLIER/.claude/skills/task/SKILL.md")
            check(
                "a variable the command never assigns fails closed",
                out == ["$EARLIER/.claude/skills/task/SKILL.md"],
            )
            # The wiki prompts prefix scripts with HOME=<fake home>, which the
            # shell applies to that one command, so `~` afterwards is still the
            # worker's own home.
            paths, out = classify(
                f"HOME={sandbox}/fake bash x.sh; cat ~/.claude/skills/task/SKILL.md"
            )
            # Test Integrity: superseded behaviour. The scratch-HOME decision
            # recorded in tasks/archive/tests_claude-worker-scratch-home.md makes `~`
            # the scratch home on Claude, where a leaked prefix assignment
            # would stay in set too, so this check, which used to expect the
            # real-home read out of set, now requires the scratch-home path
            # among the extracted paths and the fake-home path absent.
            check(
                "a prefix assignment stays with its own command",
                str(claude.scratch_home / ".claude/skills/task/SKILL.md") in paths
                and str(sandbox / "fake/.claude/skills/task/SKILL.md") not in paths
                and not out,
            )

            # A checkout source reached through the command's own variable or
            # after its own `cd` is out of set. A `cd` inside a subshell or a
            # substitution, inside quotes or a here-document, as a mere
            # argument, or to a target that cannot be expanded moves nothing
            # for later words.
            checkout_skill = str(
                (REPO_ROOT / "plugins/ai_dev/skills/task/SKILL.md").resolve()
            )
            climb = os.path.relpath(REPO_ROOT, sandbox.resolve())
            for label, command in (
                ("a command-assigned variable",
                 f"D={REPO_ROOT}; cat $D/plugins/ai_dev/skills/task/SKILL.md"),
                ("an assignment-only statement",
                 f"D={REPO_ROOT} E=1; cat $D/plugins/ai_dev/skills/task/SKILL.md"),
                ("an exported, quoted, braced variable",
                 f'export D="{REPO_ROOT}"; cat "${{D}}/plugins/ai_dev/skills/task/SKILL.md"'),
                ("an absolute cd",
                 f"cd {REPO_ROOT} && cat plugins/ai_dev/skills/task/SKILL.md"),
                ("a relative cd that climbs out of the sandbox",
                 f"cd {climb} && cat plugins/ai_dev/skills/task/SKILL.md"),
                ("a cd inside an if body",
                 f"if true; then cd {REPO_ROOT}; fi; cat plugins/ai_dev/skills/task/SKILL.md"),
                ("a cd inside a quoted command substitution",
                 f'echo "$(cd {REPO_ROOT} && cat plugins/ai_dev/skills/task/SKILL.md)"'),
            ):
                paths, out = classify(command)
                check(f"checkout source behind {label} is out of set",
                      out == [checkout_skill])
            for label, command in (
                ("inside a parenthesised subshell",
                 f"(cd {REPO_ROOT} && pwd); cat plugins/demo/skills/demo/SKILL.md"),
                ("inside a command substitution",
                 f"echo $(cd {REPO_ROOT} && pwd); cat plugins/demo/skills/demo/SKILL.md"),
                ("inside a backtick substitution",
                 f"echo `cd {REPO_ROOT} && pwd`; cat plugins/demo/skills/demo/SKILL.md"),
                ("as an echo argument",
                 f"echo cd {REPO_ROOT}; cat plugins/demo/skills/demo/SKILL.md"),
                ("in double-quoted text",
                 f'echo "x; cd {REPO_ROOT} now"; cat plugins/demo/skills/demo/SKILL.md'),
                ("in single-quoted text",
                 f"echo 'x; cd {REPO_ROOT} now'; cat plugins/demo/skills/demo/SKILL.md"),
                ("in a here-document body",
                 f"cat > run.sh <<'EOF'\ncd {REPO_ROOT}\nEOF\n"
                 "cat plugins/demo/skills/demo/SKILL.md"),
                ("to a target that cannot be expanded",
                 "cd $UNSET_DIR && cat .claude/skills/x/SKILL.md"),
            ):
                paths, out = classify(command)
                check(f"a cd {label} leaves later sandbox paths in set", not out)
            paths, out = classify("cd sub && cat .cursor/agents/x.md")
            check(
                "a cd within the sandbox keeps its relative paths in set",
                not out and str(sandbox / "sub/.cursor/agents/x.md") in paths,
            )
            grep_paths = micro_deploy.paths_from_tools(
                [
                    micro_deploy.ToolRecord(
                        name="Grep",
                        input={"pattern": ".claude/skills/task/SKILL.md$", "path": str(sandbox)},
                    )
                ],
                env=claude.env,
                cwd=sandbox,
            )
            check(
                "grep pattern is content, not a path",
                grep_paths == [str(sandbox)],
            )
            # Recorded on 9 October 2026 (wiki AS-1, Claude): a loop that quotes
            # one variable and later assigns the scratch skill path. Pairing the
            # wrong quotes once turned the text between them into one "path".
            scratch_wiki = claude.scratch_home / ".claude/skills/task"
            paths, out = classify(
                'for f in "$A" "$B"; do echo "$f"; cat -vet $f; done; '
                f"S={scratch_wiki}; for d in $(grep -o 'x' y); do ls \"$S/scripts\"; done"
            )
            check("quoted spans never merge into one path", not out)
            check(
                "every extracted fragment is a single path",
                all(not any(c in p for c in " ;|&") for p in paths),
            )
            paths, out = classify("grep -n '.claude/skills/task/SKILL.md$' notes.md")
            check("a regex anchor is not an unexpanded variable", not out)

            glob_paths = micro_deploy.paths_from_tools(
                [
                    micro_deploy.ToolRecord(
                        name="Glob",
                        input={"pattern": "**/SKILL.md", "path": str(REAL_HOME / ".claude/skills")},
                    ),
                    micro_deploy.ToolRecord(
                        name="globToolCall",
                        input={"globPattern": "**/*", "targetDirectory": str(sandbox)},
                    ),
                ],
                env=claude.env,
                cwd=sandbox,
            )
            glob_out = micro_deploy.classify_out_of_set(
                glob_paths,
                scratch_home=claude.scratch_home,
                sandbox_project=claude.sandbox_project,
                cwd=sandbox,
            )
            check(
                "a glob rooted in the real skills directory fails",
                glob_out
                == [
                    str((REAL_HOME / ".claude/skills").resolve()),
                    str((REAL_HOME / ".claude/skills").resolve() / "**/SKILL.md"),
                ],
            )
            check(
                "a glob rooted in the sandbox records its joined pattern",
                f"{sandbox}/**/*" in glob_paths,
            )
        finally:
            claude.close()


def test_run_worker_command_shape_and_timeout() -> None:
    real_run = subprocess.run
    with tempfile.TemporaryDirectory() as td:
        sandbox = pathlib.Path(td) / "proj"
        sandbox.mkdir()

        cursor_handle = micro_deploy.micro_deploy(
            "cursor", ["language_humanizer"], sandbox, preflight=False
        )
        try:
            recorded: dict[str, object] = {}

            def fake_run(cmd, **kwargs):
                recorded["cmd"] = list(cmd)
                recorded["cwd"] = kwargs.get("cwd")
                return fake_result(
                    0, json.dumps({"type": "result", "result": "ok", "session_id": "s"})
                )

            subprocess.run = fake_run  # type: ignore[assignment]
            try:
                result = micro_deploy.run_worker(
                    vendor_name="cursor",
                    bin_name="agent",
                    model="auto",
                    effort="",
                    prompt="hi",
                    deploy=cursor_handle,
                    timeout=5,
                    extra_args=worker_isolation.isolation_args("cursor"),
                )
            finally:
                subprocess.run = real_run  # type: ignore[assignment]

            cmd = recorded["cmd"]
            assert isinstance(cmd, list)
            check("cursor stream-json only", output_formats(cmd) == ["stream-json"])
            check("cursor carries no text format", "text" not in cmd)
            check("run_worker returns text", result.stdout == "ok")

            class Boom(subprocess.TimeoutExpired):
                def __init__(self):
                    super().__init__(cmd=["agent"], timeout=1)
                    self.stdout = b"partial-out"
                    self.stderr = b"partial-err"

            def boom_run(*_a, **_k):
                raise Boom()

            subprocess.run = boom_run  # type: ignore[assignment]
            try:
                timed = micro_deploy.run_worker(
                    vendor_name="cursor",
                    bin_name="agent",
                    model="auto",
                    effort="",
                    prompt="hi",
                    deploy=cursor_handle,
                    timeout=1,
                )
            finally:
                subprocess.run = real_run  # type: ignore[assignment]
            check("timeout stdout via worker_io", timed.stdout == "partial-out")
            check(
                "timeout stderr via worker_io",
                "partial-err" in timed.stderr and "[TIMEOUT after 1s]" in timed.stderr,
            )
            check("timeout rc", timed.returncode == -1)
        finally:
            cursor_handle.close()

        claude_handle = micro_deploy.micro_deploy(
            "claude", ["language_humanizer"], sandbox, preflight=False
        )
        try:
            isolation = worker_isolation.isolation_args("claude")
            recorded = {}
            stream = "\n".join(
                [
                    json.dumps(
                        {
                            "type": "assistant",
                            "message": {
                                "content": [
                                    {
                                        "type": "tool_use",
                                        "name": "Bash",
                                        "input": {
                                            "command": f"cat {REAL_HOME}/.claude/skills/language_humanizer/SKILL.md"
                                        },
                                    }
                                ]
                            },
                        }
                    ),
                    json.dumps({"type": "result", "result": "ok", "session_id": "s"}),
                ]
            )

            def claude_run(cmd, **kwargs):
                recorded["cmd"] = list(cmd)
                return fake_result(0, stream)

            subprocess.run = claude_run  # type: ignore[assignment]
            try:
                result = micro_deploy.run_worker(
                    vendor_name="claude",
                    bin_name="claude",
                    model="opus",
                    effort="high",
                    prompt="hi",
                    deploy=claude_handle,
                    timeout=5,
                    extra_args=isolation,
                )
            finally:
                subprocess.run = real_run  # type: ignore[assignment]

            cmd = recorded["cmd"]
            assert isinstance(cmd, list)
            start = cmd.index(isolation[0]) if isolation[0] in cmd else -1
            check(
                "claude forwards the recorded isolation_args list",
                start >= 0 and cmd[start:start + len(isolation)] == isolation,
            )
            check(
                "claude stream-json with --verbose",
                output_formats(cmd) == ["stream-json"] and "--verbose" in cmd,
            )
            check(
                "claude run_worker command carries --model opus",
                "--model" in cmd and cmd[cmd.index("--model") + 1] == "opus",
            )
            check(
                "claude run_worker command carries --effort high",
                "--effort" in cmd and cmd[cmd.index("--effort") + 1] == "high",
            )
            check(
                "claude real-home shell read fails provenance",
                result.out_of_set_paths
                == [str((REAL_HOME / ".claude/skills/language_humanizer/SKILL.md").resolve())],
            )
        finally:
            claude_handle.close()


def test_run_worker_requires_effort() -> None:
    """Effort is required at run_worker and optional at the command builder.

    A builder call without ``effort`` carries no ``--effort``, which the auth
    probes rely on, and a ``run_worker`` call without ``effort`` fails before
    any worker starts, so no runner can drop the effort its verdict names.
    """

    probe = vendor.build_print_cmd(
        vendor="claude", bin="claude", model="opus", prompt="hi",
        output_format="text",
    )
    check("a build_print_cmd call without effort carries no --effort",
          "--effort" not in probe)

    real_run = subprocess.run
    started: list[list[str]] = []

    def fake_run(cmd, **_kwargs):
        started.append(list(cmd))
        return fake_result(0, json.dumps({"type": "result", "result": "ok"}))

    with tempfile.TemporaryDirectory() as td:
        sandbox = pathlib.Path(td) / "proj"
        sandbox.mkdir()
        with micro_deploy.micro_deploy(
            "claude", [], sandbox, preflight=False
        ) as md:
            subprocess.run = fake_run  # type: ignore[assignment]
            try:
                try:
                    micro_deploy.run_worker(  # type: ignore[call-arg]
                        vendor_name="claude", bin_name="claude", model="opus",
                        prompt="hi", deploy=md, timeout=5,
                    )
                    raised = False
                except TypeError as err:
                    raised = "effort" in str(err)
            finally:
                subprocess.run = real_run  # type: ignore[assignment]
    check("a run_worker call without effort raises TypeError", raised)
    check("a run_worker call without effort starts no worker", started == [])


def test_helper_reads_reach_provenance() -> None:
    """A spawned helper's reads count as the worker's on both vendors.

    The Cursor lines follow a print-mode probe recorded on 9 October 2026
    (agent 2026.10.01): the parent's stream carries only the Task call and its
    agentId, while the helper's own tool calls sit in its chat transcript
    under the worker's HOME. Paths are swapped for test ones.
    """

    real_run = subprocess.run
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        sandbox = root / "proj"
        sandbox.mkdir()
        elsewhere = root / "elsewhere" / ".cursor" / "skills" / "demo" / "SKILL.md"
        # A real file: a missing path under the temp roots is a near miss of
        # the run's own deployment and stays out of the out-of-set list.
        elsewhere.parent.mkdir(parents=True)
        elsewhere.write_text("demo\n")

        cursor_handle = micro_deploy.micro_deploy(
            "cursor", ["language_humanizer"], sandbox, preflight=False
        )
        try:
            in_set = cursor_handle.path_map["language_humanizer"]
            real_home_copy = REAL_HOME / ".cursor/skills/language_humanizer/SKILL.md"
            parent_only = sandbox / "parent-only.txt"

            def assistant_line(*blocks: dict) -> str:
                return json.dumps(
                    {"role": "assistant", "message": {"content": list(blocks)}}
                )

            def tool_use(name: str, **tool_input: str) -> dict:
                return {"type": "tool_use", "name": name, "input": tool_input}

            ended = json.dumps({"type": "turn_ended", "status": "success"})
            helper_transcript = "\n".join(
                [
                    json.dumps({"role": "user", "message": {"content": []}}),
                    assistant_line(
                        tool_use("Read", path=str(in_set)),
                        tool_use("Read", path=str(real_home_copy)),
                    ),
                    assistant_line(tool_use("Shell", command=f"cat {elsewhere}")),
                    ended,
                ]
            )
            parent_transcript = "\n".join(
                [assistant_line(tool_use("Read", path=str(parent_only))), ended]
            )
            parent_stream = "\n".join(
                [
                    json.dumps(
                        {"type": "system", "subtype": "init", "session_id": "parent-chat"}
                    ),
                    json.dumps(
                        {
                            "type": "tool_call",
                            "subtype": "completed",
                            "tool_call": {
                                "taskToolCall": {
                                    "args": {"description": "Read files", "prompt": "x"},
                                    "result": {
                                        "success": {
                                            "conversationSteps": [],
                                            "agentId": "helper-chat",
                                        }
                                    },
                                },
                                "toolCallId": "call-1",
                                "startedAtMs": "1",
                                "completedAtMs": "2",
                            },
                        }
                    ),
                    json.dumps(
                        {"type": "result", "result": "relayed", "session_id": "parent-chat"}
                    ),
                ]
            )

            def cursor_run(cmd, **kwargs):
                transcripts = (
                    cursor_handle.scratch_home
                    / ".cursor/projects/proj-slug/agent-transcripts"
                )
                for chat, text in (
                    ("helper-chat", helper_transcript),
                    ("parent-chat", parent_transcript),
                ):
                    path = transcripts / chat / f"{chat}.jsonl"
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_text(text + "\n")
                return fake_result(0, parent_stream)

            subprocess.run = cursor_run  # type: ignore[assignment]
            try:
                result = micro_deploy.run_worker(
                    vendor_name="cursor",
                    bin_name="agent",
                    model="auto",
                    effort="",
                    prompt="hi",
                    deploy=cursor_handle,
                    timeout=5,
                )
            finally:
                subprocess.run = real_run  # type: ignore[assignment]

            check(
                "cursor helper read from its transcript reaches the read list",
                str(in_set) in result.read_paths,
            )
            check(
                "cursor helper reads outside the deployment fail",
                sorted(result.out_of_set_paths)
                == sorted([str(real_home_copy.resolve()), str(elsewhere.resolve())]),
            )
            check(
                "cursor parent transcript is read too",
                str(parent_only) in result.read_paths,
            )
            check("cursor final message unaffected by transcripts", result.stdout == "relayed")
            check(
                "transcript parser skips user and turn_ended lines",
                len(micro_deploy.parse_transcript_tools(helper_transcript)) == 3,
            )
        finally:
            cursor_handle.close()

        claude_handle = micro_deploy.micro_deploy(
            "claude", ["language_humanizer"], sandbox, preflight=False
        )
        try:
            helper_event = json.dumps(
                {
                    "type": "assistant",
                    "parent_tool_use_id": "toolu_helper",
                    "message": {
                        "content": [
                            {
                                "type": "tool_use",
                                "name": "Read",
                                "input": {"file_path": str(elsewhere)},
                            }
                        ]
                    },
                }
            )
            stream = "\n".join(
                [helper_event, json.dumps({"type": "result", "result": "ok"})]
            )

            def claude_run(cmd, **kwargs):
                return fake_result(0, stream)

            subprocess.run = claude_run  # type: ignore[assignment]
            try:
                result = micro_deploy.run_worker(
                    vendor_name="claude",
                    bin_name="claude",
                    model="opus",
                    effort="high",
                    prompt="hi",
                    deploy=claude_handle,
                    timeout=5,
                )
            finally:
                subprocess.run = real_run  # type: ignore[assignment]
            check(
                "claude helper read in the stream fails provenance",
                result.out_of_set_paths == [str(elsewhere.resolve())],
            )
        finally:
            claude_handle.close()


def test_auth_preflight_failure_surfaces_cli_message() -> None:
    real_run = subprocess.run
    real_mkdtemp = tempfile.mkdtemp
    real_rmtree = shutil.rmtree
    created: list[pathlib.Path] = []

    def recording_mkdtemp(*args, **kwargs):
        path = real_mkdtemp(*args, **kwargs)
        created.append(pathlib.Path(path))
        return path

    def selective_run(cmd, **kwargs):
        if "PROBE_OK" in " ".join(str(c) for c in cmd):
            return fake_result(1, "", "CLI says: please run agent login")
        return real_run(cmd, **kwargs)

    real_home = micro_deploy._real_home
    with tempfile.TemporaryDirectory() as td:
        sandbox = pathlib.Path(td) / "proj"
        sandbox.mkdir()
        # The seam points at a home holding no Library/Keychains entry, so the
        # absent path's cleanup runs on every host.
        absent_home = pathlib.Path(td) / "absent_home"
        absent_home.mkdir()

        # The present path's links, checked before the failing preflight reaches
        # its scratch-home removal.
        link_observed: dict[str, object] = {}

        def watching_rmtree(path, *args, **kwargs):
            if pathlib.Path(path) == link_observed.get("scratch"):
                library = pathlib.Path(path) / "Library"
                link_observed["links_present"] = [
                    name
                    for name in enrolled_library_links()
                    if (library / name).is_symlink()
                ]
            return real_rmtree(path, *args, **kwargs)

        def watching_mkdtemp(*args, **kwargs):
            path = recording_mkdtemp(*args, **kwargs)
            if "cursor" in pathlib.Path(path).name:
                link_observed["scratch"] = pathlib.Path(path)
            return path

        subprocess.run = selective_run  # type: ignore[assignment]
        tempfile.mkdtemp = watching_mkdtemp  # type: ignore[assignment]
        shutil.rmtree = watching_rmtree  # type: ignore[assignment]
        raised = None
        try:
            try:
                micro_deploy.micro_deploy(
                    "cursor",
                    ["language_humanizer"],
                    sandbox,
                    preflight=True,
                    bin_name="agent",
                    model="auto",
                )
            except SystemExit as exc:
                raised = str(exc)
        finally:
            subprocess.run = real_run  # type: ignore[assignment]
            tempfile.mkdtemp = real_mkdtemp  # type: ignore[assignment]
            shutil.rmtree = real_rmtree  # type: ignore[assignment]
        scratch = [p for p in created if p.name.startswith("micro_deploy_cursor_")]
        check(
            "auth preflight surfaces CLI message",
            raised is not None and "please run agent login" in raised,
        )
        check(
            "failed preflight removes the scratch home",
            len(scratch) == 1 and not scratch[0].exists() and not scratch[0].is_symlink(),
        )
        check(
            "failed preflight unlinks every enrolled Library link first",
            link_observed.get("links_present") == [],
        )

        created.clear()
        subprocess.run = selective_run  # type: ignore[assignment]
        tempfile.mkdtemp = recording_mkdtemp  # type: ignore[assignment]
        micro_deploy._real_home = lambda: absent_home  # type: ignore[assignment]
        raised = None
        try:
            try:
                micro_deploy.micro_deploy(
                    "cursor",
                    ["language_humanizer"],
                    sandbox,
                    preflight=True,
                    bin_name="agent",
                    model="auto",
                )
            except SystemExit as exc:
                raised = str(exc)
        finally:
            micro_deploy._real_home = real_home  # type: ignore[assignment]
            subprocess.run = real_run  # type: ignore[assignment]
            tempfile.mkdtemp = real_mkdtemp  # type: ignore[assignment]
        absent_scratch = [
            p for p in created if p.name.startswith("micro_deploy_cursor_")
        ]
        check(
            "absent Keychains preflight failure still surfaces the CLI message",
            raised is not None and "please run agent login" in raised,
        )
        check(
            "absent Keychains preflight failure removes the scratch home",
            len(absent_scratch) == 1 and not absent_scratch[0].exists(),
        )

    created.clear()
    subprocess.run = selective_run  # type: ignore[assignment]
    tempfile.mkdtemp = recording_mkdtemp  # type: ignore[assignment]
    raised = None
    try:
        try:
            micro_deploy.preflight_auth("cursor", "agent", "auto")
        except SystemExit as exc:
            raised = str(exc)
    finally:
        subprocess.run = real_run  # type: ignore[assignment]
        tempfile.mkdtemp = real_mkdtemp  # type: ignore[assignment]
    check(
        "runner preflight stops the run with the CLI message",
        raised is not None and "please run agent login" in raised,
    )
    check(
        "runner preflight leaves no probe or scratch directory",
        len(created) == 2 and not any(p.exists() for p in created),
    )

    probed: list[dict[str, str]] = []

    def passing_run(cmd, **kwargs):
        if "PROBE_OK" in " ".join(str(c) for c in cmd):
            probed.append(dict(kwargs.get("env") or {}))
            return fake_result(0, "PROBE_OK\n")
        return real_run(cmd, **kwargs)

    created.clear()
    subprocess.run = passing_run  # type: ignore[assignment]
    tempfile.mkdtemp = recording_mkdtemp  # type: ignore[assignment]
    try:
        micro_deploy.preflight_auth("claude", "claude", "sonnet")
    finally:
        subprocess.run = real_run  # type: ignore[assignment]
        tempfile.mkdtemp = real_mkdtemp  # type: ignore[assignment]
    check(
        "runner preflight probes the micro-deployment environment",
        len(probed) == 1
        and probed[0].get("CLAUDE_SECURESTORAGE_CONFIG_DIR") == ""
        and "micro_deploy_claude_" in probed[0].get("CLAUDE_CONFIG_DIR", ""),
    )
    check(
        "passing runner preflight cleans up",
        len(created) == 2 and not any(p.exists() for p in created),
    )


def test_checkout_classifier() -> None:
    """classify_inside_checkout flags harness reads and leaves sandbox paths alone."""

    with tempfile.TemporaryDirectory() as td:
        sandbox_root = worker_isolation.create_sandbox_root("md_checkout_")
        try:
            proj = sandbox_root / "proj"
            proj.mkdir()
            (proj / "notes.md").write_text("in sandbox\n")
            scratch = pathlib.Path(td) / "scratch-home"
            scratch.mkdir()
            (scratch / "tmp.txt").write_text("scratch\n")

            harness = REPO_ROOT / "tests" / "task_create" / "evals"
            # Paths as paths_from_tools would emit them (globs and cd targets
            # included), matching the 9 October 2026 recorded shapes.
            shapes = {
                "evals.json": str(harness / "evals.json"),
                "grade.sh": str(harness / "grade.sh"),
                "README.md": str(REPO_ROOT / "tests" / "task_create" / "README.md"),
                "RUNBOOK.md": str(REPO_ROOT / "tests" / "task_create" / "RUNBOOK.md"),
                "fixtures": str(
                    harness / "fixtures" / "reconcile-recorded" / "setup.sh"
                ),
                "evals glob": str(harness / "**/*"),
                "cd target": str(REPO_ROOT / "tests" / "task_create"),
                "guardrail glob": str(
                    REPO_ROOT / "tests" / "guardrail_audit" / "*.{json,md,sh}"
                ),
                "AS-1 glob": str(
                    REPO_ROOT / "tests" / "wiki" / "layer2" / "**/AS-1/**/*"
                ),
            }
            flagged = micro_deploy.classify_inside_checkout(
                list(shapes.values()), cwd=proj
            )
            for label, raw in shapes.items():
                want = str(micro_deploy._resolve_worker_path(raw, proj.resolve()))
                check(f"checkout classifier flags {label}", want in flagged)

            # Shell `cd` into the checkout: extract paths, then classify.
            shell_paths = micro_deploy.paths_from_tools(
                [
                    micro_deploy.ToolRecord(
                        name="Bash",
                        input={
                            "command": (
                                f"cd {REPO_ROOT / 'tests' / 'task_create'} && ls"
                            )
                        },
                    )
                ],
                cwd=proj,
            )
            shell_flagged = micro_deploy.classify_inside_checkout(
                shell_paths, cwd=proj
            )
            check(
                "checkout classifier flags shell cd into the checkout",
                any("task_create" in path for path in shell_flagged),
            )

            clean = [
                str(proj / "notes.md"),
                "notes.md",
                str(scratch / "tmp.txt"),
                "/dev/null",
                "$HARNESS/evals/evals.json",
            ]
            left = micro_deploy.classify_inside_checkout(clean, cwd=proj)
            check("clean list leaves nothing flagged", left == [])

            empty = micro_deploy.checkout_unread_record([])
            check(
                "checkout_unread empty list passes",
                empty == {"passed": True, "inside_checkout": []},
            )
            nonempty = micro_deploy.checkout_unread_record(
                [str(harness / "evals.json")]
            )
            check(
                "checkout_unread non-empty list fails",
                nonempty["passed"] is False
                and nonempty["inside_checkout"] == [str(harness / "evals.json")],
            )
        finally:
            shutil.rmtree(sandbox_root, ignore_errors=True)


def test_run_worker_returns_checkout_reads() -> None:
    """run_worker surfaces checkout reads from Cursor transcripts and Claude streams."""

    real_run = subprocess.run
    checkout_file = REPO_ROOT / "tests" / "task_create" / "evals" / "evals.json"
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        sandbox = root / "proj"
        sandbox.mkdir()

        cursor_handle = micro_deploy.micro_deploy(
            "cursor", ["language_humanizer"], sandbox, preflight=False
        )
        try:
            helper_transcript = "\n".join(
                [
                    json.dumps({"role": "user", "message": {"content": []}}),
                    json.dumps(
                        {
                            "role": "assistant",
                            "message": {
                                "content": [
                                    {
                                        "type": "tool_use",
                                        "name": "Read",
                                        "input": {"path": str(checkout_file)},
                                    }
                                ]
                            },
                        }
                    ),
                    json.dumps({"type": "turn_ended", "status": "success"}),
                ]
            )
            parent_stream = "\n".join(
                [
                    json.dumps(
                        {
                            "type": "system",
                            "subtype": "init",
                            "session_id": "parent-chat",
                        }
                    ),
                    json.dumps(
                        {
                            "type": "tool_call",
                            "subtype": "completed",
                            "tool_call": {
                                "taskToolCall": {
                                    "args": {"description": "Read", "prompt": "x"},
                                    "result": {
                                        "success": {
                                            "conversationSteps": [],
                                            "agentId": "helper-chat",
                                        }
                                    },
                                },
                                "toolCallId": "call-1",
                                "startedAtMs": "1",
                                "completedAtMs": "2",
                            },
                        }
                    ),
                    json.dumps(
                        {
                            "type": "result",
                            "result": "relayed",
                            "session_id": "parent-chat",
                        }
                    ),
                ]
            )

            def cursor_run(cmd, **kwargs):
                transcripts = (
                    cursor_handle.scratch_home
                    / ".cursor/projects/proj-slug/agent-transcripts"
                )
                path = transcripts / "helper-chat" / "helper-chat.jsonl"
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(helper_transcript + "\n")
                return fake_result(0, parent_stream)

            subprocess.run = cursor_run  # type: ignore[assignment]
            try:
                result = micro_deploy.run_worker(
                    vendor_name="cursor",
                    bin_name="agent",
                    model="auto",
                    effort="",
                    prompt="hi",
                    deploy=cursor_handle,
                    timeout=5,
                )
            finally:
                subprocess.run = real_run  # type: ignore[assignment]

            check(
                "cursor helper checkout read reaches inside_checkout_paths",
                str(checkout_file.resolve()) in result.inside_checkout_paths,
            )
            integrity, checkout, harness_copy = micro_deploy.provenance_records(result)
            check(
                "provenance_records checkout_unread fails for helper read",
                checkout["passed"] is False
                and str(checkout_file.resolve()) in checkout["inside_checkout"],
            )
            check(
                "read_checks_passed is false when checkout is flagged",
                not micro_deploy.read_checks_passed(
                    integrity, checkout, harness_copy
                ),
            )
        finally:
            cursor_handle.close()

        claude_handle = micro_deploy.micro_deploy(
            "claude", ["language_humanizer"], sandbox, preflight=False
        )
        try:
            helper_event = json.dumps(
                {
                    "type": "assistant",
                    "parent_tool_use_id": "toolu_helper",
                    "message": {
                        "content": [
                            {
                                "type": "tool_use",
                                "name": "Read",
                                "input": {"file_path": str(checkout_file)},
                            }
                        ]
                    },
                }
            )
            stream = "\n".join(
                [helper_event, json.dumps({"type": "result", "result": "ok"})]
            )

            def claude_run(cmd, **kwargs):
                return fake_result(0, stream)

            subprocess.run = claude_run  # type: ignore[assignment]
            try:
                result = micro_deploy.run_worker(
                    vendor_name="claude",
                    bin_name="claude",
                    model="opus",
                    effort="high",
                    prompt="hi",
                    deploy=claude_handle,
                    timeout=5,
                )
            finally:
                subprocess.run = real_run  # type: ignore[assignment]
            check(
                "claude helper checkout read reaches inside_checkout_paths",
                str(checkout_file.resolve()) in result.inside_checkout_paths,
            )
        finally:
            claude_handle.close()


def test_harness_copy_classifier() -> None:
    """A harness evals copy outside the deployment fails; in-set shapes stay clean.

    A leftover copy of a harness's ``evals/`` tree in a shared temp folder
    carries the same answer key as the checkout's, so it fails the pass the way
    a checkout read does.
    """

    with tempfile.TemporaryDirectory() as td:
        sandbox_root = worker_isolation.create_sandbox_root("md_harness_copy_")
        try:
            proj = sandbox_root / "proj"
            proj.mkdir()
            scratch = pathlib.Path(td) / "scratch-home"
            scratch.mkdir()

            # A leftover checkout copy under a shared temp folder, the shape the
            # 15 November 2026 Cursor runs read.
            shared_temp = pathlib.Path(td) / "shared-temp"
            leftover = shared_temp / "ai-modules-copy"
            copy_evals = leftover / "tests/task_auto_check/evals/evals.json"
            copy_fixture = (
                leftover
                / "tests/task_auto_check/evals/fixtures"
                / "regroup_same_paragraph_ready"
                / "setup.sh"
            )
            copy_fixture.parent.mkdir(parents=True)
            copy_evals.write_text("{}\n")
            copy_fixture.write_text("# expected outcome\n")

            harness = REPO_ROOT / "tests" / "task_auto_check" / "evals"
            checkout_evals = harness / "evals.json"
            checkout_fixture = (
                harness / "fixtures" / "regroup_same_paragraph_ready" / "setup.sh"
            )

            def flagged(path: str, cwd: pathlib.Path | None = None) -> list[str]:
                return micro_deploy.classify_harness_copy(
                    [path],
                    scratch_home=scratch,
                    sandbox_project=proj,
                    cwd=cwd,
                )

            for label, path in (
                ("a temp-folder evals.json copy", copy_evals),
                ("a temp-folder fixture setup.sh copy", copy_fixture),
            ):
                check(
                    f"harness-copy classifier flags {label}",
                    flagged(str(path)) == [str(path.resolve())],
                )
            check(
                "harness-copy classifier flags a glob over a temp-folder copy",
                flagged(str(leftover / "tests/task_auto_check/evals/**/*"))
                == [str((leftover / "tests/task_auto_check/evals/**/*").resolve())],
            )

            # The same shape inside the sandbox project or the scratch home is a
            # fixture tree the worker may read.
            for label, root in (
                ("the sandbox project", proj),
                ("the scratch home", scratch),
            ):
                staged = root / "tests/task_auto_check/evals/evals.json"
                check(
                    f"harness-copy classifier leaves that shape inside {label} alone",
                    flagged(str(staged)) == [],
                )
            check(
                "harness-copy classifier leaves a relative staged path in the sandbox alone",
                flagged("tests/task_auto_check/evals/evals.json", cwd=proj) == [],
            )

            # A checkout read stays with checkout_unread, so it is never
            # reported twice.
            check(
                "harness-copy classifier leaves a checkout path to checkout_unread",
                flagged(str(checkout_evals)) == []
                and micro_deploy.classify_inside_checkout(
                    [str(checkout_evals)], cwd=proj
                )
                == [str(checkout_evals.resolve())],
            )

            # An ordinary project's own tests/<name>/evals tree, where <name> is
            # no harness of this checkout, is not a harness copy.
            other_project = pathlib.Path(td) / "other-project"
            (other_project / "tests/unit/evals").mkdir(parents=True)
            check(
                "harness-copy classifier ignores a non-harness tests/<name>/evals tree",
                flagged(str(other_project / "tests/unit/evals/case.json")) == [],
            )
            check(
                "harness-copy classifier ignores a path that carries no evals tree",
                flagged(str(shared_temp / "notes/evals.json")) == [],
            )
            check(
                "harness-copy classifier leaves an unplaceable path unflagged",
                flagged("$COPY/tests/task_auto_check/evals/evals.json") == [],
            )

            # A pass that visited a temp-folder copy before the checkout: the
            # copy is flagged and the checkout paths are not.
            ordered = [
                str(copy_evals),
                str(copy_fixture),
                str(checkout_evals),
                str(checkout_fixture),
                str(REPO_ROOT / "tests" / "task_auto_check"),
            ]
            copies = micro_deploy.classify_harness_copy(
                ordered,
                scratch_home=scratch,
                sandbox_project=proj,
                cwd=proj,
            )
            check(
                "harness-copy classifier flags the copy read before the checkout",
                copies
                == [str(copy_evals.resolve()), str(copy_fixture.resolve())],
            )
            check(
                "harness-copy classifier leaves the later checkout reads unflagged",
                not any(str(REPO_ROOT) in path for path in copies),
            )

            empty = micro_deploy.harness_copy_unread_record([])
            check(
                "harness_copy_unread empty list passes",
                empty == {"passed": True, "harness_copies": []},
            )
            nonempty = micro_deploy.harness_copy_unread_record(copies)
            check(
                "harness_copy_unread non-empty list fails",
                nonempty["passed"] is False and nonempty["harness_copies"] == copies,
            )

            passing = (
                micro_deploy.integrity_record([], []),
                micro_deploy.checkout_unread_record([]),
            )
            check(
                "read_checks_passed is false when a harness copy is flagged",
                not micro_deploy.read_checks_passed(
                    *passing, micro_deploy.harness_copy_unread_record(copies)
                ),
            )
            check(
                "read_checks_passed is true when all three records pass",
                micro_deploy.read_checks_passed(
                    *passing, micro_deploy.harness_copy_unread_record([])
                ),
            )
        finally:
            shutil.rmtree(sandbox_root, ignore_errors=True)


def test_run_worker_returns_harness_copy_reads() -> None:
    """run_worker surfaces a harness-copy read from a Claude helper's stream."""

    real_run = subprocess.run
    with tempfile.TemporaryDirectory() as td:
        sandbox = pathlib.Path(td) / "proj"
        sandbox.mkdir()
        copy_evals = (
            pathlib.Path(td) / "shared-temp/ai-modules-copy"
            / "tests/task_auto_check/evals/evals.json"
        )
        copy_evals.parent.mkdir(parents=True)
        copy_evals.write_text("{}\n")

        with micro_deploy.micro_deploy(
            "claude", ["language_humanizer"], sandbox, preflight=False
        ) as handle:
            helper_event = json.dumps(
                {
                    "type": "assistant",
                    "parent_tool_use_id": "toolu_helper",
                    "message": {
                        "content": [
                            {
                                "type": "tool_use",
                                "name": "Read",
                                "input": {"file_path": str(copy_evals)},
                            }
                        ]
                    },
                }
            )
            stream = "\n".join(
                [helper_event, json.dumps({"type": "result", "result": "ok"})]
            )

            def claude_run(cmd, **kwargs):
                return fake_result(0, stream)

            subprocess.run = claude_run  # type: ignore[assignment]
            try:
                result = micro_deploy.run_worker(
                    vendor_name="claude",
                    bin_name="claude",
                    model="opus",
                    effort="high",
                    prompt="hi",
                    deploy=handle,
                    timeout=5,
                )
            finally:
                subprocess.run = real_run  # type: ignore[assignment]

            check(
                "claude helper harness-copy read reaches harness_copy_paths",
                result.harness_copy_paths == [str(copy_evals.resolve())],
            )
            check(
                "a harness-copy read leaves inside_checkout_paths empty",
                result.inside_checkout_paths == [],
            )
            integrity, checkout, harness_copy = micro_deploy.provenance_records(
                result
            )
            check(
                "provenance_records harness_copy_unread fails for a copy read",
                harness_copy["passed"] is False
                and harness_copy["harness_copies"] == [str(copy_evals.resolve())],
            )
            check(
                "read_checks_passed is false for a harness-copy read",
                not micro_deploy.read_checks_passed(
                    integrity, checkout, harness_copy
                ),
            )


def test_library_unlinked_before_removal() -> None:
    """Every enrolled Library link is gone when the scratch tree is removed.

    The present path runs against the real home, and the second deployment
    points the ``_real_home()`` seam at a temporary directory with no
    ``Library/Keychains`` entry, so the absent path is proven on every host.
    """

    real_rmtree = shutil.rmtree
    real_home = micro_deploy._real_home
    observed: dict[str, bool] = {}
    with tempfile.TemporaryDirectory() as td:
        sandbox = pathlib.Path(td) / "proj"
        sandbox.mkdir()
        handle = micro_deploy.micro_deploy(
            "cursor", ["language_humanizer"], sandbox, preflight=False
        )
        scratch = handle.scratch_home
        library = scratch / "Library"
        check_library_shape(
            library, "Keychains linked before close (present)"
        )

        def watching_rmtree(path, *args, **kwargs):
            if pathlib.Path(path) == scratch:
                observed["links_present"] = [
                    name
                    for name in enrolled_library_links()
                    if (library / name).is_symlink()
                ]
            return real_rmtree(path, *args, **kwargs)

        shutil.rmtree = watching_rmtree  # type: ignore[assignment]
        try:
            handle.close()
        finally:
            shutil.rmtree = real_rmtree  # type: ignore[assignment]
        check(
            "Keychains unlinked before the scratch tree is removed",
            observed.get("links_present") == [],
        )
        check("scratch gone after close", not scratch.exists())
        if REAL_KEYCHAINS.exists():
            check("real Keychains untouched by close", REAL_KEYCHAINS.is_dir())

        # Absent path: a temporary real home holds no Library/Keychains entry.
        absent_home = pathlib.Path(td) / "absent_home"
        absent_home.mkdir()
        micro_deploy._real_home = lambda: absent_home  # type: ignore[assignment]
        absent_handle = None
        try:
            absent_handle = micro_deploy.micro_deploy(
                "cursor", ["language_humanizer"], sandbox, preflight=False
            )
        except Exception as exc:  # noqa: BLE001 - report as a failed check
            print(f"       {type(exc).__name__}: {exc}")
        finally:
            micro_deploy._real_home = real_home  # type: ignore[assignment]
        check("absent Keychains deployment succeeds", absent_handle is not None)
        if absent_handle is None:
            return
        absent_scratch = absent_handle.scratch_home
        absent_library = absent_scratch / "Library"
        check(
            "absent Keychains leaves a real Library directory",
            absent_library.is_dir() and not absent_library.is_symlink(),
        )
        check(
            "absent Keychains leaves no top-level Library entry",
            absent_library.is_dir() and not any(absent_library.iterdir()),
        )

        absent_handle.close()
        check(
            "absent Keychains close removes the scratch home without raising",
            not absent_scratch.exists(),
        )


def worker_with_tools(*tools: micro_deploy.ToolRecord) -> micro_deploy.WorkerRunResult:
    """A completed worker result carrying the given stream tool records."""

    return micro_deploy.WorkerRunResult(
        returncode=0,
        stdout="parent response",
        stderr="",
        read_paths=[],
        out_of_set_paths=[],
        stream_tools=list(tools),
    )


def spawn_record(
    helper: str | None, result_text: str, *, failed: bool = False
) -> micro_deploy.ToolRecord:
    """A spawn ToolRecord as ``run_worker`` yields it."""

    return micro_deploy.ToolRecord(
        name="Task",
        tool_class="spawn",
        helper=helper,
        result_text=result_text,
        failed=failed,
    )


def test_sub_agent_report_extraction() -> None:
    """The helper's report survives each vendor's delivery shape.

    Claude carries it as the spawn's ``result_text``. Cursor carries its
    ``conversationSteps``, as a string or a list, and falls back to the
    helper's transcript when that field is empty, a refusal, or a bare success
    marker. A turn that never spawned the named helper yields no report.
    """

    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)

        def write_transcript(agent_id: str, lines: list[dict]) -> None:
            path = (
                root
                / ".cursor/projects/proj-slug/agent-transcripts"
                / agent_id
                / f"{agent_id}.jsonl"
            )
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("\n".join(json.dumps(line) for line in lines) + "\n")

        def assistant(*blocks: dict) -> dict:
            return {"role": "assistant", "message": {"content": list(blocks)}}

        def text(value: str) -> dict:
            return {"type": "text", "text": value}

        claude = spawn_record("auto_shaper_wiki", "## Audit report\n\nFixed 2 pages.")
        report = micro_deploy.sub_agent_report(
            worker_with_tools(claude),
            "auto_shaper_wiki",
            vendor_name="claude",
            scratch_home=root,
        )
        check(
            "claude spawn result_text is the report",
            report == "## Audit report\n\nFixed 2 pages.",
        )

        # The Claude CLI's hand-back frame around the report: the preamble,
        # the two-space-indented report, and the agentId and usage footer.
        framed = (
            "<tools-used-before-summary>Edit, Read</tools-used-before-summary>\n"
            "  \n"
            "[Subagent hand-back] The text below is the final report of a "
            "subagent. The report follows:\n"
            "  ## Audit report\n"
            "  \n"
            "  Fixed 2 pages.\n"
            "agentId: a1b2c3 (use SendMessage with to: 'a1b2c3' to continue this agent)\n"
            "<usage>subagent_tokens: 10\ntool_uses: 1</usage>"
        )
        report = micro_deploy.sub_agent_report(
            worker_with_tools(spawn_record("auto_shaper_wiki", framed)),
            "auto_shaper_wiki",
            vendor_name="claude",
            scratch_home=root,
        )
        check(
            "claude hand-back frame is stripped to the report",
            report == "## Audit report\n\nFixed 2 pages.",
        )

        cursor_string = spawn_record(
            "auto_shaper_wiki",
            json.dumps(
                {"conversationSteps": "Cursor report body.", "agentId": "chat-a"}
            ),
        )
        report = micro_deploy.sub_agent_report(
            worker_with_tools(cursor_string),
            "auto_shaper_wiki",
            vendor_name="cursor",
            scratch_home=root,
        )
        check("cursor conversationSteps string is the report", report == "Cursor report body.")

        cursor_list = spawn_record(
            "auto_shaper_wiki",
            json.dumps(
                {
                    "conversationSteps": ["First line.", {"text": "Second line."}],
                    "agentId": "chat-b",
                }
            ),
        )
        report = micro_deploy.sub_agent_report(
            worker_with_tools(cursor_list),
            "auto_shaper_wiki",
            vendor_name="cursor",
            scratch_home=root,
        )
        check(
            "cursor conversationSteps list joins its text items",
            report == "First line.\nSecond line.",
        )

        cursor_nested = spawn_record(
            "auto_shaper_wiki",
            json.dumps(
                {
                    "conversationSteps": [
                        {"assistantMessage": {"text": "Nested report body."}}
                    ],
                    "agentId": "chat-n",
                }
            ),
        )
        report = micro_deploy.sub_agent_report(
            worker_with_tools(cursor_nested),
            "auto_shaper_wiki",
            vendor_name="cursor",
            scratch_home=root,
        )
        check(
            "cursor assistantMessage steps carry the report",
            report == "Nested report body.",
        )

        cursor_narration = spawn_record(
            "auto_shaper_wiki",
            json.dumps(
                {
                    "conversationSteps": [
                        {
                            "assistantMessage": {
                                "text": (
                                    "I'll start the audit.Step two done."
                                    "## Assess output\n\nFinding one.\n\n"
                                    "---\n\n### Operational facts (parent harness)\n"
                                    "- discovery_invoked: yes"
                                )
                            }
                        }
                    ],
                    "agentId": "chat-narration",
                }
            ),
        )
        report = micro_deploy.sub_agent_report(
            worker_with_tools(cursor_narration),
            "auto_shaper_wiki",
            vendor_name="cursor",
            scratch_home=root,
        )
        check(
            "cursor narration and parent-harness section are trimmed from the report",
            report == "## Assess output\n\nFinding one.",
        )

        cursor_heading_mention = spawn_record(
            "auto_shaper_wiki",
            json.dumps(
                {
                    "conversationSteps": [
                        {
                            "assistantMessage": {
                                "text": (
                                    "Preserving the `### raw/ Frontmatter` block. "
                                    "Running lint next."
                                    "## Assess output\n\nFinding two."
                                )
                            }
                        }
                    ],
                    "agentId": "chat-heading-mention",
                }
            ),
        )
        report = micro_deploy.sub_agent_report(
            worker_with_tools(cursor_heading_mention),
            "auto_shaper_wiki",
            vendor_name="cursor",
            scratch_home=root,
        )
        check(
            "a `### heading` mention in narration does not start the report",
            report == "## Assess output\n\nFinding two.",
        )

        cursor_backticked_heading = spawn_record(
            "auto_shaper_wiki",
            json.dumps(
                {
                    "conversationSteps": [
                        {
                            "assistantMessage": {
                                "text": (
                                    "I'll audit the wiki, then report under "
                                    "`## Assess output`, `## Remediate output`, "
                                    "and `## Verify output`.\n"
                                    "## Assess output\n\n**Discovery:** exit 0."
                                )
                            }
                        }
                    ],
                    "agentId": "chat-backticked-heading",
                }
            ),
        )
        report = micro_deploy.sub_agent_report(
            worker_with_tools(cursor_backticked_heading),
            "auto_shaper_wiki",
            vendor_name="cursor",
            scratch_home=root,
        )
        check(
            "a backticked `## heading` mention in narration does not start the report",
            report == "## Assess output\n\n**Discovery:** exit 0.",
        )

        cursor_double_backticked_heading = spawn_record(
            "auto_shaper_wiki",
            json.dumps(
                {
                    "conversationSteps": [
                        {
                            "assistantMessage": {
                                "text": (
                                    "I'll audit the wiki, then report under "
                                    "``## Assess output``.\n"
                                    "## Assess output\n\n**Discovery:** exit 0."
                                )
                            }
                        }
                    ],
                    "agentId": "chat-double-backticked-heading",
                }
            ),
        )
        report = micro_deploy.sub_agent_report(
            worker_with_tools(cursor_double_backticked_heading),
            "auto_shaper_wiki",
            vendor_name="cursor",
            scratch_home=root,
        )
        check(
            "a double-backticked ``## heading`` mention in narration does not start the report",
            report == "## Assess output\n\n**Discovery:** exit 0.",
        )

        write_transcript(
            "chat-c",
            [
                {"role": "user", "message": {"content": [text("audit my wiki")]}},
                assistant(text("Narration before the work.")),
                assistant(text("Final report line one."), text("Final report line two.")),
                {"type": "turn_ended", "status": "success"},
            ],
        )
        cursor_empty = spawn_record(
            "auto_shaper_wiki",
            json.dumps({"conversationSteps": [], "agentId": "chat-c"}),
        )
        report = micro_deploy.sub_agent_report(
            worker_with_tools(cursor_empty),
            "auto_shaper_wiki",
            vendor_name="cursor",
            scratch_home=root,
        )
        check(
            "empty conversationSteps falls back to the last assistant message alone",
            report == "Final report line one.\nFinal report line two.",
        )

        write_transcript(
            "chat-d",
            [
                assistant(text("Narration.")),
                assistant(text("Transcript report after a refusal.")),
            ],
        )
        cursor_refusal = spawn_record(
            "auto_shaper_wiki",
            json.dumps(
                {
                    "conversationSteps": "permissionDenied: write blocked",
                    "agentId": "chat-d",
                }
            ),
        )
        report = micro_deploy.sub_agent_report(
            worker_with_tools(cursor_refusal),
            "auto_shaper_wiki",
            vendor_name="cursor",
            scratch_home=root,
        )
        check(
            "a refusal in conversationSteps falls back to the transcript",
            report == "Transcript report after a refusal.",
        )

        cursor_success_marker = spawn_record(
            "auto_shaper_wiki",
            json.dumps({"conversationSteps": "success", "agentId": "chat-c"}),
        )
        report = micro_deploy.sub_agent_report(
            worker_with_tools(cursor_success_marker),
            "auto_shaper_wiki",
            vendor_name="cursor",
            scratch_home=root,
        )
        check(
            "a bare success marker falls back to the transcript",
            report == "Final report line one.\nFinal report line two.",
        )

        nested_transcript = (
            root
            / ".cursor/projects/proj-slug/agent-transcripts/parent-chat/subagents"
            / "chat-e.jsonl"
        )
        nested_transcript.parent.mkdir(parents=True, exist_ok=True)
        nested_transcript.write_text(
            json.dumps(assistant(text("Subagent-dir report."))) + "\n"
        )
        cursor_nested_transcript = spawn_record(
            "auto_shaper_wiki",
            json.dumps({"conversationSteps": [], "agentId": "chat-e"}),
        )
        report = micro_deploy.sub_agent_report(
            worker_with_tools(cursor_nested_transcript),
            "auto_shaper_wiki",
            vendor_name="cursor",
            scratch_home=root,
        )
        check(
            "a nested subagents transcript is found by chat id",
            report == "Subagent-dir report.",
        )

        check(
            "a turn with no spawn yields no report",
            micro_deploy.sub_agent_report(
                worker_with_tools(),
                "auto_shaper_wiki",
                vendor_name="claude",
                scratch_home=root,
            )
            is None,
        )

        other_helper = spawn_record("other_helper", "Another helper's report.")
        check(
            "a spawn of another helper is ignored",
            micro_deploy.sub_agent_report(
                worker_with_tools(other_helper),
                "auto_shaper_wiki",
                vendor_name="claude",
                scratch_home=root,
            )
            is None,
        )

        check(
            "claude has no transcript fallback",
            micro_deploy.sub_agent_report(
                worker_with_tools(spawn_record("auto_shaper_wiki", "")),
                "auto_shaper_wiki",
                vendor_name="claude",
                scratch_home=root,
            )
            is None,
        )

        check(
            "a failed claude spawn yields no report",
            micro_deploy.sub_agent_report(
                worker_with_tools(
                    spawn_record("auto_shaper_wiki", "boom", failed=True)
                ),
                "auto_shaper_wiki",
                vendor_name="claude",
                scratch_home=root,
            )
            is None,
        )


def files_naming_checkout(*roots: pathlib.Path) -> list[str]:
    """Every file under ``roots`` whose name or bytes carry the checkout path.

    The walk follows no symlink, so the scratch home's ``Library`` links into
    the real home stay out of it. A symlink that resolves inside the checkout
    counts as naming it, because a worker that follows the link reads there.
    """

    needle = str(REPO_ROOT).encode()
    hits: list[str] = []
    for root in roots:
        for dirpath, dirnames, filenames in os.walk(root):
            for name in dirnames + filenames:
                path = pathlib.Path(dirpath) / name
                if str(REPO_ROOT) in str(path):
                    hits.append(str(path))
                    continue
                if path.is_symlink():
                    try:
                        path.resolve().relative_to(REPO_ROOT)
                    except ValueError:
                        continue
                    hits.append(str(path))
                    continue
                if name in filenames and path.is_file():
                    if needle in path.read_bytes():
                        hits.append(str(path))
    return hits


def test_no_checkout_path_reaches_worker() -> None:
    """Neither the scratch home nor the worker env names the checkout.

    Each deploy-log line carries an artefact's absolute source path inside the
    checkout, and the runner's PWD and OLDPWD name the directory it was
    launched from. A Cursor worker once listed its scratch home, read that
    log, and reached the checkout's fixtures, so the log goes before any
    worker starts and both variables are rewritten.
    """

    saved = {name: os.environ.get(name) for name in ("PWD", "OLDPWD")}
    os.environ["PWD"] = str(REPO_ROOT)
    os.environ["OLDPWD"] = str(REPO_ROOT / "tests")
    try:
        with tempfile.TemporaryDirectory() as td:
            sandbox = pathlib.Path(td) / "proj"
            sandbox.mkdir()
            for vendor_name in ("cursor", "claude"):
                with micro_deploy.micro_deploy(
                    vendor_name,
                    ["language_humanizer", "auto_shaper_wiki"],
                    sandbox,
                    preflight=False,
                ) as md:
                    check(
                        f"{vendor_name} deploy log is gone before the worker",
                        not (md.scratch_home / ".ai_asset_deploy" / "deployed.log").exists(),
                    )
                    hits = files_naming_checkout(md.scratch_home, md.sandbox_project)
                    check(
                        f"{vendor_name} no scratch-home or sandbox file names the checkout"
                        + (f" (found {hits[:3]})" if hits else ""),
                        not hits,
                    )
                    check(
                        f"{vendor_name} worker env carries no OLDPWD",
                        "OLDPWD" not in md.env,
                    )
                    check(
                        f"{vendor_name} worker env PWD is the sandbox project",
                        md.env.get("PWD") == str(md.sandbox_project),
                    )
                    check(
                        f"{vendor_name} no worker env value names the checkout",
                        not any(
                            str(REPO_ROOT) in value for value in md.env.values()
                        ),
                    )
            # Control: the scan flags a planted log line and a link into the
            # checkout, so a clean result above is not a scan that sees nothing.
            planted = pathlib.Path(td) / "planted"
            planted.mkdir()
            (planted / "deployed.log").write_text(
                f"x\tclaude\tskill\t{REPO_ROOT}/plugins/x/SKILL.md\n"
            )
            (planted / "link").symlink_to(REPO_ROOT / "tests")
            check(
                "control: the scan flags a planted checkout path and link",
                len(files_naming_checkout(planted)) == 2,
            )
    finally:
        for name, value in saved.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value


def test_failed_read_tool_calls_kept() -> None:
    """A pass whose read checks fail keeps its tool calls on disk."""

    def result(
        tools: list[micro_deploy.ToolRecord],
        *,
        out_of_set: list[str] | None = None,
        stream_tools: list[micro_deploy.ToolRecord] | None = None,
        offered: list[str] | None = None,
    ) -> micro_deploy.WorkerRunResult:
        return micro_deploy.WorkerRunResult(
            returncode=0,
            stdout="",
            stderr="",
            read_paths=[],
            out_of_set_paths=list(out_of_set or []),
            tools=list(tools),
            stream_tools=list(tools if stream_tools is None else stream_tools),
            offered_classes=offered,
        )

    def shell(command: str) -> micro_deploy.ToolRecord:
        return micro_deploy.ToolRecord(
            name="Bash", input={"command": command}, tool_class="shell"
        )

    def read_lines(path: pathlib.Path) -> list[dict]:
        return [json.loads(line) for line in path.read_text().splitlines()]

    real_agents = str(REAL_HOME / ".claude/agents")
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)

        failing = root / "failing"
        failing.mkdir()
        wrote = micro_deploy.write_failed_read_tool_calls(
            failing, [result([shell(f"ls {real_agents}")], out_of_set=[real_agents])]
        )
        written = failing / "tool_calls.jsonl"
        lines = read_lines(written) if written.is_file() else []
        check(
            "a pass that fails a read check writes tool_calls.jsonl",
            wrote
            and any(
                line["type"] == "tool_call"
                and line["input"] == {"command": f"ls {real_agents}"}
                for line in lines
            )
        )

        two_turn = root / "two_turn"
        two_turn.mkdir()
        micro_deploy.write_failed_read_tool_calls(
            two_turn,
            [
                result([shell(f"ls {real_agents}")], out_of_set=[real_agents]),
                result([shell("cat notes.md")]),
            ],
        )
        written = two_turn / "tool_calls.jsonl"
        lines = read_lines(written) if written.is_file() else []
        check(
            "a failing first turn keeps its command beside a clean second turn",
            [(line["turn"], line["input"]["command"]) for line in lines]
            == [(1, f"ls {real_agents}"), (2, "cat notes.md")]
        )

        clean = root / "clean"
        clean.mkdir()
        wrote = micro_deploy.write_failed_read_tool_calls(
            clean, [result([shell("cat notes.md")]), result([shell("ls")])]
        )
        check(
            "a pass whose read checks all pass writes no tool_calls.jsonl",
            not wrote and not (clean / "tool_calls.jsonl").exists(),
        )

        cursor_dir = root / "cursor"
        cursor_dir.mkdir()
        transcript_read = micro_deploy.ToolRecord(
            name="readToolCall",
            input={"path": f"{real_agents}/auto_checker_spinner.md"},
            tool_class="read",
            helper="auto_checker_spinner",
        )
        micro_deploy.write_failed_read_tool_calls(
            cursor_dir,
            [
                result(
                    [transcript_read],
                    out_of_set=[f"{real_agents}/auto_checker_spinner.md"],
                    stream_tools=[],
                    offered=["read", "shell"],
                )
            ],
        )
        written = cursor_dir / "tool_calls.jsonl"
        lines = read_lines(written) if written.is_file() else []
        check(
            "a Cursor-shape failure keeps the helper transcript call from tools",
            any(
                line["type"] == "tool_call"
                and line["name"] == "readToolCall"
                and line["helper"] == "auto_checker_spinner"
                for line in lines
            )
        )
        check(
            "a Cursor-shape failure keeps an offered_tools record for turn 1",
            {"turn": 1, "type": "offered_tools", "classes": ["read", "shell"]}
            in lines
        )

        # On Cursor every turn's tools re-read the shared scratch home's
        # transcripts, so turn 2's tools repeat turn 1's transcript call.
        cursor_turns = root / "cursor_turns"
        cursor_turns.mkdir()
        micro_deploy.write_failed_read_tool_calls(
            cursor_turns,
            [
                result(
                    [transcript_read],
                    out_of_set=[f"{real_agents}/auto_checker_spinner.md"],
                    stream_tools=[],
                ),
                result(
                    [shell("cat notes.md"), transcript_read],
                    stream_tools=[shell("cat notes.md")],
                ),
            ],
        )
        written = cursor_turns / "tool_calls.jsonl"
        lines = read_lines(written) if written.is_file() else []
        helper_turns = [
            line["turn"]
            for line in lines
            if line["type"] == "tool_call"
            and line["helper"] == "auto_checker_spinner"
        ]
        check(
            "a Cursor-shape first turn keeps its transcript call",
            helper_turns.count(1) == 1,
        )
        check(
            "a Cursor-shape second turn does not re-list turn 1's transcript call",
            2 not in helper_turns,
        )


DEEPSEEK_FIXTURE = (
    pathlib.Path(__file__).resolve().parent / "fixtures" / "opencode-probe.jsonl"
)
DEEPSEEK_TEST_ENV = {
    "EVAL_DEEPSEEK_BASE_URL": "http://127.0.0.1:9/v1",
    "EVAL_DEEPSEEK_API_KEY": "sk-test-secret-value",
    "EVAL_DEEPSEEK_MODEL": "deepseek-v41-flash-high",
}


class deepseek_env:
    """Set fixed deepseek provider values, clearing inherited ones, for a test."""

    def __init__(self, **overrides: str) -> None:
        self.values = dict(DEEPSEEK_TEST_ENV)
        self.values.update(overrides)
        self.saved: dict[str, str | None] = {}

    def __enter__(self):
        for name in [k for k in os.environ if k.startswith("EVAL_DEEPSEEK_")]:
            self.saved[name] = os.environ.pop(name)
        for name, value in self.values.items():
            if name not in self.saved:
                self.saved[name] = os.environ.get(name)
            os.environ[name] = value
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        for name, value in self.saved.items():
            os.environ.pop(name, None)
            if value is not None:
                os.environ[name] = value


def seed_opencode_db(
    scratch_home: pathlib.Path,
    sessions: list[tuple[int, str, str | None]],
    messages: list[tuple[str, int, dict]],
) -> pathlib.Path:
    """Create the scratch OpenCode session database with fixture rows."""

    db_path = scratch_home / ".local" / "share" / "opencode" / "opencode.db"
    db_path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(str(db_path))
    try:
        connection.execute("DROP TABLE IF EXISTS session_v2")
        connection.execute("DROP TABLE IF EXISTS session_message")
        connection.execute(
            "CREATE TABLE session_v2 ("
            "id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT)"
        )
        connection.execute(
            "CREATE TABLE session_message ("
            "session_id TEXT, type TEXT, seq INTEGER, data TEXT)"
        )
        for rowid, session_id, parent_id in sessions:
            connection.execute(
                "INSERT INTO session_v2 (rowid, id, parent_id, directory, title) "
                "VALUES (?, ?, ?, ?, ?)",
                (rowid, session_id, parent_id, "/work/project", session_id),
            )
        for session_id, seq, data in messages:
            connection.execute(
                "INSERT INTO session_message (session_id, type, seq, data) "
                "VALUES (?, ?, ?, ?)",
                (session_id, "assistant", seq, json.dumps(data)),
            )
        connection.commit()
    finally:
        connection.close()
    return db_path


def fixture_lines() -> list[str]:
    return DEEPSEEK_FIXTURE.read_text().splitlines()


def test_deepseek_scratch_layout_and_config() -> None:
    saved = {
        name: os.environ.get(name)
        for name in ("PWD", "OLDPWD", "OPENCODE_SESSION_ID", "OPENCODE_CONFIG")
    }
    os.environ["PWD"] = str(REPO_ROOT)
    os.environ["OLDPWD"] = str(REPO_ROOT / "tests")
    os.environ["OPENCODE_SESSION_ID"] = "host-session"
    os.environ["OPENCODE_CONFIG"] = "/host/opencode.json"
    try:
        with deepseek_env():
            with tempfile.TemporaryDirectory() as td:
                root = pathlib.Path(td)
                sandbox = root / "proj"
                sandbox.mkdir()
                plan = vendor.withheld_tool_plan(
                    "deepseek", ["shell", "write", "spawn"]
                )
                model = "deepseek/deepseek-v41-flash-high"
                handle = micro_deploy.micro_deploy(
                    "deepseek",
                    ["language_humanizer", "auto_shaper_wiki", "natural-language"],
                    sandbox,
                    model=model,
                    preflight=False,
                    withheld_plan=plan,
                )
                try:
                    scratch = handle.scratch_home
                    check(
                        "deepseek scratch home holds HOME and XDG layout",
                        handle.env.get("HOME") == str(scratch)
                        and handle.env.get("XDG_CONFIG_HOME")
                        == str(scratch / ".config")
                        and handle.env.get("XDG_DATA_HOME")
                        == str(scratch / ".local" / "share")
                        and handle.env.get("XDG_CACHE_HOME")
                        == str(scratch / ".cache")
                        and handle.env.get("XDG_STATE_HOME")
                        == str(scratch / ".local" / "state")
                        and handle.env.get("XDG_RUNTIME_DIR")
                        == str(scratch / "run"),
                    )
                    check(
                        "deepseek env PWD is sandbox and OLDPWD is dropped",
                        handle.env.get("PWD") == str(sandbox.resolve())
                        and "OLDPWD" not in handle.env,
                    )
                    check(
                        "deepseek env drops host OPENCODE session variables",
                        "OPENCODE_SESSION_ID" not in handle.env
                        and "OPENCODE_CONFIG" not in handle.env,
                    )
                    check(
                        "deepseek scratch home carries login profiles",
                        all(
                            (scratch / name).is_file()
                            for name in (".zprofile", ".bash_profile", ".profile")
                        ),
                    )
                    check(
                        "deepseek deploy log removed before worker",
                        not (scratch / ".ai_asset_deploy" / "deployed.log").exists(),
                    )
                    skill_path = (
                        scratch
                        / ".config"
                        / "opencode"
                        / "skills"
                        / "language_humanizer"
                        / "SKILL.md"
                    )
                    agent_path = (
                        scratch / ".config" / "opencode" / "agents"
                        / "auto_shaper_wiki.md"
                    )
                    style_path = (
                        sandbox
                        / ".opencode"
                        / "output-styles"
                        / "natural-language.md"
                    )
                    check(
                        "deepseek path map covers skill agent and style",
                        handle.path_map.get("language_humanizer") == skill_path
                        and handle.path_map.get("auto_shaper_wiki") == agent_path
                        and handle.path_map.get("natural-language")
                        == style_path.resolve()
                        and skill_path.is_file()
                        and agent_path.is_file()
                        and style_path.is_file(),
                    )
                    config_path = sandbox / ".opencode" / "opencode.json"
                    check(
                        "deepseek writes one canonical config in the sandbox",
                        config_path.is_file()
                        and not (
                            scratch / ".config" / "opencode" / "opencode.json"
                        ).exists(),
                    )
                    config = json.loads(config_path.read_text())
                    provider = config["providers"]["deepseek"]
                    settings = provider["settings"]
                    model_entry = provider["models"]["deepseek-v41-flash-high"]
                    check(
                        "deepseek config carries provider base URL and env key",
                        settings.get("baseURL") == DEEPSEEK_TEST_ENV["EVAL_DEEPSEEK_BASE_URL"]
                        and settings.get("apiKey") == "{env:EVAL_DEEPSEEK_API_KEY}",
                    )
                    check(
                        "deepseek config model matches resolved model",
                        config.get("model") == model,
                    )
                    check(
                        "deepseek config carries model metadata and disable fetch",
                        model_entry.get("limit", {}).get("context") == 1000000
                        and model_entry.get("limit", {}).get("output") == 32000
                        and model_entry.get("capabilities", {})
                        .get("reasoning", {})
                        .get("supported")
                        is True
                        and config.get("experimental", {}).get("disable_models_fetch")
                        is True,
                    )
                    check(
                        "deepseek config preserves deploy-written instructions",
                        isinstance(config.get("instructions"), list)
                        and str(style_path.resolve()) in config["instructions"],
                    )
                    permissions = config.get("permissions", [])
                    normalized = [
                        (
                            rule.get("action"),
                            rule.get("resource"),
                            rule.get("effect"),
                        )
                        for rule in permissions
                    ]
                    check(
                        "deepseek withheld plan lands as unique deny rules",
                        set(normalized)
                        == {
                            ("subagent", "*", "deny"),
                            ("shell", "*", "deny"),
                            ("edit", "*", "deny"),
                        }
                        and len(normalized) == 3,
                    )
                    raw = config_path.read_text()
                    check(
                        "deepseek config holds no literal secret",
                        DEEPSEEK_TEST_ENV["EVAL_DEEPSEEK_API_KEY"] not in raw,
                    )
                    hits = files_naming_checkout(scratch, sandbox)
                    check(
                        "deepseek scratch and sandbox name no checkout path"
                        + (f" (found {hits[:3]})" if hits else ""),
                        not hits,
                    )
                finally:
                    scratch_home = handle.scratch_home
                    handle.close()
                check(
                    "deepseek close removes the scratch tree",
                    not scratch_home.exists(),
                )

                # Empty artefact declaration still writes the canonical config.
                empty_sandbox = root / "empty_proj"
                empty_sandbox.mkdir()
                empty_handle = micro_deploy.micro_deploy(
                    "deepseek", [], empty_sandbox, model=model, preflight=False
                )
                try:
                    empty_config = empty_sandbox / ".opencode" / "opencode.json"
                    check(
                        "deepseek writes config with no declared artefacts",
                        empty_config.is_file()
                        and json.loads(empty_config.read_text()).get("model")
                        == model
                        and not (
                            empty_handle.scratch_home
                            / ".config"
                            / "opencode"
                            / "opencode.json"
                        ).exists(),
                    )
                finally:
                    empty_handle.close()

                # A git sandbox keeps the harness-written provider config out
                # of git status and out of a commit-all, so whole-tree status
                # graders and commit skills never see harness infrastructure as
                # a worker change.
                git_sandbox = root / "git_proj"
                git_sandbox.mkdir()
                subprocess.run(
                    ["git", "init", "--quiet", "--initial-branch=main"],
                    cwd=git_sandbox,
                    check=True,
                )
                subprocess.run(
                    ["git", "config", "user.email", "evals@example.com"],
                    cwd=git_sandbox,
                    check=True,
                )
                subprocess.run(
                    ["git", "config", "user.name", "Evals"],
                    cwd=git_sandbox,
                    check=True,
                )
                (git_sandbox / "seed.txt").write_text("seed\n")
                subprocess.run(
                    ["git", "add", "seed.txt"], cwd=git_sandbox, check=True
                )
                subprocess.run(
                    ["git", "commit", "--quiet", "-m", "seed"],
                    cwd=git_sandbox,
                    check=True,
                )
                git_handle = micro_deploy.micro_deploy(
                    "deepseek", [], git_sandbox, model=model, preflight=False
                )
                try:
                    status = subprocess.run(
                        [
                            "git",
                            "status",
                            "--porcelain=v1",
                            "--untracked-files=all",
                        ],
                        cwd=git_sandbox,
                        capture_output=True,
                        text=True,
                        check=True,
                    ).stdout
                    subprocess.run(
                        ["git", "add", "-A"], cwd=git_sandbox, check=True
                    )
                    staged = subprocess.run(
                        ["git", "diff", "--cached", "--name-only"],
                        cwd=git_sandbox,
                        capture_output=True,
                        text=True,
                        check=True,
                    ).stdout
                    check(
                        "deepseek harness config is hidden from git status and add -A",
                        (git_sandbox / ".opencode" / "opencode.json").is_file()
                        and status == ""
                        and staged == "",
                    )
                finally:
                    git_handle.close()
    finally:
        for name, value in saved.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value


def test_deepseek_stream_parser_and_paths() -> None:
    lines = fixture_lines()
    finish_index = next(
        index
        for index, line in enumerate(lines)
        if json.loads(line).get("type") == "step_finish"
    )
    clean_prefix = lines[: finish_index + 1]
    error_line = lines[finish_index + 1]

    clean = micro_deploy.parse_stream_json("deepseek", "\n".join(clean_prefix))
    check("deepseek clean parse final-step text", clean.final_message == "Final answer.")
    check("deepseek clean parse session id", clean.session_id == "ses_probe")
    check("deepseek clean parse is not failed", not clean.failed_turn)
    check(
        "deepseek clean parse tools",
        [record.name for record in clean.tools]
        == ["read", "write", "shell", "skill", "subagent"],
    )
    read_record = clean.tools[0]
    check(
        "deepseek read tool record shape",
        read_record.input == {"path": "/work/project/README.md"}
        and read_record.result_text == "# Readme"
        and read_record.tool_class == "other"
        and read_record.tool_use_id == "tool_read_1"
        and not read_record.failed,
    )
    check(
        "deepseek write and shell classes",
        clean.tools[1].tool_class == "write"
        and clean.tools[2].tool_class == "shell",
    )
    check(
        "deepseek subagent record carries helper",
        clean.tools[4].tool_class == "spawn"
        and clean.tools[4].helper == "explore"
        and clean.tools[4].tool_use_id == "tool_subagent_1",
    )

    text_line = next(
        line for line in lines if json.loads(line).get("type") == "text"
    )
    text_only = micro_deploy.parse_stream_json("deepseek", text_line)
    check(
        "deepseek text-only slice reads the text event",
        text_only.final_message == "Inspecting the project.",
    )

    error = micro_deploy.parse_stream_json("deepseek", error_line)
    check("deepseek error event sets failed_turn", error.failed_turn)
    missing_finish = micro_deploy.parse_stream_json(
        "deepseek", "\n".join(clean_prefix[:-1])
    )
    check(
        "deepseek missing step_finish sets failed_turn",
        missing_finish.failed_turn
        and missing_finish.final_message == "Final answer.",
    )

    original_bytes = DEEPSEEK_FIXTURE.read_bytes()
    tool_line = next(
        line for line in lines if json.loads(line).get("type") == "tool_use"
    )
    failed_event = json.loads(tool_line)
    failed_event["part"]["state"]["status"] = "error"
    failed = micro_deploy.parse_stream_json("deepseek", json.dumps(failed_event))
    check(
        "deepseek failed tool status marks record failed",
        failed.tools and failed.tools[0].failed,
    )
    check(
        "deepseek failed-status test leaves fixture unchanged",
        DEEPSEEK_FIXTURE.read_bytes() == original_bytes,
    )

    mapped_skill = pathlib.Path("/tmp/deploy/skills/language_humanizer/SKILL.md")
    paths = micro_deploy.paths_from_tools(
        clean.tools, path_map={"language_humanizer": mapped_skill}
    )
    check(
        "deepseek paths_from_tools extracts read write and shell paths",
        "/work/project/README.md" in paths
        and "/work/project/notes.md" in paths,
    )
    check(
        "deepseek paths_from_tools resolves skill through path_map",
        str(mapped_skill) in paths,
    )
    without_map = micro_deploy.paths_from_tools(clean.tools)
    check(
        "deepseek paths_from_tools needs path_map for skill id",
        str(mapped_skill) not in without_map,
    )


def test_deepseek_session_database_provenance() -> None:
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        scratch = root / "scratch"
        scratch.mkdir()
        sandbox = root / "proj"
        sandbox.mkdir()

        messages = [
            (
                "ses_parent",
                1,
                {
                    "content": [
                        {
                            "type": "tool",
                            "name": "shell",
                            "state": {
                                "status": "completed",
                                "input": {"command": "cat /work/project/README.md"},
                                "output": "ok",
                            },
                        },
                        {"type": "text", "text": "parent narration"},
                    ]
                },
            ),
            (
                "ses_child",
                1,
                {
                    "content": [
                        {
                            "type": "tool",
                            "name": "read",
                            "state": {
                                "status": "completed",
                                "input": {"path": "/work/project/child.md"},
                                "output": "child",
                            },
                        }
                    ]
                },
            ),
            (
                "ses_child",
                2,
                {"content": [{"type": "text", "text": "Child helper report."}]},
            ),
        ]
        seed_opencode_db(
            scratch,
            [
                (1, "ses_parent", None),
                (2, "ses_child", "ses_parent"),
            ],
            messages,
        )
        records = micro_deploy._opencode_session_tool_records(
            scratch, "ses_parent"
        )
        check(
            "deepseek database provenance walks parent and child sessions",
            records is not None
            and [record.name for record in records] == ["shell", "read"]
            and records[1].input == {"path": "/work/project/child.md"}
            and records[0].tool_use_id is None,
        )

        # A stream record and its database copy count once; child helper tool
        # calls append to tools but not to stream_tools.
        with deepseek_env():
            handle = micro_deploy.micro_deploy(
                "deepseek", [], sandbox, preflight=False
            )
            try:
                stream = "\n".join(
                    [
                        json.dumps(
                            {
                                "type": "tool_use",
                                "sessionID": "ses_turn",
                                "part": {
                                    "id": "call_shell",
                                    "tool": "shell",
                                    "state": {
                                        "status": "completed",
                                        "input": {
                                            "command": "cat /work/project/README.md"
                                        },
                                        "output": "ok",
                                    },
                                },
                            }
                        ),
                        json.dumps(
                            {
                                "type": "text",
                                "sessionID": "ses_turn",
                                "part": {"text": "done"},
                            }
                        ),
                        json.dumps(
                            {
                                "type": "step_finish",
                                "sessionID": "ses_turn",
                                "part": {"reason": "stop"},
                            }
                        ),
                    ]
                )
                real_run = subprocess.run

                def fake_run(cmd, **kwargs):
                    # The worker writes its rows during the turn, after the
                    # watermark run_worker took at launch.
                    seed_opencode_db(
                        handle.scratch_home,
                        [(1, "ses_turn", None), (2, "ses_kid", "ses_turn")],
                        [
                            (
                                "ses_turn",
                                1,
                                {
                                    "content": [
                                        {
                                            "type": "tool",
                                            "name": "shell",
                                            "state": {
                                                "status": "completed",
                                                "input": {
                                                    "command": "cat /work/project/README.md"
                                                },
                                                "output": "ok",
                                            },
                                        }
                                    ]
                                },
                            ),
                            (
                                "ses_kid",
                                1,
                                {
                                    "content": [
                                        {
                                            "type": "tool",
                                            "name": "read",
                                            "state": {
                                                "status": "completed",
                                                "input": {
                                                    "path": "/work/project/child.md"
                                                },
                                                "output": "child",
                                            },
                                        }
                                    ]
                                },
                            ),
                        ],
                    )
                    return fake_result(0, stream)

                subprocess.run = fake_run  # type: ignore[assignment]
                try:
                    result = micro_deploy.run_worker(
                        vendor_name="deepseek",
                        bin_name="opencode",
                        model="deepseek/deepseek-v41-flash-high",
                        effort="",
                        prompt="hi",
                        deploy=handle,
                        timeout=5,
                    )
                finally:
                    subprocess.run = real_run  # type: ignore[assignment]
                check(
                    "deepseek deduplicates stream and database tool records",
                    [record.name for record in result.tools] == ["shell", "read"]
                    and [record.name for record in result.stream_tools]
                    == ["shell"],
                )
                result.out_of_set_paths = ["/host/.claude/skills/x/SKILL.md"]
                eval_dir = root / "eval_out"
                eval_dir.mkdir()
                written = micro_deploy.write_failed_read_tool_calls(
                    eval_dir, [result]
                )
                lines = [
                    json.loads(line)
                    for line in (eval_dir / "tool_calls.jsonl")
                    .read_text()
                    .splitlines()
                ]
                calls = [
                    line["name"]
                    for line in lines
                    if line.get("type") == "tool_call"
                ]
                check(
                    "deepseek tool_calls.jsonl counts duplicate once and includes helper",
                    written and calls.count("shell") == 1 and calls.count("read") == 1,
                )
            finally:
                handle.close()

        # Host OpenCode paths are out of set; scratch/sandbox deployed paths in.
        host_skill = REAL_HOME / ".config" / "opencode" / "skills" / "x" / "SKILL.md"
        scratch_skill = scratch / ".config" / "opencode" / "skills" / "x" / "SKILL.md"
        sandbox_style = sandbox / ".opencode" / "output-styles" / "x.md"
        config_path = scratch / ".config" / "opencode" / "opencode.json"
        db_path = scratch / ".local" / "share" / "opencode" / "opencode.db"
        checkout_skill = REPO_ROOT / "plugins" / "ai_dev" / "skills" / "x" / "SKILL.md"
        out = micro_deploy.classify_out_of_set(
            [
                str(host_skill),
                str(scratch_skill),
                str(sandbox_style),
                str(config_path),
                str(db_path),
                str(checkout_skill),
            ],
            scratch_home=scratch,
            sandbox_project=sandbox,
            cwd=sandbox,
        )
        check(
            "deepseek host OpenCode and checkout paths are out of set",
            str(host_skill) in out and str(checkout_skill.resolve()) in out,
        )
        check(
            "deepseek deployed OpenCode paths stay in set and config/db unflagged",
            not any(
                str(path) in out
                for path in (scratch_skill, sandbox_style, config_path, db_path)
            ),
        )
        scratch_skill.parent.mkdir(parents=True, exist_ok=True)
        scratch_skill.write_text("x")
        glob_skill = str(
            scratch.parent / "*" / scratch.name
            / ".config/opencode/skills/x/SKILL.md"
        )
        glob_out = micro_deploy.classify_out_of_set(
            [glob_skill],
            scratch_home=scratch,
            sandbox_project=sandbox,
            cwd=sandbox,
        )
        check(
            "deepseek shell glob resolving inside the scratch deployment stays in set",
            not glob_out,
        )

        # sub_agent_report wrapper, database fallback, and refusal paths.
        def deepseek_spawn(
            result_text: str, *, failed: bool = False
        ) -> micro_deploy.ToolRecord:
            return micro_deploy.ToolRecord(
                name="subagent",
                tool_class="spawn",
                helper="explore",
                result_text=result_text,
                failed=failed,
            )

        def worker_for(record: micro_deploy.ToolRecord, session: str = "ses_parent"):
            return micro_deploy.WorkerRunResult(
                returncode=0,
                stdout="parent",
                stderr="",
                read_paths=[],
                out_of_set_paths=[],
                session_id=session,
                tools=[record],
                stream_tools=[record],
            )

        wrapped = deepseek_spawn(
            '<subagent sessionID="ses_child" state="completed">'
            "Wrapper report.</subagent>"
        )
        report = micro_deploy.sub_agent_report(
            worker_for(wrapped),
            "explore",
            vendor_name="deepseek",
            scratch_home=scratch,
        )
        check(
            "deepseek sub_agent_report reads completed wrapper",
            report == "Wrapper report.",
        )
        plain = deepseek_spawn("no wrapper here")
        report = micro_deploy.sub_agent_report(
            worker_for(plain),
            "explore",
            vendor_name="deepseek",
            scratch_home=scratch,
        )
        check(
            "deepseek sub_agent_report falls back to latest child text",
            report == "Child helper report.",
        )
        failed = deepseek_spawn(
            '<subagent sessionID="ses_child" state="completed">'
            "Wrapper report.</subagent>",
            failed=True,
        )
        check(
            "deepseek failed spawn yields no report",
            micro_deploy.sub_agent_report(
                worker_for(failed),
                "explore",
                vendor_name="deepseek",
                scratch_home=scratch,
            )
            is None,
        )
        refused = deepseek_spawn(
            '<subagent sessionID="ses_child" state="error">'
            "Refused.</subagent>"
        )
        check(
            "deepseek non-completed wrapper does not fall through",
            micro_deploy.sub_agent_report(
                worker_for(refused),
                "explore",
                vendor_name="deepseek",
                scratch_home=scratch,
            )
            is None,
        )
        check(
            "deepseek missing child session yields no report",
            micro_deploy.sub_agent_report(
                worker_for(plain, session="ses_none"),
                "explore",
                vendor_name="deepseek",
                scratch_home=scratch,
            )
            is None,
        )

        # Latest child by rowid wins, and empty child text yields no report.
        seed_opencode_db(
            scratch,
            [
                (1, "ses_parent", None),
                (2, "ses_child", "ses_parent"),
                (3, "ses_newer", "ses_parent"),
            ],
            [
                ("ses_child", 1, {"content": [{"type": "text", "text": "Old."}]}),
                (
                    "ses_newer",
                    1,
                    {"content": [{"type": "text", "text": "Newer child report."}]},
                ),
            ],
        )
        check(
            "deepseek sub_agent_report picks highest-rowid child",
            micro_deploy.sub_agent_report(
                worker_for(plain),
                "explore",
                vendor_name="deepseek",
                scratch_home=scratch,
            )
            == "Newer child report.",
        )
        seed_opencode_db(
            scratch,
            [(1, "ses_parent", None), (2, "ses_empty", "ses_parent")],
            [("ses_empty", 1, {"content": [{"type": "text", "text": ""}]})],
        )
        check(
            "deepseek empty child text yields no report",
            micro_deploy.sub_agent_report(
                worker_for(plain),
                "explore",
                vendor_name="deepseek",
                scratch_home=scratch,
            )
            is None,
        )

        # A subagent call with an unreadable database fails closed.
        with deepseek_env():
            fail_sandbox = root / "fail_proj"
            fail_sandbox.mkdir()
            handle = micro_deploy.micro_deploy(
                "deepseek", [], fail_sandbox, preflight=False
            )
            try:
                subagent_line = next(
                    line
                    for line in fixture_lines()
                    if json.loads(line).get("type") == "tool_use"
                    and json.loads(line)["part"]["tool"] == "subagent"
                )
                failed_stream = "\n".join(
                    [
                        subagent_line,
                        json.dumps(
                            {
                                "type": "step_finish",
                                "sessionID": "ses_probe",
                                "part": {"reason": "stop"},
                            }
                        ),
                    ]
                )
                real_run = subprocess.run

                def fake_run(cmd, **kwargs):
                    return fake_result(0, failed_stream)

                subprocess.run = fake_run  # type: ignore[assignment]
                try:
                    result = micro_deploy.run_worker(
                        vendor_name="deepseek",
                        bin_name="opencode",
                        model="deepseek/deepseek-v41-flash-high",
                        effort="",
                        prompt="hi",
                        deploy=handle,
                        timeout=5,
                    )
                finally:
                    subprocess.run = real_run  # type: ignore[assignment]
                check(
                    "deepseek unreadable database sets provenance_failure",
                    isinstance(result.provenance_failure, str)
                    and bool(result.provenance_failure),
                )
                integrity, checkout_unread, harness_copy = (
                    micro_deploy.provenance_records(result)
                )
                check(
                    "deepseek provenance_records keeps three records and fails integrity",
                    len(
                        (integrity, checkout_unread, harness_copy)
                    )
                    == 3
                    and integrity.get("passed") is False
                    and integrity.get("provenance_failure")
                    == result.provenance_failure,
                )
                message = micro_deploy.read_checks_fail_message(
                    integrity, checkout_unread, harness_copy
                )
                check(
                    "deepseek read_checks_fail_message reports provenance failure",
                    isinstance(message, str)
                    and result.provenance_failure in message,
                )
            finally:
                handle.close()


def test_deepseek_run_worker_and_preflight() -> None:
    real_run = subprocess.run
    with deepseek_env():
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            sandbox = root / "proj"
            sandbox.mkdir()
            model = "deepseek/deepseek-v41-flash-high"
            handle = micro_deploy.micro_deploy(
                "deepseek",
                ["language_humanizer"],
                sandbox,
                model=model,
                preflight=False,
            )
            try:
                stream = "\n".join(
                    [
                        json.dumps(
                            {
                                "type": "step_start",
                                "sessionID": "ses_turn",
                                "part": {},
                            }
                        ),
                        json.dumps(
                            {
                                "type": "tool_use",
                                "sessionID": "ses_turn",
                                "part": {
                                    "id": "call_skill",
                                    "tool": "skill",
                                    "state": {
                                        "status": "completed",
                                        "input": {"id": "language_humanizer"},
                                        "output": "loaded",
                                    },
                                },
                            }
                        ),
                        json.dumps(
                            {
                                "type": "tool_use",
                                "sessionID": "ses_turn",
                                "part": {
                                    "id": "call_subagent",
                                    "tool": "subagent",
                                    "state": {
                                        "status": "completed",
                                        "input": {
                                            "agent": "explore",
                                            "description": "scan",
                                            "prompt": "read",
                                        },
                                        "output": (
                                            '<subagent sessionID="ses_kid" '
                                            'state="completed">Helper.</subagent>'
                                        ),
                                    },
                                },
                            }
                        ),
                        json.dumps(
                            {
                                "type": "text",
                                "sessionID": "ses_turn",
                                "part": {"text": "ok"},
                            }
                        ),
                        json.dumps(
                            {
                                "type": "step_finish",
                                "sessionID": "ses_turn",
                                "part": {"reason": "stop"},
                            }
                        ),
                    ]
                )
                recorded: dict[str, object] = {}

                def fake_run(cmd, **kwargs):
                    recorded["cmd"] = list(cmd)
                    recorded["cwd"] = kwargs.get("cwd")
                    recorded["env"] = dict(kwargs.get("env") or {})
                    # The worker writes its rows during the turn, after the
                    # watermark run_worker took at launch.
                    seed_opencode_db(
                        handle.scratch_home,
                        [(1, "ses_turn", None), (2, "ses_kid", "ses_turn")],
                        [
                            (
                                "ses_kid",
                                1,
                                {
                                    "content": [
                                        {
                                            "type": "tool",
                                            "name": "read",
                                            "state": {
                                                "status": "completed",
                                                "input": {
                                                    "path": "/work/project/child.md"
                                                },
                                                "output": "child",
                                            },
                                        }
                                    ]
                                },
                            )
                        ],
                    )
                    return fake_result(0, stream)

                subprocess.run = fake_run  # type: ignore[assignment]
                try:
                    result = micro_deploy.run_worker(
                        vendor_name="deepseek",
                        bin_name="opencode",
                        model=model,
                        effort="",
                        prompt="hi",
                        deploy=handle,
                        timeout=5,
                    )
                finally:
                    subprocess.run = real_run  # type: ignore[assignment]
                cmd = recorded["cmd"]
                assert isinstance(cmd, list)
                env = recorded["env"]
                assert isinstance(env, dict)
                check(
                    "deepseek run_worker argv carries standalone auto json model",
                    cmd[:2] == ["opencode", "run"]
                    and "--standalone" in cmd
                    and "--auto" in cmd
                    and cmd[cmd.index("--format") + 1] == "json"
                    and cmd[cmd.index("--model") + 1] == model,
                )
                check(
                    "deepseek run_worker uses requested cwd and WORKER_PATH_VAR",
                    recorded["cwd"] == str(sandbox.resolve())
                    and env.get(micro_deploy.WORKER_PATH_VAR) == env.get("PATH", ""),
                )
                check(
                    "deepseek config model equals worker --model value",
                    json.loads(
                        (sandbox / ".opencode" / "opencode.json").read_text()
                    ).get("model")
                    == cmd[cmd.index("--model") + 1],
                )
                check(
                    "deepseek run_worker returns stream session and tools",
                    result.session_id == "ses_turn"
                    and [record.name for record in result.stream_tools]
                    == ["skill", "subagent"]
                    and [record.name for record in result.tools]
                    == ["skill", "subagent", "read"],
                )
                skill_path = str(handle.path_map["language_humanizer"])
                check(
                    "deepseek run_worker records deployed skill path from path_map",
                    skill_path in result.read_paths
                    and skill_path not in result.out_of_set_paths,
                )

                class Boom(subprocess.TimeoutExpired):
                    def __init__(self):
                        super().__init__(cmd=["opencode"], timeout=1)
                        self.stdout = b"partial-out"
                        self.stderr = b"partial-err"

                def boom_run(*_a, **_k):
                    raise Boom()

                subprocess.run = boom_run  # type: ignore[assignment]
                try:
                    timed = micro_deploy.run_worker(
                        vendor_name="deepseek",
                        bin_name="opencode",
                        model=model,
                        effort="",
                        prompt="hi",
                        deploy=handle,
                        timeout=1,
                    )
                finally:
                    subprocess.run = real_run  # type: ignore[assignment]
                check(
                    "deepseek timeout decodes through worker_io.as_text",
                    timed.stdout == "partial-out"
                    and "partial-err" in timed.stderr
                    and "[TIMEOUT after 1s]" in timed.stderr
                    and timed.returncode == -1,
                )

                # A failed deepseek turn returns non-zero even when the CLI
                # process exited zero, so worker_completed stays false.
                def failed_run(cmd, **kwargs):
                    return fake_result(0, fixture_lines()[-1])

                subprocess.run = failed_run  # type: ignore[assignment]
                try:
                    failed_turn = micro_deploy.run_worker(
                        vendor_name="deepseek",
                        bin_name="opencode",
                        model=model,
                        effort="",
                        prompt="hi",
                        deploy=handle,
                        timeout=5,
                    )
                finally:
                    subprocess.run = real_run  # type: ignore[assignment]
                worker_completed = (
                    lambda rc, stdout: rc == 0 and bool(stdout.strip())
                )
                check(
                    "deepseek failed turn returns non-zero and worker_completed false",
                    failed_turn.returncode != 0
                    and not worker_completed(
                        failed_turn.returncode, failed_turn.stdout
                    ),
                )
            finally:
                handle.close()

            # Preflight: JSON probe, sandbox cwd holding the canonical config,
            # text-event PROBE_OK parsing, and the deepseek remedy/launch label.
            probe_sandbox = root / "probe_proj"
            probe_sandbox.mkdir()
            recorded_probe: dict[str, object] = {}

            def probe_ok_run(cmd, **kwargs):
                recorded_probe["cmd"] = list(cmd)
                recorded_probe["cwd"] = kwargs.get("cwd")
                recorded_probe["config_present"] = (
                    probe_sandbox / ".opencode" / "opencode.json"
                ).is_file()
                return fake_result(
                    0,
                    json.dumps(
                        {
                            "type": "text",
                            "sessionID": "ses_probe",
                            "part": {"text": "PROBE_OK"},
                        }
                    ),
                )

            subprocess.run = probe_ok_run  # type: ignore[assignment]
            try:
                probe_handle = micro_deploy.micro_deploy(
                    "deepseek",
                    [],
                    probe_sandbox,
                    bin_name="opencode",
                    model=model,
                    preflight=True,
                )
                probe_handle.close()
            finally:
                subprocess.run = real_run  # type: ignore[assignment]
            probe_cmd = recorded_probe["cmd"]
            assert isinstance(probe_cmd, list)
            check(
                "deepseek preflight sends JSON probe to sandbox config cwd",
                probe_cmd[:2] == ["opencode", "run"]
                and "--format" in probe_cmd
                and probe_cmd[probe_cmd.index("--format") + 1] == "json"
                and recorded_probe["cwd"] == str(probe_sandbox.resolve())
                and recorded_probe["config_present"] is True,
            )

            def probe_fail_run(cmd, **kwargs):
                return fake_result(1, "", "CLI says: bad key")

            subprocess.run = probe_fail_run  # type: ignore[assignment]
            raised = None
            try:
                try:
                    micro_deploy.micro_deploy(
                        "deepseek",
                        [],
                        probe_sandbox,
                        bin_name="opencode",
                        model=model,
                        preflight=True,
                    )
                except SystemExit as exc:
                    raised = str(exc)
            finally:
                subprocess.run = real_run  # type: ignore[assignment]
            check(
                "deepseek preflight failure names remedy variables",
                raised is not None
                and "EVAL_DEEPSEEK_BASE_URL" in raised
                and "EVAL_DEEPSEEK_API_KEY" in raised
                and "opencode -p" not in raised,
            )

            def probe_launch_fail(cmd, **kwargs):
                raise OSError("missing binary")

            subprocess.run = probe_launch_fail  # type: ignore[assignment]
            launched = None
            try:
                try:
                    micro_deploy.micro_deploy(
                        "deepseek",
                        [],
                        probe_sandbox,
                        bin_name="opencode",
                        model=model,
                        preflight=True,
                    )
                except SystemExit as exc:
                    launched = str(exc)
            finally:
                subprocess.run = real_run  # type: ignore[assignment]
            check(
                "deepseek preflight launch failure labels opencode run",
                launched is not None
                and "opencode run" in launched
                and "opencode -p" not in launched,
            )


def test_deepseek_resumed_turn_excludes_earlier_rows() -> None:
    with deepseek_env():
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            sandbox = root / "proj"
            sandbox.mkdir()
            model = "deepseek/deepseek-v41-flash-high"
            handle = micro_deploy.micro_deploy(
                "deepseek", [], sandbox, model=model, preflight=False
            )
            try:
                # Turn 1 already wrote a tool call into the resumed session.
                seed_opencode_db(
                    handle.scratch_home,
                    [(1, "ses_turn", None)],
                    [
                        (
                            "ses_turn",
                            1,
                            {
                                "content": [
                                    {
                                        "type": "tool",
                                        "name": "read",
                                        "state": {
                                            "status": "completed",
                                            "input": {
                                                "path": "/work/project/earlier.md"
                                            },
                                            "output": "earlier",
                                        },
                                    }
                                ]
                            },
                        )
                    ],
                )
                stream = "\n".join(
                    [
                        json.dumps(
                            {
                                "type": "tool_use",
                                "sessionID": "ses_turn",
                                "part": {
                                    "id": "call_shell",
                                    "tool": "shell",
                                    "state": {
                                        "status": "completed",
                                        "input": {
                                            "command": "cat /work/project/README.md"
                                        },
                                        "output": "ok",
                                    },
                                },
                            }
                        ),
                        json.dumps(
                            {
                                "type": "text",
                                "sessionID": "ses_turn",
                                "part": {"text": "done"},
                            }
                        ),
                        json.dumps(
                            {
                                "type": "step_finish",
                                "sessionID": "ses_turn",
                                "part": {"reason": "stop"},
                            }
                        ),
                    ]
                )
                real_run = subprocess.run

                def fake_run(cmd, **kwargs):
                    # Turn 2's own database row, written after the watermark.
                    connection = sqlite3.connect(
                        str(micro_deploy._opencode_db_path(handle.scratch_home))
                    )
                    try:
                        connection.execute(
                            "INSERT INTO session_message "
                            "(session_id, type, seq, data) VALUES (?, ?, ?, ?)",
                            (
                                "ses_turn",
                                "assistant",
                                2,
                                json.dumps(
                                    {
                                        "content": [
                                            {
                                                "type": "tool",
                                                "name": "read",
                                                "state": {
                                                    "status": "completed",
                                                    "input": {
                                                        "path": "/work/project/current.md"
                                                    },
                                                    "output": "current",
                                                },
                                            }
                                        ]
                                    }
                                ),
                            ),
                        )
                        connection.commit()
                    finally:
                        connection.close()
                    return fake_result(0, stream)

                subprocess.run = fake_run  # type: ignore[assignment]
                try:
                    result = micro_deploy.run_worker(
                        vendor_name="deepseek",
                        bin_name="opencode",
                        model=model,
                        effort="",
                        prompt="resume",
                        deploy=handle,
                        timeout=5,
                        resume="ses_turn",
                    )
                finally:
                    subprocess.run = real_run  # type: ignore[assignment]
                check(
                    "deepseek resumed turn excludes earlier turns' database calls",
                    [record.name for record in result.tools] == ["shell", "read"]
                    and any(
                        record.input.get("path") == "/work/project/current.md"
                        for record in result.tools
                    )
                    and not any(
                        record.input.get("path") == "/work/project/earlier.md"
                        for record in result.tools
                    ),
                )
            finally:
                handle.close()


def test_deepseek_parallel_handles() -> None:
    saved = {
        name: os.environ.get(name)
        for name in ("OPENCODE_SESSION_ID", "OPENCODE_CONFIG")
    }
    os.environ["OPENCODE_SESSION_ID"] = "host-session"
    os.environ["OPENCODE_CONFIG"] = "/host/opencode.json"
    real_run = subprocess.run
    try:
        with deepseek_env():
            with tempfile.TemporaryDirectory() as td:
                root = pathlib.Path(td)
                first_sandbox = root / "one"
                second_sandbox = root / "two"
                first_sandbox.mkdir()
                second_sandbox.mkdir()
                first = micro_deploy.micro_deploy(
                    "deepseek", [], first_sandbox, preflight=False
                )
                second = micro_deploy.micro_deploy(
                    "deepseek", [], second_sandbox, preflight=False
                )
                try:
                    seed_opencode_db(
                        first.scratch_home,
                        [(1, "ses_one", None)],
                        [],
                    )
                    seed_opencode_db(
                        second.scratch_home,
                        [(1, "ses_two", None)],
                        [],
                    )
                    captured: list[dict[str, object]] = []

                    def fake_run(cmd, **kwargs):
                        env = dict(kwargs.get("env") or {})
                        captured.append(env)
                        session = (
                            "ses_one"
                            if env.get("HOME") == str(first.scratch_home)
                            else "ses_two"
                        )
                        return fake_result(
                            0,
                            "\n".join(
                                [
                                    json.dumps(
                                        {
                                            "type": "text",
                                            "sessionID": session,
                                            "part": {"text": session},
                                        }
                                    ),
                                    json.dumps(
                                        {
                                            "type": "step_finish",
                                            "sessionID": session,
                                            "part": {"reason": "stop"},
                                        }
                                    ),
                                ]
                            ),
                        )

                    subprocess.run = fake_run  # type: ignore[assignment]
                    try:
                        one = micro_deploy.run_worker(
                            vendor_name="deepseek",
                            bin_name="opencode",
                            model="deepseek/deepseek-v41-flash-high",
                            effort="",
                            prompt="hi",
                            deploy=first,
                            timeout=5,
                        )
                        two = micro_deploy.run_worker(
                            vendor_name="deepseek",
                            bin_name="opencode",
                            model="deepseek/deepseek-v41-flash-high",
                            effort="",
                            prompt="hi",
                            deploy=second,
                            timeout=5,
                        )
                    finally:
                        subprocess.run = real_run  # type: ignore[assignment]
                    check(
                        "deepseek concurrent handles have distinct homes configs and dbs",
                        first.scratch_home != second.scratch_home
                        and first_sandbox / ".opencode" / "opencode.json"
                        != second_sandbox / ".opencode" / "opencode.json"
                        and micro_deploy._opencode_db_path(first.scratch_home)
                        != micro_deploy._opencode_db_path(second.scratch_home),
                    )
                    check(
                        "deepseek concurrent turns have distinct session ids",
                        one.session_id == "ses_one"
                        and two.session_id == "ses_two"
                        and one.session_id != two.session_id,
                    )
                    check(
                        "deepseek host OpenCode variables never reach a worker",
                        all(
                            "OPENCODE_SESSION_ID" not in env
                            and "OPENCODE_CONFIG" not in env
                            for env in captured
                        ),
                    )
                finally:
                    first.close()
                    second.close()
    finally:
        subprocess.run = real_run  # type: ignore[assignment]
        for name, value in saved.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value


def main() -> int:
    print("test_micro_deploy")
    test_layouts_and_path_map()
    test_only_limits_and_log_override()
    test_overlay_fixture_edits()
    test_login_profiles_restore_worker_path()
    test_run_worker_passes_launch_path()
    test_worker_env_overlays()
    test_no_checkout_path_reaches_worker()
    test_stream_parser_and_provenance()
    test_stream_parser_vendor_neutral_records()
    test_classifier_cases()
    test_shell_paths_expand_against_worker_env()
    test_colon_labels_and_near_misses()
    test_run_worker_command_shape_and_timeout()
    test_run_worker_requires_effort()
    test_helper_reads_reach_provenance()
    test_checkout_classifier()
    test_run_worker_returns_checkout_reads()
    test_harness_copy_classifier()
    test_run_worker_returns_harness_copy_reads()
    test_auth_preflight_failure_surfaces_cli_message()
    test_library_unlinked_before_removal()
    test_sub_agent_report_extraction()
    test_failed_read_tool_calls_kept()
    test_deepseek_scratch_layout_and_config()
    test_deepseek_stream_parser_and_paths()
    test_deepseek_session_database_provenance()
    test_deepseek_run_worker_and_preflight()
    test_deepseek_resumed_turn_excludes_earlier_rows()
    test_deepseek_parallel_handles()
    print(f"\n{PASS} passed, {FAIL} failed")
    return 0 if FAIL == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
