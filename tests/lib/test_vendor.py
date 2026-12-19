#!/usr/bin/env python3
"""Unit tests for vendor.py — no network, no live worker calls.

Run:

    python3 tests/lib/test_vendor.py
"""

from __future__ import annotations

import argparse
import ast
import contextlib
import io
import json
import os
import pathlib
import sys
import subprocess
import tempfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import vendor  # noqa: E402

PASS = 0
FAIL = 0


def check(label: str, cond: bool) -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  ok   {label}")
    else:
        FAIL += 1
        print(f"  FAIL {label}")


def check_exit(label: str, fn, needle: str) -> None:
    try:
        fn()
    except SystemExit as err:
        check(label, needle in str(err))
        return
    check(label, False)


def make_skill(root: pathlib.Path) -> pathlib.Path:
    skill = root / "skills" / "demo_skill"
    (skill / "scripts").mkdir(parents=True)
    (skill / "SKILL.md").write_text("# demo\nbody\n")
    (skill / "scripts" / "helper.sh").write_text("echo hi\n")
    return skill


def make_agent(root: pathlib.Path) -> pathlib.Path:
    agent = root / "agents" / "auto_demo.md"
    agent.parent.mkdir(parents=True)
    agent.write_text("# auto_demo\n")
    return agent


REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURES_ROOT = REPO_ROOT / "tests" / "agent_spinner" / "evals" / "fixtures"
DEEPSEEK_ENV_KEYS = (
    "EVAL_DEEPSEEK_BASE_URL",
    "EVAL_DEEPSEEK_API_KEY",
    "EVAL_DEEPSEEK_MODEL",
    "EVAL_DEEPSEEK_CONTEXT_LIMIT",
    "EVAL_DEEPSEEK_OUTPUT_LIMIT",
    "EVAL_DEEPSEEK_REASONING",
)


@contextlib.contextmanager
def env_vars(**values):
    saved = {key: os.environ.get(key) for key in values}
    try:
        for key, value in values.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        yield
    finally:
        for key, value in saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def parse_staged_agent(text: str) -> tuple[dict[str, str], dict[str, str]]:
    """Parse the emitted OpenCode frontmatter keys and action->effect map."""

    lines = text.splitlines()
    start = lines.index("---")
    end = lines.index("---", start + 1)
    frontmatter = lines[start + 1 : end]
    keys: dict[str, str] = {}
    effects: dict[str, str] = {}
    current_action: str | None = None
    for line in frontmatter:
        if line.startswith("  - action: "):
            current_action = line.split(": ", 1)[1].strip()
        elif line.startswith("    effect: ") and current_action is not None:
            effects[current_action] = line.split(": ", 1)[1].strip()
        elif line and not line[:1].isspace() and ":" in line:
            key, value = line.split(":", 1)
            keys[key.strip()] = value.strip()
    return keys, effects


# --- every vendor-argument call site keeps DeepSeek as the default ----------

_VENDOR_NAMES = {"claude", "cursor", "deepseek"}
_STALE_VENDOR_TEXT = (
    "cursor by default",
    "defaults to `cursor`",
    "defaults to cursor",
    "default: cursor",
    "--vendor claude|cursor",
    "--vendor {claude,cursor}",
)


def _literal_vendor_collection(node) -> set[str] | None:
    """Return the vendor-name strings in a literal collection, else None."""

    if isinstance(node, (ast.Tuple, ast.List, ast.Set)):
        values = {
            elt.value for elt in node.elts
            if isinstance(elt, ast.Constant) and isinstance(elt.value, str)
        }
        if values and values <= _VENDOR_NAMES:
            return values
    return None


def vendor_callsite_problems(src: str) -> list[str]:
    """AST-check one caller of ``vendor.add_vendor_arguments``.

    Flags a missing helper call, a hand-rolled ``--vendor`` argument, a
    ``harness_id`` default that disagrees with ``vendor.default_vendor``, a
    vendor membership test that leaves deepseek out, a Cursor-only
    ``args.vendor`` gate, and stale default/usage text that names Cursor or
    omits deepseek.
    """

    tree = ast.parse(src)
    problems: list[str] = []
    calls = [
        node for node in ast.walk(tree)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == "add_vendor_arguments"
    ]
    if not calls:
        problems.append("no vendor.add_vendor_arguments call")
    for call in calls:
        if len(call.args) != 1:
            problems.append("add_vendor_arguments called without one parser arg")
        harness = None
        for keyword in call.keywords:
            if keyword.arg == "harness_id":
                if isinstance(keyword.value, ast.Constant) and isinstance(
                    keyword.value.value, str
                ):
                    harness = keyword.value.value
                else:
                    problems.append("harness_id is not a string literal")
            elif keyword.arg not in ("with_judge", "harness_id"):
                problems.append(f"unexpected keyword {keyword.arg}=")
        parser = argparse.ArgumentParser(add_help=False)
        try:
            vendor.add_vendor_arguments(parser, harness_id=harness)
        except TypeError as err:
            problems.append(f"add_vendor_arguments rejected harness_id: {err}")
            continue
        action = next(
            (a for a in parser._actions if "--vendor" in a.option_strings), None
        )
        if action is None or not _VENDOR_NAMES <= set(action.choices or ()):
            problems.append("parser --vendor choices omit deepseek/cursor/claude")
        expected = vendor.default_vendor(harness)
        if action is not None and action.default != expected:
            problems.append(
                f"parser --vendor default {action.default!r} != {expected!r}"
            )
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "add_argument"
            and node.args
            and isinstance(node.args[0], ast.Constant)
            and node.args[0].value == "--vendor"
        ):
            problems.append(f"line {node.lineno}: hand-rolled --vendor argument")
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            lowered = node.value.lower()
            for stale in _STALE_VENDOR_TEXT:
                if stale in lowered:
                    problems.append(
                        f"line {getattr(node, 'lineno', '?')}: stale vendor text "
                        f"{stale!r}"
                    )
        if isinstance(node, ast.Compare) and isinstance(node.left, ast.Attribute):
            left = ast.unparse(node.left)
            if left.startswith("args.") and left.endswith(".vendor"):
                for op, comparator in zip(node.ops, node.comparators):
                    if isinstance(op, (ast.Eq, ast.NotEq)) and isinstance(
                        comparator, ast.Constant
                    ) and comparator.value == "cursor":
                        problems.append(
                            f"line {node.lineno}: Cursor-only {left} gate"
                        )
                    collection = _literal_vendor_collection(comparator)
                    if collection is not None and "deepseek" not in collection:
                        problems.append(
                            f"line {node.lineno}: vendor test omits deepseek"
                        )
    return problems


def main() -> int:
    saved_deepseek_env = {key: os.environ.get(key) for key in DEEPSEEK_ENV_KEYS}
    for key in DEEPSEEK_ENV_KEYS:
        os.environ.pop(key, None)
    claude = vendor.config("claude")
    check("claude bin default", claude.bin == "claude")
    check("claude worker model default", claude.worker_model == "opus")
    check("claude worker effort default", claude.worker_effort == "high")
    check("claude judge model default", claude.judge_model == "opus")
    check("claude judge effort default", claude.judge_effort == "xhigh")
    check("claude label", claude.label == "claude -p")

    cursor = vendor.config("cursor")
    check("cursor bin default", cursor.bin == "agent")
    check("cursor worker model default", cursor.worker_model == "auto")
    check("cursor judge model default", cursor.judge_model == "auto")
    check("cursor has no worker effort", cursor.worker_effort == "")
    check("cursor has no judge effort", cursor.judge_effort == "")
    check("cursor label", cursor.label == "agent -p")
    check("default parallel workers", vendor.DEFAULT_PARALLEL_WORKERS == 4)
    check(
        "deepseek default parallel workers is the measured 8",
        vendor.default_parallel_workers("deepseek") == 8,
    )
    check(
        "claude and cursor default parallel workers stay 4",
        vendor.default_parallel_workers("claude") == 4
        and vendor.default_parallel_workers("cursor") == 4,
    )

    parser = argparse.ArgumentParser(add_help=False)
    vendor.add_vendor_arguments(parser, with_judge=True)
    resolved = vendor.resolve(parser.parse_args([]), with_judge=True)
    check("resolve default vendor", resolved.vendor == "deepseek")
    check(
        "resolve default worker model",
        resolved.worker_model == "deepseek/deepseek-v41-flash-high",
    )
    check(
        "resolve default judge model",
        resolved.judge_model == "deepseek/deepseek-v41-flash-high",
    )
    check("resolve default worker effort is empty", resolved.worker_effort == "")
    check("resolve default judge effort is empty", resolved.judge_effort == "")
    check(
        "resolve default parallel workers is deepseek's measured default",
        resolved.parallel_workers == vendor.default_parallel_workers("deepseek"),
    )
    check("resolve default worker bin", resolved.bin == "opencode")
    check(
        "resolve default provider identity is canonical JSON",
        resolved.provider_identity
        == json.dumps(
            {
                "vendor": "deepseek",
                "provider": "deepseek",
                "base_url": "",
                "model": "deepseek/deepseek-v41-flash-high",
                "context_limit": 1000000,
                "output_limit": 32000,
                "reasoning": True,
            },
            sort_keys=True,
            separators=(",", ":"),
        )
        and isinstance(json.loads(resolved.provider_identity), dict),
    )
    claude_args = parser.parse_args(["--vendor", "claude"])
    resolved_claude = vendor.resolve(claude_args, with_judge=True)
    check("resolve explicit claude vendor", resolved_claude.vendor == "claude")
    check("resolve claude worker model", resolved_claude.worker_model == "opus")
    check("resolve claude worker effort", resolved_claude.worker_effort == "high")
    check("resolve claude judge model", resolved_claude.judge_model == "opus")
    check("resolve claude judge effort", resolved_claude.judge_effort == "xhigh")
    check("resolve claude worker bin", resolved_claude.bin == "claude")

    cursor_args = parser.parse_args(
        ["--vendor", "cursor", "--claude-bin", "custom-agent", "--model", ""]
    )
    resolved_cursor = vendor.resolve(cursor_args, with_judge=True)
    check("resolve cursor vendor", resolved_cursor.vendor == "cursor")
    check("resolve deprecated bin alias", resolved_cursor.bin == "custom-agent")
    check("resolve empty worker model inherits", resolved_cursor.worker_model == "")
    check("resolve cursor default judge model", resolved_cursor.judge_model == "auto")

    cmd = vendor.build_print_cmd(
        vendor="claude",
        bin="claude",
        model="",
        prompt="hello",
    )
    check(
        "claude cmd without model",
        cmd == ["claude", "-p", "--permission-mode", "bypassPermissions", "hello"],
    )

    cmd = vendor.build_print_cmd(
        vendor="claude",
        bin="claude",
        model="sonnet",
        prompt="hello",
    )
    check(
        "claude cmd with model",
        cmd == [
            "claude",
            "-p",
            "--permission-mode",
            "bypassPermissions",
            "--model",
            "sonnet",
            "hello",
        ],
    )

    cmd = vendor.build_print_cmd(
        vendor="claude",
        bin="claude",
        model="sonnet",
        prompt="hello",
        extra_args=["--disallowedTools", "Edit"],
        prompt_before_flags=True,
    )
    check(
        "claude prompt-before-flags shape",
        cmd == [
            "claude",
            "-p",
            "hello",
            "--permission-mode",
            "bypassPermissions",
            "--model",
            "sonnet",
            "--disallowedTools",
            "Edit",
        ],
    )

    cmd = vendor.build_print_cmd(
        vendor="cursor",
        bin="agent",
        model="auto",
        workspace="/tmp/workspace",
        prompt="hello",
    )
    check(
        "cursor cmd with workspace",
        cmd == [
            "agent",
            "-p",
            "--trust",
            "--force",
            "--sandbox",
            "disabled",
            "--workspace",
            "/tmp/workspace",
            "--model",
            "auto",
            "--output-format",
            "text",
            "hello",
        ],
    )
    check(
        "cursor print cmd trusts the workspace without prompting",
        "--trust" in cmd,
    )

    # --- sessions -----------------------------------------------------------
    claude_first = vendor.build_print_cmd(
        vendor="claude",
        bin="claude",
        model="sonnet",
        prompt="hello",
        output_format="stream-json",
        session_id="sess-1",
    )
    check(
        "claude first turn carries --session-id",
        "--session-id" in claude_first
        and claude_first[claude_first.index("--session-id") + 1] == "sess-1"
        and "--resume" not in claude_first,
    )
    claude_resumed = vendor.build_print_cmd(
        vendor="claude",
        bin="claude",
        model="sonnet",
        prompt="hello",
        output_format="stream-json",
        resume="sess-1",
    )
    check(
        "claude resumed turn carries --resume with the same id",
        "--resume" in claude_resumed
        and claude_resumed[claude_resumed.index("--resume") + 1] == "sess-1"
        and "--session-id" not in claude_resumed,
    )
    cursor_first = vendor.build_print_cmd(
        vendor="cursor",
        bin="agent",
        model="auto",
        prompt="hello",
        output_format="stream-json",
    )
    check(
        "cursor first turn carries no session flag",
        "--session-id" not in cursor_first and "--resume" not in cursor_first,
    )
    cursor_resumed = vendor.build_print_cmd(
        vendor="cursor",
        bin="agent",
        model="auto",
        prompt="hello",
        output_format="stream-json",
        resume="cursor-sess",
    )
    check(
        "cursor resumed turn carries --resume with the stream id",
        "--resume" in cursor_resumed
        and cursor_resumed[cursor_resumed.index("--resume") + 1] == "cursor-sess"
        and "--session-id" not in cursor_resumed,
    )
    claude_stream = vendor.build_print_cmd(
        vendor="claude",
        bin="claude",
        model="",
        prompt="hello",
        output_format="stream-json",
    )
    check(
        "claude unchanged command when no session is passed",
        claude_stream
        == [
            "claude", "-p", "--permission-mode", "bypassPermissions",
            "--output-format", "stream-json", "--verbose", "hello",
        ],
    )
    cursor_stream = vendor.build_print_cmd(
        vendor="cursor",
        bin="agent",
        model="auto",
        prompt="hello",
        output_format="stream-json",
    )
    check(
        "cursor unchanged command when no session is passed",
        cursor_stream
        == [
            "agent", "-p", "--trust", "--force", "--sandbox", "disabled",
            "--model", "auto", "--output-format", "stream-json", "hello",
        ],
    )

    # --- stream-mode worker command ----------------------------------------
    claude_stream_cmd = vendor.build_stream_cmd(
        vendor="claude", bin="claude", model="", query="hello",
    )
    check(
        "claude stream argv without model",
        claude_stream_cmd
        == [
            "claude", "-p", "hello", "--output-format", "stream-json",
            "--verbose", "--include-partial-messages",
        ],
    )
    claude_stream_cmd = vendor.build_stream_cmd(
        vendor="claude", bin="claude", model="sonnet", query="hello",
    )
    check(
        "claude stream argv with model",
        claude_stream_cmd
        == [
            "claude", "-p", "hello", "--output-format", "stream-json",
            "--verbose", "--include-partial-messages", "--model", "sonnet",
        ],
    )
    cursor_stream_cmd = vendor.build_stream_cmd(
        vendor="cursor", bin="agent", model="", query="hello",
        workspace="/tmp/w",
    )
    check(
        "cursor stream argv without model",
        cursor_stream_cmd
        == [
            "agent", "-p", "--output-format", "stream-json", "--trust",
            "--workspace", "/tmp/w", "hello",
        ],
    )
    cursor_stream_cmd = vendor.build_stream_cmd(
        vendor="cursor", bin="agent", model="auto", query="hello",
        workspace="/tmp/w",
    )
    check(
        "cursor stream argv with model",
        cursor_stream_cmd
        == [
            "agent", "-p", "--output-format", "stream-json", "--trust",
            "--workspace", "/tmp/w", "--model", "auto", "hello",
        ],
    )
    # --- effort -------------------------------------------------------------
    effort_parser = argparse.ArgumentParser(add_help=False)
    vendor.add_vendor_arguments(effort_parser, with_judge=True)
    no_judge_parser = argparse.ArgumentParser(add_help=False)
    vendor.add_vendor_arguments(no_judge_parser)
    no_judge = vendor.resolve(no_judge_parser.parse_args(["--vendor", "claude"]))
    check("resolve without a judge leaves the judge effort unset",
          no_judge.judge_effort is None and no_judge.worker_effort == "high")
    claude_default = vendor.resolve(
        effort_parser.parse_args(["--vendor", "claude"]), with_judge=True
    )
    claude_print = vendor.build_print_cmd(
        vendor="claude", bin="claude", model=claude_default.worker_model,
        effort=claude_default.worker_effort, prompt="hello",
        output_format="stream-json",
    )
    check(
        "claude print command carries --model opus then --effort high",
        claude_print[claude_print.index("--model"):claude_print.index("--model") + 4]
        == ["--model", "opus", "--effort", "high"],
    )
    claude_stream = vendor.build_stream_cmd(
        vendor="claude", bin="claude", model=claude_default.worker_model,
        effort=claude_default.worker_effort, query="hello",
    )
    check(
        "claude stream command carries --model opus then --effort high",
        claude_stream[-4:] == ["--model", "opus", "--effort", "high"],
    )
    judge_cmd = vendor.build_print_cmd(
        vendor="claude", bin="claude", model=claude_default.judge_model,
        effort=claude_default.judge_effort, prompt="hello",
    )
    check(
        "claude judge command carries --model opus and --effort xhigh",
        judge_cmd[judge_cmd.index("--model") + 1] == "opus"
        and judge_cmd[judge_cmd.index("--effort") + 1] == "xhigh",
    )
    overridden = vendor.resolve(
        effort_parser.parse_args(
            ["--vendor", "claude", "--effort", "medium", "--judge-effort", "low"]
        ),
        with_judge=True,
    )
    check("--effort overrides the claude worker effort",
          overridden.worker_effort == "medium")
    check("--judge-effort overrides the claude judge effort",
          overridden.judge_effort == "low")
    dropped = vendor.resolve(
        effort_parser.parse_args(
            ["--vendor", "claude", "--effort", "", "--judge-effort", ""]
        ),
        with_judge=True,
    )
    check("--effort '' resolves to the empty effort", dropped.worker_effort == "")
    check("--judge-effort '' resolves to the empty effort",
          dropped.judge_effort == "")
    dropped_print = vendor.build_print_cmd(
        vendor="claude", bin="claude", model=dropped.worker_model,
        effort=dropped.worker_effort, prompt="hello",
    )
    dropped_stream = vendor.build_stream_cmd(
        vendor="claude", bin="claude", model=dropped.worker_model,
        effort=dropped.worker_effort, query="hello",
    )
    check("--effort '' drops the flag from the claude print command",
          "--effort" not in dropped_print and "opus" in dropped_print)
    check("--effort '' drops the flag from the claude stream command",
          "--effort" not in dropped_stream and "opus" in dropped_stream)
    check("a print command built without effort carries no --effort",
          "--effort" not in vendor.build_print_cmd(
              vendor="claude", bin="claude", model="opus", prompt="hello"))
    cursor_default = vendor.resolve(
        effort_parser.parse_args(["--vendor", "cursor"]), with_judge=True
    )
    cursor_print = vendor.build_print_cmd(
        vendor="cursor", bin="agent", model=cursor_default.worker_model,
        effort=cursor_default.worker_effort, prompt="hello",
    )
    cursor_stream = vendor.build_stream_cmd(
        vendor="cursor", bin="agent", model=cursor_default.worker_model,
        effort=cursor_default.worker_effort, query="hello", workspace="/tmp/w",
    )
    check("a cursor print command carries no --effort", "--effort" not in cursor_print)
    check("a cursor stream command carries no --effort",
          "--effort" not in cursor_stream)
    check_exit(
        "an explicit --effort on cursor stops naming Claude",
        lambda: vendor.resolve(
            effort_parser.parse_args(["--vendor", "cursor", "--effort", "high"]),
            with_judge=True,
        ),
        "only Claude has an effort control",
    )
    check_exit(
        "an explicit --judge-effort on cursor stops naming Claude",
        lambda: vendor.resolve(
            effort_parser.parse_args(["--vendor", "cursor", "--judge-effort", "max"]),
            with_judge=True,
        ),
        "only Claude has an effort control",
    )
    for label, argv in (
        ("an unlisted --effort level stops the parser with exit status 2",
         ["--vendor", "claude", "--effort", "hgih"]),
        ("an unlisted --judge-effort level stops the parser with exit status 2",
         ["--vendor", "claude", "--judge-effort", "XHIGH"]),
    ):
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                effort_parser.parse_args(argv)
        except SystemExit as err:
            check(label, err.code == 2)
        else:
            check(label, False)
    cursor_empty = vendor.resolve(
        effort_parser.parse_args(["--vendor", "cursor", "--effort", ""]),
        with_judge=True,
    )
    check("--effort '' on cursor resolves without an error",
          cursor_empty.worker_effort == "")
    try:
        vendor.build_print_cmd(
            vendor="cursor", bin="agent", model="auto", effort="high",
            prompt="hello",
        )
        refused = False
    except ValueError as err:
        refused = "only Claude" in str(err)
    check("the cursor builder refuses a non-empty effort", refused)
    # A host CLAUDE_CODE_EFFORT_LEVEL would override --effort in the worker,
    # so the Claude worker env drops it. The token is preset so the env
    # builder skips its keychain lookup.
    saved_env = {
        key: os.environ.get(key)
        for key in ("CLAUDE_CODE_EFFORT_LEVEL", "CLAUDE_CODE_OAUTH_TOKEN")
    }
    try:
        os.environ["CLAUDE_CODE_EFFORT_LEVEL"] = "low"
        os.environ["CLAUDE_CODE_OAUTH_TOKEN"] = "test-token"
        check("the claude worker env drops a host CLAUDE_CODE_EFFORT_LEVEL",
              "CLAUDE_CODE_EFFORT_LEVEL" not in vendor.worker_env("claude"))
    finally:
        for key, value in saved_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value

    for name, argv in (
        ("claude", vendor.build_stream_cmd(
            vendor="claude", bin="claude", model="sonnet", query="hello")),
        ("cursor", vendor.build_stream_cmd(
            vendor="cursor", bin="agent", model="auto", query="hello",
            workspace="/tmp/w")),
    ):
        check(
            f"{name} stream argv keeps the default permission mode",
            not any(
                flag in argv
                for flag in ("--permission-mode", "--force", "--yolo")
            ),
        )

    # --- user-level skill roots --------------------------------------------
    old_home = os.environ.get("HOME")
    try:
        with tempfile.TemporaryDirectory() as home:
            os.environ["HOME"] = home
            claude_roots = vendor.skill_roots("claude")
            check(
                "claude skill roots are the native root alone",
                claude_roots == [pathlib.Path(home) / ".claude" / "skills"],
            )
            cursor_roots = vendor.skill_roots("cursor")
            check(
                "cursor skill roots put the native root first",
                cursor_roots[0] == pathlib.Path(home) / ".cursor" / "skills",
            )
            check(
                "cursor skill roots carry the compatibility roots",
                cursor_roots[1:]
                == [
                    pathlib.Path(home) / root / "skills"
                    for root in (".agents", ".claude", ".codex", ".grok")
                ],
            )
            deepseek_roots = vendor.skill_roots("deepseek")
            check(
                "deepseek skill roots are the native opencode root alone",
                deepseek_roots
                == [pathlib.Path(home) / ".config" / "opencode" / "skills"],
            )
    finally:
        if old_home is None:
            os.environ.pop("HOME", None)
        else:
            os.environ["HOME"] = old_home

    # --- withholding --------------------------------------------------------
    for tool_class, names in (
        ("shell", ["Bash"]),
        ("write", ["Edit", "Write", "NotebookEdit"]),
    ):
        plan = vendor.withheld_tool_plan("claude", [tool_class])
        check(
            f"claude withholds {tool_class} by flag",
            list(plan.extra_args) == ["--disallowedTools", *names]
            and plan.withheld_by == {tool_class: "cli-flag"}
            and plan.declared == ()
            and plan.deny_entries == (),
        )
    for tool_class, entry in (("shell", "Shell(*)"), ("write", "Write(**)")):
        plan = vendor.withheld_tool_plan("cursor", [tool_class])
        check(
            f"cursor withholds {tool_class} by config",
            plan.extra_args == ()
            and plan.deny_entries == (entry,)
            and plan.withheld_by == {tool_class: "cli-config"}
            and plan.declared == (),
        )
    for vendor_name in ("claude", "cursor"):
        plan = vendor.withheld_tool_plan(vendor_name, ["spawn"])
        check(
            f"{vendor_name} declares spawn absent",
            plan.extra_args == ()
            and plan.deny_entries == ()
            and plan.declared == ("spawn",)
            and plan.withheld_by == {"spawn": "declared-absence"},
        )
    try:
        vendor.withheld_tool_plan("claude", ["Task"])
        rejected = False
    except ValueError as err:
        rejected = "unknown withheld tool class" in str(err)
    check("a value outside the class set is rejected", rejected)
    with tempfile.TemporaryDirectory() as td:
        workdir = pathlib.Path(td)
        written = vendor.write_cursor_deny_entries(workdir, ["Shell(*)", "Write(**)"])
        data = json.loads(written.read_text())
        check(
            "cursor deny entries land in the project config",
            written == workdir / ".cursor" / "cli.json"
            and data == {
                "permissions": {"allow": [], "deny": ["Shell(*)", "Write(**)"]}
            },
        )
        vendor.write_cursor_deny_entries(workdir, ["Shell(*)"])
        check(
            "cursor deny entries merge without duplicates",
            json.loads(written.read_text())["permissions"]["deny"]
            == ["Shell(*)", "Write(**)"],
        )
    check(
        "tool classes map from both vendor names",
        vendor.classify_tool("claude", "Bash") == "shell"
        and vendor.classify_tool("claude", "Task") == "spawn"
        and vendor.classify_tool("claude", "Edit") == "write"
        and vendor.classify_tool("cursor", "shellToolCall") == "shell"
        and vendor.classify_tool("cursor", "taskToolCall") == "spawn"
        and vendor.classify_tool("cursor", "editToolCall") == "write"
        and vendor.classify_tool("cursor", "readToolCall") == "other",
    )
    for tool_class, action in (
        ("shell", "shell"),
        ("write", "edit"),
        ("spawn", "subagent"),
    ):
        plan = vendor.withheld_tool_plan("deepseek", [tool_class])
        check(
            f"deepseek withholds {tool_class} by opencode permission rule",
            plan.extra_args == ()
            and plan.deny_entries == ()
            and plan.declared == ()
            and list(plan.opencode_denies)
            == [{"action": action, "resource": "*", "effect": "deny"}]
            and plan.withheld_by == {tool_class: "cli-config"},
        )
        detail = vendor.withheld_detail(plan)
        check(
            f"deepseek withheld detail names the mechanism and rule for {tool_class}",
            detail[tool_class]
            == f"cli-config:{action}(*):deny",
        )
    check(
        "deepseek tool classes map from opencode tool names",
        vendor.classify_tool("deepseek", "shell") == "shell"
        and vendor.classify_tool("deepseek", "edit") == "write"
        and vendor.classify_tool("deepseek", "write") == "write"
        and vendor.classify_tool("deepseek", "patch") == "write"
        and vendor.classify_tool("deepseek", "subagent") == "spawn"
        and vendor.classify_tool("deepseek", "task") == "spawn"
        and vendor.classify_tool("deepseek", "read") == "other",
    )

    # Test Integrity: superseded behaviour. The **Vendor parity** decision
    # recorded in tasks/archive/tests_trigger-evals-cursor-vendor.md removed the
    # Cursor refusal this check used to pin, so it now proves the opposite:
    # Cursor reaches trigger_evals.
    vendor.require_vendor_allowed("cursor", "trigger_evals")
    check("cursor reaches trigger_evals", True)
    vendor.require_vendor_allowed("claude", "trigger_evals")
    check("claude reaches trigger_evals", True)
    vendor.require_vendor_allowed("deepseek", "trigger_evals")
    check("deepseek reaches trigger_evals", True)
    check_exit(
        "cursor still blocks deployment_styles",
        lambda: vendor.require_vendor_allowed("cursor", "deployment_styles"),
        "does not support `--vendor cursor`",
    )
    check_exit(
        "cursor blocks natural_language",
        lambda: vendor.require_vendor_allowed("cursor", "natural_language"),
        "does not support `--vendor cursor`",
    )
    check_exit(
        "deepseek blocks natural_language naming the vendor and reason",
        lambda: vendor.require_vendor_allowed("deepseek", "natural_language"),
        "does not support `--vendor deepseek`: this harness exercises Claude "
        "output-style selection",
    )
    check(
        "an ordinary harness defaults to deepseek",
        vendor.default_vendor("task") == "deepseek",
    )
    check("no harness id defaults to deepseek", vendor.default_vendor() == "deepseek")
    check(
        "natural_language defaults to claude",
        vendor.default_vendor("natural_language") == "claude",
    )
    natural_language = argparse.ArgumentParser(add_help=False)
    vendor.add_vendor_arguments(natural_language, harness_id="natural_language")
    check(
        "natural_language defaults to claude without --vendor",
        natural_language.parse_args([]).vendor == "claude",
    )
    check(
        "natural_language still parses an explicit cursor for the gate to reject",
        natural_language.parse_args(["--vendor", "cursor"]).vendor == "cursor",
    )
    check(
        "natural_language still parses an explicit deepseek for the gate to reject",
        natural_language.parse_args(["--vendor", "deepseek"]).vendor == "deepseek",
    )
    # Test Integrity: superseded behaviour. The **Vendor parity** decision
    # moved trigger_evals off the Claude-only default, and the DeepSeek vendor
    # layer moved the shared default off Cursor, so the trigger parser now
    # defaults to deepseek without --vendor.
    trigger_parser = argparse.ArgumentParser(add_help=False)
    vendor.add_vendor_arguments(trigger_parser, harness_id="trigger_evals")
    check(
        "trigger_evals defaults to deepseek without --vendor",
        trigger_parser.parse_args([]).vendor == "deepseek",
    )

    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        skill = make_skill(root)
        agent = make_agent(root)

        staged_cursor = vendor.stage_skill_tree(
            root / "sandbox-cursor",
            skill,
            "cursor",
            agent_files=[agent],
        )
        check(
            "cursor stages skill path",
            staged_cursor == root / "sandbox-cursor" / ".cursor" / "skills"
            / "demo_skill" / "SKILL.md",
        )
        check("cursor staged skill exists", staged_cursor.is_file())
        check(
            "cursor staged script exists",
            (staged_cursor.parent / "scripts" / "helper.sh").is_file(),
        )
        check(
            "cursor staged agent exists",
            (root / "sandbox-cursor" / ".cursor" / "agents" / "auto_demo.md").is_file(),
        )

        staged_claude = vendor.stage_skill_tree(root / "sandbox-claude", skill, "claude")
        check(
            "claude stages skill path",
            staged_claude == root / "sandbox-claude" / ".claude" / "skills"
            / "demo_skill" / "SKILL.md",
        )
        check("claude staged skill exists", staged_claude.is_file())

        prefixed = root / "agents" / "auto_prefixed.md"
        prefixed.write_text(
            "---\n"
            "name: auto_prefixed\n"
            "description: base\n"
            "CLAUDE_model: sonnet\n"
            "CURSOR_model: auto\n"
            "CODEX_model: gpt\n"
            "CODEX_tools:\n"
            "  - Read\n"
            "  - Grep\n"
            "---\n"
            "body line\n"
        )
        expected = {
            "claude": (
                "---\nname: auto_prefixed\ndescription: base\n"
                "model: sonnet\n---\nbody line\n"
            ),
            "cursor": (
                "---\nname: auto_prefixed\ndescription: base\n"
                "model: auto\n---\nbody line\n"
            ),
        }
        for vendor_name in ("claude", "cursor"):
            direct = vendor.stage_agents(
                root / f"direct-{vendor_name}", vendor_name, [prefixed]
            )
            check(
                f"{vendor_name} stage_agents renders the worker's own key",
                len(direct) == 1
                and direct[0].read_text() == expected[vendor_name],
            )
            check(
                f"{vendor_name} stage_agents drops a prefixed multi-line block",
                len(direct) == 1
                and "CODEX_tools" not in direct[0].read_text()
                and "- Read" not in direct[0].read_text()
                and "- Grep" not in direct[0].read_text(),
            )
            via_skill = vendor.stage_skill_tree(
                root / f"tree-{vendor_name}", skill, vendor_name,
                agent_files=[prefixed],
            )
            staged_agent = (
                root / f"tree-{vendor_name}" / f".{vendor_name}" / "agents"
                / "auto_prefixed.md"
            )
            check(
                f"{vendor_name} stage_skill_tree renders the worker's own key",
                via_skill.is_file()
                and staged_agent.read_text() == expected[vendor_name],
            )

    # --- deepseek provider config and validation ----------------------------
    check_exit(
        "deepseek config helper exits naming missing EVAL_DEEPSEEK_BASE_URL",
        lambda: vendor.deepseek_config_document(),
        "EVAL_DEEPSEEK_BASE_URL",
    )
    with env_vars(EVAL_DEEPSEEK_BASE_URL="https://gateway.example.invalid/v1"):
        check_exit(
            "deepseek config helper exits naming missing EVAL_DEEPSEEK_API_KEY",
            lambda: vendor.deepseek_config_document(),
            "EVAL_DEEPSEEK_API_KEY",
        )
        check_exit(
            "deepseek preflight exits naming missing EVAL_DEEPSEEK_API_KEY",
            lambda: vendor.preflight_auth("deepseek", "opencode"),
            "EVAL_DEEPSEEK_API_KEY",
        )
    with env_vars(EVAL_DEEPSEEK_API_KEY="test-placeholder-key"):
        check_exit(
            "deepseek config helper exits naming missing EVAL_DEEPSEEK_BASE_URL",
            lambda: vendor.deepseek_config_document(),
            "EVAL_DEEPSEEK_BASE_URL",
        )

    ds_parser = argparse.ArgumentParser(add_help=False)
    vendor.add_vendor_arguments(ds_parser, with_judge=True)
    with env_vars(
        EVAL_DEEPSEEK_BASE_URL="https://gateway.example.invalid/v1",
        EVAL_DEEPSEEK_API_KEY="sk-test-secret-value-123",
        EVAL_DEEPSEEK_MODEL="custom-model",
        EVAL_DEEPSEEK_CONTEXT_LIMIT="200000",
        EVAL_DEEPSEEK_OUTPUT_LIMIT="16000",
        EVAL_DEEPSEEK_REASONING="0",
    ):
        doc = vendor.deepseek_config_document()
        provider = doc["providers"]["deepseek"]
        model_doc = provider["models"]["custom-model"]
        check(
            "deepseek config carries provider id, package, and base URL",
            provider["package"] == "aisdk:@ai-sdk/openai-compatible"
            and provider["settings"]["baseURL"]
            == "https://gateway.example.invalid/v1",
        )
        check(
            "deepseek config references the key by env name only",
            provider["settings"]["apiKey"] == "{env:EVAL_DEEPSEEK_API_KEY}"
            and "sk-test-secret-value-123" not in json.dumps(doc),
        )
        check(
            "deepseek config carries model metadata from the environment",
            model_doc["name"] == "custom-model"
            and model_doc["limit"] == {"context": 200000, "output": 16000}
            and model_doc["capabilities"]["reasoning"]["supported"] is False
            and doc["model"] == "deepseek/custom-model"
            and doc["experimental"]["disable_models_fetch"] is True,
        )
        check(
            "deepseek config helper applies a model argument",
            vendor.deepseek_config_document(model="override")["model"]
            == "deepseek/override"
            and vendor.deepseek_config_document(model="other/model")["model"]
            == "other/model",
        )
        resolved_a = vendor.resolve(
            ds_parser.parse_args(["--vendor", "deepseek"]), with_judge=True
        )
        identity_a = json.loads(resolved_a.provider_identity)
        check(
            "deepseek resolved provider identity carries env components",
            isinstance(resolved_a.provider_identity, str)
            and identity_a
            == {
                "vendor": "deepseek",
                "provider": "deepseek",
                "base_url": "https://gateway.example.invalid/v1",
                "model": "deepseek/custom-model",
                "context_limit": 200000,
                "output_limit": 16000,
                "reasoning": False,
            }
            and resolved_a.provider_identity
            == json.dumps(
                identity_a, sort_keys=True, separators=(",", ":")
            )
            and resolved_a.worker_model == "deepseek/custom-model"
            and resolved_a.judge_model == "deepseek/custom-model"
            and resolved_a.config.bin == "opencode"
            and resolved_a.config.label == "opencode run"
            and resolved_a.worker_effort == ""
            and resolved_a.judge_effort == "",
        )
        check(
            "deepseek config() tracks the current environment between calls",
            vendor.config("deepseek").worker_model == "deepseek/custom-model",
        )
        with env_vars(EVAL_DEEPSEEK_BASE_URL="https://other.example.invalid/v2"):
            resolved_b = vendor.resolve(
                ds_parser.parse_args(["--vendor", "deepseek"]), with_judge=True
            )
            check(
                "deepseek provider identity changes with the base URL",
                resolved_b.provider_identity != resolved_a.provider_identity
                and json.loads(resolved_b.provider_identity)["base_url"]
                == "https://other.example.invalid/v2",
            )
        with env_vars(EVAL_DEEPSEEK_MODEL="other-model"):
            resolved_c = vendor.resolve(
                ds_parser.parse_args(["--vendor", "deepseek"]), with_judge=True
            )
            check(
                "deepseek provider identity changes with the model",
                resolved_c.provider_identity != resolved_a.provider_identity
                and resolved_c.worker_model == "deepseek/other-model"
                and json.loads(resolved_c.provider_identity)["model"]
                == "deepseek/other-model",
            )
        resolved_override = vendor.resolve(
            ds_parser.parse_args(
                [
                    "--vendor",
                    "deepseek",
                    "--model",
                    "bare-model",
                    "--judge-model",
                    "judge/model",
                ]
            ),
            with_judge=True,
        )
        check(
            "deepseek --model prefixes a bare id and judge override is a reference",
            resolved_override.worker_model == "deepseek/bare-model"
            and resolved_override.judge_model == "judge/model",
        )
        resolved_judge_default = vendor.resolve(
            ds_parser.parse_args(
                ["--vendor", "deepseek", "--model", "bare-model"]
            ),
            with_judge=True,
        )
        check(
            "deepseek judge defaults to the resolved worker model",
            resolved_judge_default.judge_model == "deepseek/bare-model",
        )
        resolved_empty = vendor.resolve(
            ds_parser.parse_args(
                ["--vendor", "deepseek", "--model", "", "--judge-model", ""]
            ),
            with_judge=True,
        )
        check(
            "deepseek empty model overrides stay empty",
            resolved_empty.worker_model == ""
            and resolved_empty.judge_model == "",
        )
        resolved_slash = vendor.resolve(
            ds_parser.parse_args(
                ["--vendor", "deepseek", "--model", "provider/model"]
            ),
            with_judge=True,
        )
        check(
            "deepseek --model containing a slash passes as the reference",
            resolved_slash.worker_model == "provider/model",
        )

    with env_vars(
        EVAL_DEEPSEEK_BASE_URL="https://gateway.example.invalid/v1",
        EVAL_DEEPSEEK_API_KEY="sk-test-secret-value-123",
    ):
        default_doc = vendor.deepseek_config_document()
        default_model = default_doc["providers"]["deepseek"]["models"][
            "deepseek-v41-flash-high"
        ]
        check(
            "deepseek config defaults model, limits, and reasoning",
            default_doc["model"] == "deepseek/deepseek-v41-flash-high"
            and default_model["limit"] == {"context": 1000000, "output": 32000}
            and default_model["capabilities"]["reasoning"]["supported"] is True,
        )

    claude_identity = json.loads(resolved_claude.provider_identity)
    check(
        "claude provider identity is canonical vendor/model/effort JSON",
        claude_identity
        == {"vendor": "claude", "model": "opus", "effort": "high"}
        and resolved_claude.provider_identity
        == json.dumps(
            claude_identity, sort_keys=True, separators=(",", ":")
        ),
    )
    cursor_identity_resolved = vendor.resolve(
        parser.parse_args(["--vendor", "cursor"]), with_judge=True
    )
    cursor_identity = json.loads(cursor_identity_resolved.provider_identity)
    check(
        "cursor provider identity is canonical vendor/model/effort JSON",
        cursor_identity
        == {"vendor": "cursor", "model": "auto", "effort": ""}
        and cursor_identity_resolved.provider_identity
        == json.dumps(
            cursor_identity, sort_keys=True, separators=(",", ":")
        ),
    )

    # --- deepseek command shapes and effort refusal -------------------------
    ds_print_no_fmt = vendor.build_print_cmd(
        vendor="deepseek", bin="opencode", model="", prompt="hello"
    )
    check(
        "deepseek print without output_format carries no --format pair",
        ds_print_no_fmt == ["opencode", "run", "--standalone", "--auto", "hello"],
    )
    ds_print_json = vendor.build_print_cmd(
        vendor="deepseek",
        bin="opencode",
        model="deepseek/foo",
        prompt="hello",
        output_format="json",
    )
    check(
        "deepseek print json argv carries --format json and --model",
        ds_print_json
        == [
            "opencode",
            "run",
            "--standalone",
            "--auto",
            "--format",
            "json",
            "--model",
            "deepseek/foo",
            "hello",
        ],
    )
    ds_print_bare = vendor.build_print_cmd(
        vendor="deepseek", bin="opencode", model="foo", prompt="hello"
    )
    check(
        "deepseek print bare model is prefixed with deepseek/",
        ds_print_bare
        == [
            "opencode",
            "run",
            "--standalone",
            "--auto",
            "--model",
            "deepseek/foo",
            "hello",
        ],
    )
    ds_print_session = vendor.build_print_cmd(
        vendor="deepseek",
        bin="opencode",
        model="",
        prompt="hello",
        session_id="s1",
        extra_args=["--agent", "x"],
        workspace="/tmp/w",
        prompt_before_flags=True,
    )
    check(
        "deepseek print maps session and ignores workspace/prompt-before-flags",
        ds_print_session
        == [
            "opencode",
            "run",
            "--standalone",
            "--auto",
            "--session",
            "s1",
            "--agent",
            "x",
            "hello",
        ],
    )
    ds_print_resume = vendor.build_print_cmd(
        vendor="deepseek", bin="opencode", model="", prompt="hello", resume="s2"
    )
    check(
        "deepseek print maps resume to --session",
        "--session" in ds_print_resume
        and ds_print_resume[ds_print_resume.index("--session") + 1] == "s2",
    )
    try:
        vendor.build_print_cmd(
            vendor="deepseek",
            bin="opencode",
            model="",
            prompt="hello",
            session_id="a",
            resume="b",
        )
        both_refused = False
    except ValueError as err:
        both_refused = "either session_id or resume" in str(err)
    check("deepseek print refuses both session_id and resume", both_refused)
    ds_stream_empty = vendor.build_stream_cmd(
        vendor="deepseek", bin="opencode", model="", query="hello"
    )
    check(
        "deepseek stream empty-model argv omits --model and --auto",
        ds_stream_empty
        == ["opencode", "run", "--standalone", "--format", "json", "hello"],
    )
    ds_stream_model = vendor.build_stream_cmd(
        vendor="deepseek",
        bin="opencode",
        model="deepseek/foo",
        query="hello",
        workspace="/tmp/w",
    )
    check(
        "deepseek stream argv carries model and ignores workspace",
        ds_stream_model
        == [
            "opencode",
            "run",
            "--standalone",
            "--format",
            "json",
            "--model",
            "deepseek/foo",
            "hello",
        ],
    )
    check_exit(
        "deepseek --effort stops naming Claude",
        lambda: vendor.resolve(
            ds_parser.parse_args(
                ["--vendor", "deepseek", "--effort", "high"]
            ),
            with_judge=True,
        ),
        "only Claude has an effort control",
    )
    check_exit(
        "deepseek --judge-effort stops naming Claude",
        lambda: vendor.resolve(
            ds_parser.parse_args(
                ["--vendor", "deepseek", "--judge-effort", "max"]
            ),
            with_judge=True,
        ),
        "only Claude has an effort control",
    )
    try:
        vendor.build_print_cmd(
            vendor="deepseek",
            bin="opencode",
            model="",
            prompt="hello",
            effort="high",
        )
        ds_effort_refused = False
    except ValueError as err:
        ds_effort_refused = "only Claude" in str(err)
    check("deepseek print builder refuses non-empty effort naming Claude", ds_effort_refused)

    # --- deepseek worker environment ----------------------------------------
    opencode_test_keys = (
        "OPENCODE",
        "OPENCODE_SESSION_ID",
        "OPENCODE_CONFIG",
        "OPENCODE_SERVER",
        "OPENCODE_DB",
        "OPENCODE_CLIENT",
        "OPENCODE_TERMINAL",
        "OPENCODE_DISABLE_CLAUDE_CODE_SKILLS",
        "OPENCODE_TEST_CUSTOM",
    )
    with env_vars(
        **{key: "host-value" for key in opencode_test_keys},
        EVAL_DEEPSEEK_BASE_URL="https://gateway.example.invalid/v1",
        EVAL_DEEPSEEK_API_KEY="sk-test-secret-value-123",
        EVAL_DEEPSEEK_MODEL="test-model",
    ):
        ds_env = vendor.worker_env("deepseek")
        inherited = {
            key
            for key in ds_env
            if (key == "OPENCODE" or key.startswith("OPENCODE_"))
            and key
            not in (
                "OPENCODE_DISABLE_AUTOUPDATE",
                "OPENCODE_DISABLE_CLAUDE_CODE",
                "OPENCODE_DISABLE_MODELS_FETCH",
            )
        }
        check(
            "deepseek worker env strips every inherited OPENCODE/OPENCODE_* key",
            not inherited and all(key not in ds_env for key in opencode_test_keys),
        )
        check(
            "deepseek worker env sets the three disable flags",
            ds_env.get("OPENCODE_DISABLE_AUTOUPDATE") == "1"
            and ds_env.get("OPENCODE_DISABLE_CLAUDE_CODE") == "1"
            and ds_env.get("OPENCODE_DISABLE_MODELS_FETCH") == "1",
        )
        check(
            "deepseek worker env keeps EVAL_DEEPSEEK_* and PATH",
            ds_env.get("EVAL_DEEPSEEK_BASE_URL")
            == "https://gateway.example.invalid/v1"
            and ds_env.get("EVAL_DEEPSEEK_API_KEY")
            == "sk-test-secret-value-123"
            and ds_env.get("EVAL_DEEPSEEK_MODEL") == "test-model"
            and ds_env.get("PATH") == os.environ.get("PATH"),
        )
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            with env_vars(PWD="/host/pwd", OLDPWD="/host/old"):
                judge_env = vendor.judge_env(
                    "deepseek", root, model="custom-model"
                )
            config_path = root / ".opencode" / "opencode.json"
            judge_config = (
                json.loads(config_path.read_text()) if config_path.is_file() else {}
            )
            providers = judge_config.get("providers", {})
            check(
                "deepseek judge env writes the generated provider config",
                isinstance(providers, dict)
                and providers.get("deepseek", {})
                .get("settings", {})
                .get("baseURL")
                == "https://gateway.example.invalid/v1"
                and providers.get("deepseek", {})
                .get("settings", {})
                .get("apiKey")
                == "{env:EVAL_DEEPSEEK_API_KEY}"
                and judge_config.get("model") == "deepseek/custom-model",
            )
            check(
                "deepseek judge env pins HOME and XDG under the sandbox root",
                judge_env.get("HOME") == str(root)
                and judge_env.get("XDG_CONFIG_HOME") == str(root / ".config")
                and judge_env.get("XDG_DATA_HOME")
                == str(root / ".local" / "share")
                and judge_env.get("XDG_CACHE_HOME") == str(root / ".cache")
                and judge_env.get("XDG_STATE_HOME")
                == str(root / ".local" / "state"),
            )
            check(
                "deepseek judge env points PWD at the sandbox root and drops OLDPWD",
                judge_env.get("PWD") == str(root)
                and "OLDPWD" not in judge_env,
            )
            with tempfile.TemporaryDirectory() as td2:
                other_root = pathlib.Path(td2)
                cursor_judge_env = vendor.judge_env("cursor", other_root)
                check(
                    "non-deepseek judge env keeps the host HOME and writes no config",
                    cursor_judge_env.get("HOME") == os.environ.get("HOME")
                    and not (other_root / ".opencode").exists(),
                )

    # --- deepseek preflight with a stubbed subprocess -----------------------
    original_run = vendor.subprocess.run
    with env_vars(
        EVAL_DEEPSEEK_BASE_URL="https://gateway.example.invalid/v1",
        EVAL_DEEPSEEK_API_KEY="sk-test-secret-value-123",
        EVAL_DEEPSEEK_MODEL="test-model",
        PWD="/host/pwd",
        OLDPWD="/host/old",
    ):
        captured: dict[str, object] = {}

        def fake_success(cmd, **kwargs):
            captured["cmd"] = cmd
            captured["cwd"] = kwargs.get("cwd")
            captured["env"] = kwargs.get("env")
            captured["timeout"] = kwargs.get("timeout")
            home = pathlib.Path(kwargs["env"]["HOME"])
            captured["home"] = home
            cfg = home / ".config" / "opencode" / "opencode.json"
            captured["config_exists"] = cfg.is_file()
            captured["config"] = json.loads(cfg.read_text()) if cfg.is_file() else {}
            captured["cwd_exists"] = pathlib.Path(kwargs["cwd"]).is_dir()

            class Success:
                returncode = 0
                stdout = (
                    '{"type":"text","sessionID":"sess-probe",'
                    '"part":{"text":"PROBE_OK"}}\n'
                )
                stderr = ""

            return Success()

        vendor.subprocess.run = fake_success
        try:
            vendor.preflight_auth("deepseek", "opencode", "")
        finally:
            vendor.subprocess.run = original_run
        preflight_home = captured["home"]
        preflight_env = captured["env"]
        preflight_cwd = pathlib.Path(captured["cwd"])
        preflight_config = captured["config"]
        check(
            "deepseek preflight writes the provider config before the probe",
            captured["config_exists"]
            and preflight_config.get("providers", {})
            .get("deepseek", {})
            .get("settings", {})
            .get("baseURL")
            == "https://gateway.example.invalid/v1"
            and preflight_config.get("model") == "deepseek/test-model"
            and "sk-test-secret-value-123"
            not in json.dumps(preflight_config),
        )
        check(
            "deepseek preflight passes isolated HOME and XDG env",
            preflight_env.get("HOME") == str(preflight_home)
            and preflight_env.get("XDG_CONFIG_HOME")
            == str(preflight_home / ".config")
            and preflight_env.get("XDG_DATA_HOME")
            == str(preflight_home / ".local" / "share")
            and preflight_env.get("XDG_CACHE_HOME")
            == str(preflight_home / ".cache")
            and preflight_env.get("XDG_STATE_HOME")
            == str(preflight_home / ".local" / "state")
            and preflight_env.get("XDG_RUNTIME_DIR")
            == str(preflight_home / "run")
            and "OPENCODE_SESSION_ID" not in preflight_env,
        )
        check(
            "deepseek preflight pins PWD to the probe cwd and drops OLDPWD",
            preflight_env.get("PWD") == str(preflight_cwd)
            and "OLDPWD" not in preflight_env,
        )
        check(
            "deepseek preflight runs in a cwd under scratch outside checkout",
            captured["cwd_exists"]
            and preflight_home in preflight_cwd.parents
            and REPO_ROOT not in preflight_cwd.parents,
        )
        check(
            "deepseek preflight uses JSON probe argv and a 90-second timeout",
            captured["cmd"]
            == [
                "opencode",
                "run",
                "--standalone",
                "--auto",
                "--format",
                "json",
                "Reply with exactly: PROBE_OK",
            ]
            and captured["timeout"] == 90,
        )
        check(
            "deepseek preflight parses PROBE_OK text event and removes scratch home",
            not preflight_home.exists(),
        )

        captured_fail: dict[str, object] = {}

        def fake_fail(cmd, **kwargs):
            home = pathlib.Path(kwargs["env"]["HOME"])
            captured_fail["home"] = home

            class Failure:
                returncode = 1
                stdout = ""
                stderr = "auth failed with sk-test-secret-value-123 " + "x" * 400

            return Failure()

        vendor.subprocess.run = fake_fail
        try:
            try:
                vendor.preflight_auth("deepseek", "opencode", "")
                failure_message = None
            except SystemExit as err:
                failure_message = str(err)
        finally:
            vendor.subprocess.run = original_run
        message = failure_message or ""
        check(
            "deepseek preflight failure names both required env variables",
            failure_message is not None
            and "EVAL_DEEPSEEK_BASE_URL" in message
            and "EVAL_DEEPSEEK_API_KEY" in message,
        )
        check(
            "deepseek preflight failure redacts the key and truncates the error",
            "sk-test-secret-value-123" not in message
            and "x" * 250 not in message,
        )
        check(
            "deepseek preflight failure removes the scratch home",
            not captured_fail["home"].exists(),
        )

    # --- deepseek config write and deny-merge preservation ------------------
    with env_vars(
        EVAL_DEEPSEEK_BASE_URL="https://gateway.example.invalid/v1",
        EVAL_DEEPSEEK_API_KEY="sk-test-secret-value-123",
        EVAL_DEEPSEEK_MODEL="test-model",
    ):
        with tempfile.TemporaryDirectory() as td:
            cfg_path = pathlib.Path(td) / ".opencode" / "opencode.json"
            cfg_path.parent.mkdir(parents=True)
            existing_permission = {
                "action": "read",
                "resource": "*",
                "effect": "allow",
            }
            cfg_path.write_text(
                json.dumps(
                    {
                        "instructions": ["style.md"],
                        "permissions": [existing_permission],
                        "custom": {"keep": True},
                    }
                )
            )
            vendor.write_deepseek_config(cfg_path, model="deepseek/test-model")
            written = json.loads(cfg_path.read_text())
            check(
                "deepseek config write preserves existing instructions and permissions",
                written.get("instructions") == ["style.md"]
                and existing_permission in written.get("permissions", [])
                and written.get("custom") == {"keep": True}
                and written["providers"]["deepseek"]["settings"]["baseURL"]
                == "https://gateway.example.invalid/v1"
                and written["model"] == "deepseek/test-model",
            )
            deny_rules = [
                {"action": "shell", "resource": "*", "effect": "deny"},
                {"action": "edit", "resource": "*", "effect": "deny"},
            ]
            vendor.merge_opencode_permissions(cfg_path, deny_rules)
            vendor.write_opencode_deny_entries(cfg_path, deny_rules)
            merged = json.loads(cfg_path.read_text())
            check(
                "deny merge keeps existing keys and adds rules without duplicates",
                merged.get("instructions") == ["style.md"]
                and existing_permission in merged["permissions"]
                and merged["permissions"].count(
                    {"action": "shell", "resource": "*", "effect": "deny"}
                )
                == 1
                and merged["permissions"].count(
                    {"action": "edit", "resource": "*", "effect": "deny"}
                )
                == 1
                and merged.get("custom") == {"keep": True},
            )

    # --- deepseek staging and OpenCode agent frontmatter --------------------
    with tempfile.TemporaryDirectory() as td:
        root = pathlib.Path(td)
        skill = make_skill(root)
        readonly_fixture = (
            FIXTURES_ROOT
            / "readonly_checker_returns_by_message"
            / "agents"
            / "readonly_checker.md"
        )
        repairer_fixture = (
            FIXTURES_ROOT
            / "explicit_spinner_on_family_job"
            / "agents"
            / "notes_repairer.md"
        )
        smoke_fixture = (
            FIXTURES_ROOT / "smoke_staged_agent" / "agents" / "smoke_replier.md"
        )
        agents_source = root / "agents"
        agents_source.mkdir(parents=True, exist_ok=True)
        bash_reader = agents_source / "opencode_bash_reader.md"
        bash_reader.write_text(
            "---\n"
            "name: opencode_bash_reader\n"
            "description: Read with shell allowed.\n"
            "CURSOR_readonly: true\n"
            "OPENCODE_tools: Bash\n"
            "---\n"
            "body line\n"
        )
        delegator = agents_source / "no_delegation.md"
        delegator.write_text(
            "---\n"
            "name: no_delegation\n"
            "description: Does not delegate.\n"
            "delegation: deny\n"
            "---\n"
            "body line\n"
        )
        modeled = agents_source / "with_model.md"
        modeled.write_text(
            "---\n"
            "name: with_model\n"
            "description: Has a model.\n"
            "OPENCODE_model: deepseek/custom-model\n"
            "---\n"
            "body line\n"
        )
        inherit_model = agents_source / "inherit_model.md"
        inherit_model.write_text(
            "---\n"
            "name: inherit_model\n"
            "description: Inherits model.\n"
            "model: inherit\n"
            "---\n"
            "body line\n"
        )
        staged_deepseek = vendor.stage_skill_tree(
            root / "sandbox-deepseek",
            skill,
            "deepseek",
            agent_files=[
                readonly_fixture,
                repairer_fixture,
                smoke_fixture,
                bash_reader,
                delegator,
                modeled,
                inherit_model,
            ],
        )
        check(
            "deepseek stages skills under .opencode",
            staged_deepseek
            == root
            / "sandbox-deepseek"
            / ".opencode"
            / "skills"
            / "demo_skill"
            / "SKILL.md"
            and staged_deepseek.is_file(),
        )
        staged_agents_dir = root / "sandbox-deepseek" / ".opencode" / "agents"
        expected_descriptions = {
            "readonly_checker.md": (
                "Check one file read-only and return the ledger return block."
            ),
            "notes_repairer.md": (
                "Repair notes pages against the notes family's three checks."
            ),
            "smoke_replier.md": (
                "Reply with one fixed token and nothing else."
            ),
        }
        check(
            "deepseek stages agents under .opencode/agents",
            all(
                (staged_agents_dir / name).is_file()
                for name in expected_descriptions
            )
            and all(
                (staged_agents_dir / name).is_file()
                for name in (
                    "opencode_bash_reader.md",
                    "no_delegation.md",
                    "with_model.md",
                    "inherit_model.md",
                )
            ),
        )
        ro_keys, ro_effects = parse_staged_agent(
            (staged_agents_dir / "readonly_checker.md").read_text()
        )
        check(
            "readonly_checker stages OpenCode V2 mode, description, permissions only",
            set(ro_keys) == {"mode", "description", "permissions"}
            and ro_keys["mode"] == "subagent"
            and ro_keys["description"] == expected_descriptions["readonly_checker.md"],
        )
        check(
            "readonly_checker stages read-only permissions from CURSOR_readonly/CLAUDE_tools",
            ro_effects.get("edit") == "deny"
            and ro_effects.get("shell") == "deny"
            and all(
                ro_effects.get(action) == "allow"
                for action in ("read", "glob", "grep")
            )
            and all(
                ro_effects.get(action) == "deny"
                for action in ("subagent", "skill", "execute")
            ),
        )
        for name in ("notes_repairer.md", "smoke_replier.md"):
            keys, effects = parse_staged_agent(
                (staged_agents_dir / name).read_text()
            )
            check(
                f"{name} stages writer permissions and carried description",
                set(keys) == {"mode", "description", "permissions"}
                and keys["mode"] == "subagent"
                and keys["description"] == expected_descriptions[name]
                and effects.get("edit") == "allow"
                and effects.get("shell") == "allow"
                and effects.get("skill") == "allow"
                and effects.get("subagent") == "allow",
            )
        bash_keys, bash_effects = parse_staged_agent(
            (staged_agents_dir / "opencode_bash_reader.md").read_text()
        )
        check(
            "read-only fixture with OPENCODE_tools Bash stages shell allowed",
            set(bash_keys) == {"mode", "description", "permissions"}
            and bash_effects.get("edit") == "deny"
            and bash_effects.get("shell") == "allow",
        )
        deleg_keys, deleg_effects = parse_staged_agent(
            (staged_agents_dir / "no_delegation.md").read_text()
        )
        check(
            "delegation deny fixture stages denied skill, subagent, execute",
            set(deleg_keys) == {"mode", "description", "permissions"}
            and deleg_effects.get("edit") == "allow"
            and deleg_effects.get("shell") == "allow"
            and deleg_effects.get("skill") == "deny"
            and deleg_effects.get("subagent") == "deny"
            and deleg_effects.get("execute") == "deny",
        )
        model_keys, _ = parse_staged_agent(
            (staged_agents_dir / "with_model.md").read_text()
        )
        inherit_keys, _ = parse_staged_agent(
            (staged_agents_dir / "inherit_model.md").read_text()
        )
        check(
            "deepseek stages a non-inherit model and omits an inherit model",
            set(model_keys) == {"mode", "description", "model", "permissions"}
            and model_keys.get("model") == "deepseek/custom-model"
            and set(inherit_keys) == {"mode", "description", "permissions"}
            and "model" not in inherit_keys,
        )
        staged_ro_text = (staged_agents_dir / "readonly_checker.md").read_text()
        check(
            "deepseek staged agent body is copied unchanged",
            "Read the file named in the brief you are given, in full."
            in staged_ro_text
            and staged_ro_text.endswith("no shell command.\n"),
        )
        prefix_text = (
            "---\n"
            "name: auto_prefixed\n"
            "description: base\n"
            "CLAUDE_tools: Read\n"
            "CURSOR_tools: Grep\n"
            "OPENCODE_tools: Bash\n"
            "CODEX_tools:\n"
            "  - Edit\n"
            "---\n"
            "body line\n"
        )
        rendered_prefix = vendor.render_agent_frontmatter(
            prefix_text, "deepseek"
        )
        check(
            "deepseek render_agent_frontmatter un-prefixes OPENCODE as its own key",
            "tools: Bash\n" in rendered_prefix
            and "CLAUDE_tools" not in rendered_prefix
            and "CURSOR_tools" not in rendered_prefix
            and "CODEX_tools" not in rendered_prefix
            and "Edit" not in rendered_prefix,
        )

    # --- every non-test add_vendor_arguments call site keeps deepseek -------
    tests_root = pathlib.Path(__file__).resolve().parents[1]
    repo_root = tests_root.parent
    tracked = subprocess.run(
        ["git", "-C", str(repo_root), "ls-files", "tests"],
        capture_output=True, text=True, check=True,
    ).stdout.splitlines()
    callers = []
    call_site_problems = []
    for rel in tracked:
        if not rel.endswith(".py"):
            continue
        path = repo_root / rel
        if path.name.startswith("test_") or path == pathlib.Path(__file__):
            continue
        if path.resolve() == (pathlib.Path(__file__).resolve().parent / "vendor.py"):
            continue
        if "vendor.add_vendor_arguments" not in path.read_text(encoding="utf-8"):
            continue
        callers.append(path)
        call_site_problems += [
            f"{rel}: {problem}"
            for problem in vendor_callsite_problems(
                path.read_text(encoding="utf-8")
            )
        ]
    check("add_vendor_arguments call-site enumeration is non-empty",
          bool(callers))
    check("every vendor-argument call site keeps deepseek as its default",
          not call_site_problems)
    for problem in call_site_problems:
        print(f"    {problem}")

    # Fail-branch fixtures prove the call-site check catches each regression.
    accepted_fixture = (
        "import argparse\nimport vendor\n"
        "parser = argparse.ArgumentParser()\n"
        "vendor.add_vendor_arguments(parser)\n"
    )
    check("call-site check accepts a helper call with the deepseek default",
          not vendor_callsite_problems(accepted_fixture))
    flagged_fixtures = {
        "omits deepseek choices": (
            "import argparse\n"
            "parser = argparse.ArgumentParser()\n"
            "parser.add_argument('--vendor', choices=('claude', 'cursor'), "
            "default='cursor')\n"
        ),
        "keeps a Cursor-only default branch": (
            "import argparse\nimport vendor\n"
            "parser = argparse.ArgumentParser()\n"
            "vendor.add_vendor_arguments(parser)\n"
            "if args.vendor == 'cursor':\n    default = 'cursor'\n"
        ),
        "vendor membership omits deepseek": (
            "import argparse\nimport vendor\n"
            "parser = argparse.ArgumentParser()\n"
            "vendor.add_vendor_arguments(parser)\n"
            "if args.vendor in ('claude', 'cursor'):\n    pass\n"
        ),
        "stale Cursor default usage": (
            '"""Usage: run.py [--vendor claude|cursor] (Cursor by default)"""\n'
            "import argparse\nimport vendor\n"
            "parser = argparse.ArgumentParser()\n"
            "vendor.add_vendor_arguments(parser)\n"
        ),
    }
    for label, source in flagged_fixtures.items():
        check(f"call-site check flags a caller that {label}",
              bool(vendor_callsite_problems(source)))

    vendor_source = (
        pathlib.Path(__file__).resolve().parent / "vendor.py"
    ).read_text()
    check(
        "vendor module contains no hardcoded endpoint, key, or machine path",
        "https://" not in vendor_source
        and "http://" not in vendor_source
        and "/Users/" not in vendor_source
        and "sk-test-secret-value-123" not in vendor_source,
    )

    for key, value in saved_deepseek_env.items():
        if value is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = value

    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
