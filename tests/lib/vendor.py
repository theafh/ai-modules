"""Shared vendor abstraction for the test harness worker helpers."""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field

VENDORS = ("claude", "cursor", "deepseek")

# The deploy script's target ids, uppercased for the agent-frontmatter rewrite.
_DEPLOY_TARGETS = ("vscode", "claude", "cursor", "codex", "antigravity", "opencode")
_KNOWN_AGENT_PREFIXES = tuple(target.upper() for target in _DEPLOY_TARGETS)
# Vendor name -> the deploy target whose prefix its agents use. DeepSeek stages
# for the OpenCode deploy target, so its own prefix is OPENCODE, not DEEPSEEK.
_VENDOR_AGENT_PREFIXES = {
    "claude": "CLAUDE",
    "cursor": "CURSOR",
    "deepseek": "OPENCODE",
}

# Isolated-sandbox evals that use tests/lib/eval_runner.py default to this many
# concurrent jobs (each with its own TMPDIR). Pass --workers 1 to serialize.
# Harnesses that share a resource the helper cannot isolate stay sequential;
# see tests/CLAUDE.md and tests/AGENTS.md. This is the claude/cursor fallback;
# deepseek resolves its measured safe default through default_parallel_workers.
DEFAULT_PARALLEL_WORKERS = 4
# Measured on 2026-12-19: a 9-job git_commit set took 167s at 1 worker, 84s at
# 4, and 62s at 8 with every worker exit 0 and every infrastructure check
# passing. The full protocol and table live in tests/deepseek-validation.md.
DEEPSEEK_DEFAULT_PARALLEL_WORKERS = 8
_VENDOR_PARALLEL_WORKERS = {
    "claude": DEFAULT_PARALLEL_WORKERS,
    "cursor": DEFAULT_PARALLEL_WORKERS,
    "deepseek": DEEPSEEK_DEFAULT_PARALLEL_WORKERS,
}


def default_parallel_workers(vendor_name: str) -> int:
    """Return the measured safe concurrent-worker default for one vendor."""

    chosen = config(vendor_name)
    return _VENDOR_PARALLEL_WORKERS[chosen.name]

CLAUDE_ONLY = {
    "deployment_styles": (
        "this harness exercises Claude output-style behavior that Cursor does "
        "not expose"
    ),
    "natural_language": (
        "this harness exercises Claude output-style selection"
    ),
}

# Project staging roots (relative to a sandbox project).
_VENDOR_ROOTS = {
    "claude": ".claude",
    "cursor": ".cursor",
    "deepseek": ".opencode",
}

# User-level native skill roots (relative to the home directory).
_NATIVE_SKILL_ROOTS = {
    "claude": ".claude",
    "cursor": ".cursor",
    "deepseek": ".config/opencode",
}

# Compatibility skill roots each vendor also reads, after its native root.
_COMPAT_SKILL_ROOTS = {
    "claude": (),
    "cursor": (".agents", ".claude", ".codex", ".grok"),
    "deepseek": (),
}


def skill_roots(vendor: str) -> list[pathlib.Path]:
    """Return a vendor's user-level skill roots, native root first.

    The native root is the one ``make deploy`` writes for that vendor. Cursor
    also reads the compatibility roots its skills documentation lists, so a
    skill copy under one of those is a real load too. DeepSeek stages its
    project skills under ``.opencode`` but reads user-level skills from
    ``~/.config/opencode/skills``; ``worker_env`` disables foreign roots.
    """

    chosen = config(vendor)
    native = pathlib.Path.home() / _NATIVE_SKILL_ROOTS[chosen.name] / "skills"
    compat = [
        pathlib.Path.home() / root / "skills"
        for root in _COMPAT_SKILL_ROOTS[chosen.name]
    ]
    return [native, *compat]


@dataclass(frozen=True)
class VendorConfig:
    """Static defaults for one worker vendor.

    An effort is the level the CLI's ``--effort`` flag takes. An empty effort
    omits the flag, so the CLI applies its own default; Cursor has no effort
    control, so both of its efforts stay empty.
    """

    name: str
    bin: str
    worker_model: str
    worker_effort: str
    judge_model: str
    judge_effort: str
    label: str


@dataclass(frozen=True)
class Resolved:
    """Effective worker settings after CLI overrides are applied.

    ``judge_model`` and ``judge_effort`` are ``None`` when the harness has no
    judge (``resolve`` called without ``with_judge``).
    """

    vendor: str
    bin: str
    worker_model: str
    worker_effort: str
    judge_model: str | None
    judge_effort: str | None
    config: VendorConfig
    provider_identity: str
    parallel_workers: int = DEFAULT_PARALLEL_WORKERS


# Claude runs the latest Opus alias at high effort for the worker, the level the
# operator's own sessions run at, and at xhigh for the judge. The measurements
# behind the worker default are recorded under the 2026-11-13 worker model and
# effort probe in tests/agent_spinner/evals/README.md. Those runs measured only
# the worker, so no run there backs the judge default.
#
# DeepSeek is not stored here: config("deepseek") builds a fresh VendorConfig
# from the current EVAL_DEEPSEEK_* environment on every call, so its defaults
# track the operator's provider settings.
_CONFIGS = {
    "claude": VendorConfig(
        name="claude",
        bin="claude",
        worker_model="opus",
        worker_effort="high",
        judge_model="opus",
        judge_effort="xhigh",
        label="claude -p",
    ),
    "cursor": VendorConfig(
        name="cursor",
        bin="agent",
        worker_model="auto",
        worker_effort="",
        judge_model="auto",
        judge_effort="",
        label="agent -p",
    ),
}

# The levels `claude --effort` accepts, named in the help text. Claude is the
# one vendor with an effort control.
EFFORT_LEVELS = ("low", "medium", "high", "xhigh", "max")
EFFORT_VENDORS = ("claude",)

# DeepSeek/OpenCode provider contract. No endpoint or key is committed: the
# base URL and key come from the environment, and the generated config refers
# to the key by its environment-variable name only.
DEEPSEEK_PROVIDER_ID = "deepseek"
DEEPSEEK_DEFAULT_MODEL = "deepseek-v41-flash-high"
DEEPSEEK_DEFAULT_CONTEXT_LIMIT = 1000000
DEEPSEEK_DEFAULT_OUTPUT_LIMIT = 32000
DEEPSEEK_DEFAULT_REASONING = True
_DEEPSEEK_REQUIRED_ENV = ("EVAL_DEEPSEEK_BASE_URL", "EVAL_DEEPSEEK_API_KEY")


def _int_env(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError as err:
        raise ValueError(f"{name} must be an integer, got {raw!r}") from err


def deepseek_provider_env() -> dict[str, object]:
    """Read the non-validating deepseek provider environment.

    The two required variables are read but not validated here, so importing
    this module and resolving a deepseek parse work with them unset. Validation
    lives in ``validate_deepseek_provider_env`` and the config-writing helper.
    The API key is never returned here.
    """

    base_url = os.environ.get("EVAL_DEEPSEEK_BASE_URL", "").strip()
    model = os.environ.get("EVAL_DEEPSEEK_MODEL", "").strip()
    if not model:
        model = DEEPSEEK_DEFAULT_MODEL
    context_limit = _int_env(
        "EVAL_DEEPSEEK_CONTEXT_LIMIT", DEEPSEEK_DEFAULT_CONTEXT_LIMIT
    )
    output_limit = _int_env(
        "EVAL_DEEPSEEK_OUTPUT_LIMIT", DEEPSEEK_DEFAULT_OUTPUT_LIMIT
    )
    reasoning_raw = os.environ.get("EVAL_DEEPSEEK_REASONING", "").strip()
    if reasoning_raw == "":
        reasoning = DEEPSEEK_DEFAULT_REASONING
    else:
        reasoning = reasoning_raw != "0"
    return {
        "base_url": base_url,
        "model": model,
        "context_limit": context_limit,
        "output_limit": output_limit,
        "reasoning": reasoning,
    }


def validate_deepseek_provider_env() -> None:
    """Exit when a required deepseek provider variable is missing.

    The message names each missing variable and never prints a value.
    """

    missing = [
        name
        for name in _DEEPSEEK_REQUIRED_ENV
        if not os.environ.get(name, "").strip()
    ]
    if missing:
        sys.exit(
            "error: missing required environment variable(s) for the deepseek "
            f"vendor: {', '.join(missing)}. Set EVAL_DEEPSEEK_BASE_URL and "
            "EVAL_DEEPSEEK_API_KEY."
        )


def _normalize_deepseek_model(model: str | None) -> str:
    """Return an OpenCode model reference; empty stays empty."""

    value = (model or "").strip()
    if not value:
        return ""
    if "/" in value:
        return value
    return f"{DEEPSEEK_PROVIDER_ID}/{value}"


def _deepseek_model_id(model_ref: str) -> str:
    model_id = model_ref.split("/", 1)[1] if "/" in model_ref else model_ref
    return model_id.split("#", 1)[0]


def deepseek_config_document(model: str | None = None) -> dict[str, object]:
    """Return the generated OpenCode provider config document.

    The model reference comes from ``model`` when given (a bare id is prefixed
    with ``deepseek/``) and otherwise from ``EVAL_DEEPSEEK_MODEL``. The API key
    is referenced as ``{env:EVAL_DEEPSEEK_API_KEY}`` so the document holds no
    literal secret.
    """

    validate_deepseek_provider_env()
    provider_env = deepseek_provider_env()
    model_ref = _normalize_deepseek_model(model)
    if not model_ref:
        model_ref = f"{DEEPSEEK_PROVIDER_ID}/{provider_env['model']}"
    model_id = _deepseek_model_id(model_ref)
    return {
        "providers": {
            DEEPSEEK_PROVIDER_ID: {
                "package": "aisdk:@ai-sdk/openai-compatible",
                "settings": {
                    "baseURL": provider_env["base_url"],
                    "apiKey": "{env:EVAL_DEEPSEEK_API_KEY}",
                },
                "models": {
                    model_id: {
                        "name": model_id,
                        "capabilities": {
                            "reasoning": {
                                "supported": provider_env["reasoning"],
                            }
                        },
                        "limit": {
                            "context": provider_env["context_limit"],
                            "output": provider_env["output_limit"],
                        },
                    }
                },
            }
        },
        "model": model_ref,
        "experimental": {"disable_models_fetch": True},
    }


def _load_json_dict(path: pathlib.Path) -> dict[str, object]:
    if path.is_file():
        try:
            loaded = json.loads(path.read_text())
        except json.JSONDecodeError:
            loaded = None
        if isinstance(loaded, dict):
            return loaded
    return {}


def merge_opencode_permissions(
    path: pathlib.Path | str,
    deny_rules: list[dict[str, str]] | tuple[dict[str, str], ...],
) -> pathlib.Path | None:
    """Merge OpenCode permission deny rules into an existing config file.

    Top-level keys other than ``permissions`` are preserved, and an existing
    ``permissions`` list keeps its entries beside the added rules without
    duplicating an identical action/resource/effect rule.
    """

    rules = [dict(rule) for rule in deny_rules if rule]
    if not rules:
        return None
    config_path = pathlib.Path(path)
    data = _load_json_dict(config_path)
    existing = data.get("permissions")
    if isinstance(existing, list):
        permissions = list(existing)
    else:
        permissions = []
    for rule in rules:
        normalized = {
            "action": str(rule.get("action", "")),
            "resource": str(rule.get("resource", "*")),
            "effect": str(rule.get("effect", "deny")),
        }
        if normalized not in permissions:
            permissions.append(normalized)
    data["permissions"] = permissions
    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(json.dumps(data, indent=2) + "\n")
    return config_path


def write_opencode_deny_entries(
    path: pathlib.Path | str,
    deny_rules: list[dict[str, str]] | tuple[dict[str, str], ...],
) -> pathlib.Path | None:
    """Alias for ``merge_opencode_permissions``."""

    return merge_opencode_permissions(path, deny_rules)


def write_deepseek_config(
    path: pathlib.Path | str,
    model: str | None = None,
    deny_rules: list[dict[str, str]] | tuple[dict[str, str], ...] | None = None,
) -> pathlib.Path:
    """Write the deepseek provider config to an opencode.json path.

    Existing top-level keys such as ``instructions`` and ``permissions`` are
    preserved, and optional deny rules merge into the permission list.
    """

    config_path = pathlib.Path(path)
    document = deepseek_config_document(model=model)
    data = _load_json_dict(config_path)
    providers = data.get("providers")
    providers = dict(providers) if isinstance(providers, dict) else {}
    document_providers = document["providers"]
    assert isinstance(document_providers, dict)
    providers[DEEPSEEK_PROVIDER_ID] = document_providers[DEEPSEEK_PROVIDER_ID]
    data["providers"] = providers
    data["model"] = document["model"]
    experimental = data.get("experimental")
    experimental = dict(experimental) if isinstance(experimental, dict) else {}
    document_experimental = document["experimental"]
    assert isinstance(document_experimental, dict)
    experimental.update(document_experimental)
    data["experimental"] = experimental
    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(json.dumps(data, indent=2) + "\n")
    if deny_rules:
        merge_opencode_permissions(config_path, deny_rules)
    return config_path


# --- Withheld tool classes ---------------------------------------------------
#
# One row per class of tools the runner can withhold from a worker. A class is
# a group of tools the runner withholds together. `claude` names the tools
# Claude Code calls the class, and `cursor_kind` is the tool-kind key Cursor's
# stream records. The route fields name how each vendor withholds the class:
# `cli-flag` is a command-line flag, `cli-config` is a deny entry in the CLI's
# project config, and `declared-absence` is a prompt note on both vendors.
# DeepSeek withholds every class through an OpenCode permission deny rule
# (`deepseek_action` on resource `*`). `spawn` is declared on Claude and Cursor
# because neither CLI offers a flag or deny entry that removes its spawn tool.
WITHHELD_TOOL_CLASSES: dict[str, dict[str, object]] = {
    "spawn": {
        "claude": ("Agent", "Task", "Workflow"),
        "cursor_kind": "taskToolCall",
        "claude_route": "declared-absence",
        "cursor_route": "declared-absence",
        "deepseek_action": "subagent",
        "deepseek_resource": "*",
        "deepseek_route": "cli-config",
        "deepseek_tools": ("subagent", "task"),
    },
    "shell": {
        "claude": ("Bash",),
        "cursor_kind": "shellToolCall",
        "claude_route": "cli-flag",
        "cursor_route": "cli-config",
        "cursor_deny": "Shell(*)",
        "deepseek_action": "shell",
        "deepseek_resource": "*",
        "deepseek_route": "cli-config",
        "deepseek_tools": ("shell",),
    },
    "write": {
        "claude": ("Edit", "Write", "NotebookEdit"),
        "cursor_kind": "editToolCall",
        "claude_route": "cli-flag",
        "cursor_route": "cli-config",
        "cursor_deny": "Write(**)",
        "deepseek_action": "edit",
        "deepseek_resource": "*",
        "deepseek_route": "cli-config",
        "deepseek_tools": ("edit", "write", "patch"),
    },
}

WITHHELD_TOOL_CLASS_NAMES = tuple(WITHHELD_TOOL_CLASSES)


@dataclass(frozen=True)
class WithheldPlan:
    """What one vendor and class list need, and the mechanism that applied."""

    classes: tuple[str, ...] = ()
    extra_args: tuple[str, ...] = ()
    deny_entries: tuple[str, ...] = ()
    opencode_denies: tuple[dict[str, str], ...] = ()
    declared: tuple[str, ...] = ()
    withheld_by: dict[str, str] = field(default_factory=dict)


def withheld_tool_plan(vendor: str, classes: list[str] | None) -> WithheldPlan:
    """Resolve withheld classes into CLI arguments, deny entries, and notes.

    A value outside the class set raises ``ValueError`` so the caller can stop
    the run before staging, naming the eval. The classes come back in the
    table's canonical order, so a key built from the plan stays stable however
    the eval spells its list.
    """

    chosen = config(vendor)
    requested = list(classes or [])
    unknown = [name for name in requested if name not in WITHHELD_TOOL_CLASSES]
    if unknown:
        raise ValueError(
            "unknown withheld tool class(es) "
            f"{', '.join(sorted(set(unknown)))}; choose from "
            f"{', '.join(WITHHELD_TOOL_CLASS_NAMES)}"
        )

    ordered = [name for name in WITHHELD_TOOL_CLASS_NAMES if name in requested]
    claude_names: list[str] = []
    deny_entries: list[str] = []
    opencode_denies: list[dict[str, str]] = []
    declared: list[str] = []
    withheld_by: dict[str, str] = {}
    for name in ordered:
        row = WITHHELD_TOOL_CLASSES[name]
        if chosen.name == "claude":
            route = str(row["claude_route"])
            if route == "cli-flag":
                claude_names.extend(str(tool) for tool in row["claude"])
                withheld_by[name] = "cli-flag"
            else:
                declared.append(name)
                withheld_by[name] = "declared-absence"
        elif chosen.name == "cursor":
            route = str(row["cursor_route"])
            if route == "cli-config":
                deny_entries.append(str(row["cursor_deny"]))
                withheld_by[name] = "cli-config"
            else:
                declared.append(name)
                withheld_by[name] = "declared-absence"
        else:
            route = str(row["deepseek_route"])
            if route == "cli-config":
                opencode_denies.append(
                    {
                        "action": str(row["deepseek_action"]),
                        "resource": str(row["deepseek_resource"]),
                        "effect": "deny",
                    }
                )
                withheld_by[name] = "cli-config"
            else:
                declared.append(name)
                withheld_by[name] = "declared-absence"

    extra_args = ["--disallowedTools", *claude_names] if claude_names else []
    return WithheldPlan(
        classes=tuple(ordered),
        extra_args=tuple(extra_args),
        deny_entries=tuple(deny_entries),
        opencode_denies=tuple(opencode_denies),
        declared=tuple(declared),
        withheld_by=withheld_by,
    )


def withheld_detail(plan: WithheldPlan) -> dict[str, str]:
    """Each withheld class's mechanism plus its flag or deny entry."""

    detail: dict[str, str] = {}
    for name in plan.classes:
        mechanism = plan.withheld_by[name]
        if mechanism == "cli-flag":
            detail[name] = "cli-flag:" + ",".join(
                str(tool) for tool in WITHHELD_TOOL_CLASSES[name]["claude"]
            )
        elif mechanism == "cli-config":
            row = WITHHELD_TOOL_CLASSES[name]
            action = row.get("deepseek_action")
            if any(
                rule.get("action") == action for rule in plan.opencode_denies
            ):
                detail[name] = (
                    f"cli-config:{action}({row['deepseek_resource']}):deny"
                )
            else:
                detail[name] = "cli-config:" + str(row["cursor_deny"])
        else:
            detail[name] = "declared-absence:prompt-note"
    return detail


def write_cursor_deny_entries(
    workdir: pathlib.Path | str, deny_entries: list[str] | tuple[str, ...]
) -> pathlib.Path | None:
    """Write deny entries into a workdir's Cursor project config.

    The file is ``<workdir>/.cursor/cli.json`` with the shape
    ``{"permissions": {"allow": [], "deny": [...]}}``. An existing file keeps
    its allow list and gains only the entries it lacks.
    """

    entries = [entry for entry in deny_entries if entry]
    if not entries:
        return None
    config_dir = pathlib.Path(workdir) / ".cursor"
    config_dir.mkdir(parents=True, exist_ok=True)
    path = config_dir / "cli.json"
    data: dict[str, object] = {}
    if path.is_file():
        try:
            loaded = json.loads(path.read_text())
            if isinstance(loaded, dict):
                data = loaded
        except json.JSONDecodeError:
            data = {}
    permissions = data.get("permissions")
    if not isinstance(permissions, dict):
        permissions = {}
        data["permissions"] = permissions
    allow = permissions.get("allow")
    if not isinstance(allow, list):
        permissions["allow"] = []
    deny = permissions.get("deny")
    if not isinstance(deny, list):
        deny = []
        permissions["deny"] = deny
    for entry in entries:
        if entry not in deny:
            deny.append(entry)
    path.write_text(json.dumps(data, indent=2) + "\n")
    return path


def classify_tool(vendor: str, name: str) -> str:
    """Return the withheld class a tool name belongs to, or ``other``."""

    chosen = config(vendor)
    for tool_class in WITHHELD_TOOL_CLASS_NAMES:
        row = WITHHELD_TOOL_CLASSES[tool_class]
        if chosen.name == "claude":
            if name in row["claude"]:
                return tool_class
        elif chosen.name == "cursor":
            if name == row["cursor_kind"]:
                return tool_class
        else:
            if name in row["deepseek_tools"]:
                return tool_class
    return "other"


def classify_tool_list(vendor: str, names: list[str]) -> list[str]:
    """Map a stream's tool list to classes, deduplicated in stream order."""

    classes: list[str] = []
    for name in names:
        tool_class = classify_tool(vendor, name)
        if tool_class not in classes:
            classes.append(tool_class)
    return classes


def config(vendor: str) -> VendorConfig:
    """Return the config for a supported vendor.

    Claude and Cursor are static. DeepSeek is rebuilt on every call from the
    non-validating provider environment so its model default tracks
    ``EVAL_DEEPSEEK_*``.
    """

    key = vendor.strip().lower()
    if key == "deepseek":
        provider_env = deepseek_provider_env()
        model_ref = f"{DEEPSEEK_PROVIDER_ID}/{provider_env['model']}"
        return VendorConfig(
            name="deepseek",
            bin="opencode",
            worker_model=model_ref,
            worker_effort="",
            judge_model=model_ref,
            judge_effort="",
            label="opencode run",
        )
    try:
        return _CONFIGS[key]
    except KeyError as err:
        msg = f"unsupported vendor {vendor!r}; choose one of: {', '.join(VENDORS)}"
        raise ValueError(msg) from err


def require_vendor_allowed(vendor: str, harness_id: str) -> None:
    """Exit with a clear message when a harness does not support the vendor."""

    chosen = config(vendor)
    reason = CLAUDE_ONLY.get(harness_id)
    if chosen.name != "claude" and reason:
        sys.exit(
            f"error: `{harness_id}` is Claude-only and does not support "
            f"`--vendor {chosen.name}`: {reason}. Run it with "
            "`--vendor claude`, which is also its default."
        )


def default_vendor(harness_id: str | None = None) -> str:
    """The vendor a harness runs on when `--vendor` is not given.

    DeepSeek via OpenCode is the project's default measurement vendor. A
    Claude-only harness defaults to Claude, the one vendor it supports, and
    stops with an error on an explicit non-Claude vendor.
    """

    return "claude" if harness_id in CLAUDE_ONLY else "deepseek"


def add_vendor_arguments(
    parser: argparse.ArgumentParser,
    *,
    with_judge: bool = False,
    harness_id: str | None = None,
) -> None:
    """Add shared vendor-selection flags to a harness parser.

    Pass ``harness_id`` for a Claude-only harness so its default is Claude.
    """

    default = default_vendor(harness_id)
    parser.add_argument(
        "--vendor",
        choices=VENDORS,
        default=default,
        help=(
            f"Worker vendor. Default: {default}. Pass deepseek, cursor, or "
            "claude explicitly where a run needs that vendor."
        ),
    )
    parser.add_argument(
        "--model",
        default=None,
        help="Worker model override. Default: vendor worker model. Use '' to inherit.",
    )
    parser.add_argument(
        "--effort",
        default=None,
        choices=("", *EFFORT_LEVELS),
        help=(
            "Worker effort override on Claude ("
            + "|".join(EFFORT_LEVELS)
            + "). Default: vendor worker effort (high on Claude, none on "
            "Cursor and DeepSeek). Use '' to omit --effort from the command."
        ),
    )
    parser.add_argument(
        "--worker-bin",
        dest="worker_bin",
        default=None,
        help="Worker binary override. Default: vendor binary.",
    )
    parser.add_argument(
        "--claude-bin",
        dest="claude_bin",
        default=None,
        help="Deprecated alias for --worker-bin.",
    )
    if with_judge:
        parser.add_argument(
            "--judge-model",
            default=None,
            help=(
                "Judge model override. Default: vendor judge model. "
                "Use '' to inherit."
            ),
        )
        parser.add_argument(
            "--judge-effort",
            default=None,
            choices=("", *EFFORT_LEVELS),
            help=(
                "Judge effort override on Claude ("
                + "|".join(EFFORT_LEVELS)
                + "). Default: vendor judge effort (xhigh on Claude, none on "
                "Cursor and DeepSeek). Use '' to omit --effort from the judge "
                "command."
            ),
        )


def _require_effort_control(chosen: VendorConfig, flag: str, effort: str) -> None:
    """Stop when a non-empty effort is asked of a vendor with no effort control."""

    if effort and chosen.name not in EFFORT_VENDORS:
        sys.exit(
            f"error: `{flag} {effort}` sets an effort level, and only Claude has "
            f"an effort control; `--vendor {chosen.name}` has none. Run with "
            f"`--vendor claude`, or drop `{flag}`."
        )


def provider_identity(
    vendor_name: str, model: str, effort: str = ""
) -> str:
    """Return the canonical provider identity for one worker or judge setting.

    DeepSeek's identity carries the provider endpoint, model metadata, and
    reasoning switch read from ``EVAL_DEEPSEEK_*``; Claude and Cursor's
    carries vendor, model, and effort. Two runs compare only when this string
    matches.
    """

    chosen = config(vendor_name)
    if chosen.name == "deepseek":
        provider_env = deepseek_provider_env()
        payload: dict[str, object] = {
            "vendor": "deepseek",
            "provider": DEEPSEEK_PROVIDER_ID,
            "base_url": provider_env["base_url"],
            "model": model,
            "context_limit": provider_env["context_limit"],
            "output_limit": provider_env["output_limit"],
            "reasoning": provider_env["reasoning"],
        }
    else:
        payload = {
            "vendor": chosen.name,
            "model": model,
            "effort": effort,
        }
    return json.dumps(payload, sort_keys=True, separators=(",", ":"))


def resolve(args, *, with_judge: bool = False) -> Resolved:
    """Resolve vendor defaults plus CLI overrides into one object.

    An effort override replaces the vendor default the way ``--model`` does,
    and ``''`` omits the flag. A non-empty effort on a vendor without an effort
    control (Cursor) stops the run with an error naming Claude.
    """

    chosen = config(args.vendor)
    worker_bin = getattr(args, "worker_bin", None)
    legacy_claude_bin = getattr(args, "claude_bin", None)
    if (
        worker_bin
        and legacy_claude_bin
        and worker_bin != legacy_claude_bin
    ):
        sys.exit(
            "conflicting worker binary overrides: pass only one of "
            "`--worker-bin` or `--claude-bin`, or give both the same value"
        )

    effort_override = getattr(args, "effort", None)
    worker_effort = (
        chosen.worker_effort if effort_override is None else effort_override
    )
    if effort_override is not None:
        _require_effort_control(chosen, "--effort", effort_override)

    if chosen.name == "deepseek":
        if args.model is None:
            worker_model = chosen.worker_model
        else:
            worker_model = _normalize_deepseek_model(args.model)
    else:
        worker_model = chosen.worker_model if args.model is None else args.model

    judge_model = None
    judge_effort = None
    if with_judge:
        judge_override = getattr(args, "judge_model", None)
        if chosen.name == "deepseek":
            if judge_override is None:
                judge_model = worker_model
            else:
                judge_model = _normalize_deepseek_model(judge_override)
        else:
            judge_model = (
                chosen.judge_model if judge_override is None else judge_override
            )
        judge_effort_override = getattr(args, "judge_effort", None)
        judge_effort = (
            chosen.judge_effort
            if judge_effort_override is None
            else judge_effort_override
        )
        if judge_effort_override is not None:
            _require_effort_control(chosen, "--judge-effort", judge_effort_override)

    resolved_identity = provider_identity(chosen.name, worker_model, worker_effort)

    explicit_workers = getattr(args, "workers", None)
    parallel_workers = (
        explicit_workers
        if explicit_workers is not None
        else default_parallel_workers(chosen.name)
    )
    if hasattr(args, "workers"):
        args.workers = parallel_workers

    return Resolved(
        vendor=chosen.name,
        bin=worker_bin or legacy_claude_bin or chosen.bin,
        worker_model=worker_model,
        worker_effort=worker_effort,
        judge_model=judge_model,
        judge_effort=judge_effort,
        config=chosen,
        provider_identity=resolved_identity,
        parallel_workers=parallel_workers,
    )


def _check_effort_vendor(chosen: VendorConfig, effort: str) -> None:
    """Refuse a non-empty effort for a vendor with no effort control."""

    if effort and chosen.name not in EFFORT_VENDORS:
        raise ValueError(
            f"effort {effort!r} needs an effort control, which only Claude "
            f"has; vendor {chosen.name!r} takes none"
        )


def worker_env(vendor: str) -> dict[str, str]:
    """Return the environment a worker process should inherit."""

    chosen = config(vendor)
    if chosen.name == "cursor":
        return os.environ.copy()
    if chosen.name == "deepseek":
        env = os.environ.copy()
        for key in list(env):
            if key == "OPENCODE" or key.startswith("OPENCODE_"):
                del env[key]
        env["OPENCODE_DISABLE_AUTOUPDATE"] = "1"
        env["OPENCODE_DISABLE_CLAUDE_CODE"] = "1"
        env["OPENCODE_DISABLE_MODELS_FETCH"] = "1"
        return env
    return _claude_worker_env()


def judge_env(
    vendor_name: str,
    sandbox_root: pathlib.Path | str,
    model: str = "",
) -> dict[str, str]:
    """Return the environment for one judge subprocess in its isolated root.

    On DeepSeek, write the generated provider config into the sandbox root's
    project config (``<root>/.opencode/opencode.json``) and pin HOME and the
    XDG directories under the root, so ``opencode run`` reads the generated
    provider and keeps its state inside the isolated root. Claude and Cursor
    keep ``worker_env`` unchanged.
    """

    chosen = config(vendor_name)
    env = worker_env(chosen.name)
    if chosen.name != "deepseek":
        return env
    root = pathlib.Path(sandbox_root)
    write_deepseek_config(root / ".opencode" / "opencode.json", model=model or None)
    # OpenCode locates the project config from PWD, so a judge that inherited
    # the runner's PWD would miss the generated config and fail with
    # "Model unavailable". Point PWD at the sandbox root and drop OLDPWD.
    env.pop("OLDPWD", None)
    env["PWD"] = str(root)
    env["HOME"] = str(root)
    env["XDG_CONFIG_HOME"] = str(root / ".config")
    env["XDG_DATA_HOME"] = str(root / ".local" / "share")
    env["XDG_CACHE_HOME"] = str(root / ".cache")
    env["XDG_STATE_HOME"] = str(root / ".local" / "state")
    env["XDG_RUNTIME_DIR"] = str(root / "run")
    return env


def build_print_cmd(
    *,
    vendor: str,
    bin: str,
    model: str,
    prompt: str,
    workspace: str | None = None,
    extra_args: list[str] | None = None,
    prompt_before_flags: bool = False,
    output_format: str | None = None,
    session_id: str | None = None,
    resume: str | None = None,
    effort: str = "",
) -> list[str]:
    """Build the non-interactive worker command for one vendor.

    ``output_format`` defaults to plain text on Cursor and to the CLI default
    on Claude and DeepSeek. Pass ``stream-json`` to replace Cursor's
    ``--output-format text`` and to add ``--output-format stream-json --verbose``
    on Claude. On DeepSeek both ``json`` and ``stream-json`` emit
    ``--format json``.

    A non-empty ``effort`` adds ``--effort <level>`` after ``--model`` on
    Claude; the empty default omits it, which the preflight probes rely on.
    Cursor has no effort control, so a non-empty effort there is an error.

    A Claude first turn passes ``--session-id <id>`` and a later turn passes
    ``--resume <id>``. A Cursor first turn passes no session flag and a later
    turn passes ``--resume <id>`` with the session id its first stream carried.
    Passing both ``session_id`` and ``resume`` is an error.
    """

    chosen = config(vendor)
    if session_id and resume:
        raise ValueError("pass either session_id or resume, not both")
    _check_effort_vendor(chosen, effort)
    extras = list(extra_args or [])
    fmt = (output_format or "").strip() or None
    if chosen.name == "deepseek":
        cmd = [bin, "run", "--standalone", "--auto"]
        if fmt in ("json", "stream-json"):
            cmd += ["--format", "json"]
        model_ref = _normalize_deepseek_model(model)
        if model_ref:
            cmd += ["--model", model_ref]
        session = resume or session_id
        if session:
            cmd += ["--session", session]
        cmd += extras
        cmd.append(prompt)
        return cmd
    if chosen.name == "claude":
        if prompt_before_flags:
            cmd = [bin, "-p", prompt, "--permission-mode", "bypassPermissions"]
        else:
            cmd = [bin, "-p", "--permission-mode", "bypassPermissions"]
        if model:
            cmd += ["--model", model]
        if effort:
            cmd += ["--effort", effort]
        if resume:
            cmd += ["--resume", resume]
        elif session_id:
            cmd += ["--session-id", session_id]
        if fmt == "stream-json":
            cmd += ["--output-format", "stream-json", "--verbose"]
        elif fmt is not None:
            cmd += ["--output-format", fmt]
        cmd += extras
        if not prompt_before_flags:
            cmd.append(prompt)
        return cmd

    cmd = [bin, "-p", "--trust", "--force", "--sandbox", "disabled"]
    if workspace is not None:
        cmd += ["--workspace", workspace]
    if model:
        cmd += ["--model", model]
    if resume:
        cmd += ["--resume", resume]
    cmd += ["--output-format", fmt or "text"]
    cmd += extras
    cmd.append(prompt)
    return cmd


def build_stream_cmd(
    *,
    vendor: str,
    bin: str,
    model: str,
    query: str,
    workspace: str | None = None,
    effort: str = "",
) -> list[str]:
    """Build the stream-json worker command for one vendor.

    Claude keeps its print-mode shape and reads the query right after ``-p``.
    Cursor takes ``--trust`` and ``--workspace`` and reads the query last. Both
    commands keep the CLI's default permission mode: neither carries
    ``--permission-mode``, ``--force``, or ``--yolo``. The runner stops each
    worker at its first tool call, so a default-mode read is enough. A
    non-empty ``effort`` adds ``--effort <level>`` after ``--model`` on Claude,
    as in ``build_print_cmd``.
    """

    chosen = config(vendor)
    _check_effort_vendor(chosen, effort)
    if chosen.name == "deepseek":
        cmd = [bin, "run", "--standalone", "--format", "json"]
        model_ref = _normalize_deepseek_model(model)
        if model_ref:
            cmd += ["--model", model_ref]
        cmd.append(query)
        return cmd
    if chosen.name == "claude":
        cmd = [
            bin,
            "-p",
            query,
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
        ]
        if model:
            cmd += ["--model", model]
        if effort:
            cmd += ["--effort", effort]
        return cmd

    cmd = [bin, "-p", "--output-format", "stream-json", "--trust"]
    if workspace is not None:
        cmd += ["--workspace", workspace]
    if model:
        cmd += ["--model", model]
    cmd.append(query)
    return cmd


def _deepseek_probe_ok(stdout: str) -> bool:
    """True when a JSONL stdout carries a text event with PROBE_OK."""

    for line in stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(event, dict) or event.get("type") != "text":
            continue
        part = event.get("part")
        if isinstance(part, dict):
            text = part.get("text")
            if isinstance(text, str) and "PROBE_OK" in text:
                return True
    return False


def _preflight_auth_deepseek(bin: str, model: str, prompt: str) -> None:
    document = deepseek_config_document(model=model)
    scratch = pathlib.Path(tempfile.mkdtemp(prefix="opencode_preflight_"))
    try:
        config_path = scratch / ".config" / "opencode" / "opencode.json"
        config_path.parent.mkdir(parents=True, exist_ok=True)
        config_path.write_text(json.dumps(document, indent=2) + "\n")
        cwd = scratch / "cwd"
        cwd.mkdir(parents=True, exist_ok=True)
        env = worker_env("deepseek")
        env.pop("OLDPWD", None)
        env.update(
            {
                "HOME": str(scratch),
                "PWD": str(cwd),
                "XDG_CONFIG_HOME": str(scratch / ".config"),
                "XDG_DATA_HOME": str(scratch / ".local" / "share"),
                "XDG_CACHE_HOME": str(scratch / ".cache"),
                "XDG_STATE_HOME": str(scratch / ".local" / "state"),
                "XDG_RUNTIME_DIR": str(scratch / "run"),
            }
        )
        probe = build_print_cmd(
            vendor="deepseek",
            bin=bin,
            model=model,
            prompt=prompt,
            output_format="json",
        )
        try:
            result = subprocess.run(
                probe,
                cwd=str(cwd),
                env=env,
                capture_output=True,
                text=True,
                timeout=90,
            )
        except (OSError, subprocess.SubprocessError) as err:
            sys.exit(f"auth pre-flight could not launch `opencode run`: {err}")

        if result.returncode == 0 and _deepseek_probe_ok(result.stdout):
            return

        blob = (result.stdout + result.stderr).strip()
        secret = os.environ.get("EVAL_DEEPSEEK_API_KEY", "")
        if secret:
            blob = blob.replace(secret, "***")
        sys.exit(
            "auth pre-flight failed — live `opencode run` could not "
            "authenticate. Set EVAL_DEEPSEEK_BASE_URL and "
            "EVAL_DEEPSEEK_API_KEY for the deepseek provider, then re-run:\n"
            "  * export EVAL_DEEPSEEK_BASE_URL=<OpenAI-compatible base URL>\n"
            "  * export EVAL_DEEPSEEK_API_KEY=<provider key or gateway placeholder>\n"
            f"  (probe rc={result.returncode}; output: {blob[:200]!r})"
        )
    finally:
        shutil.rmtree(scratch, ignore_errors=True)


def preflight_auth(vendor: str, bin: str, model: str = "") -> None:
    """Probe a live worker call so harnesses fail fast on dead auth."""

    prompt = "Reply with exactly: PROBE_OK"
    chosen = config(vendor)
    if chosen.name == "deepseek":
        _preflight_auth_deepseek(bin, model, prompt)
        return
    probe = build_print_cmd(
        vendor=vendor,
        bin=bin,
        model=model,
        prompt=prompt,
    )
    try:
        result = subprocess.run(
            probe,
            cwd="/tmp",
            env=worker_env(vendor),
            capture_output=True,
            text=True,
            timeout=90,
        )
    except (OSError, subprocess.SubprocessError) as err:
        sys.exit(f"auth pre-flight could not launch `{bin} -p`: {err}")

    if result.returncode == 0 and "PROBE_OK" in result.stdout:
        return

    blob = (result.stdout + result.stderr).strip()
    if chosen.name == "claude":
        sys.exit(
            "auth pre-flight failed — nested `claude -p` workers cannot "
            "authenticate. Fix either path, then re-run:\n"
            "  * re-auth the interactive login:  claude auth login\n"
            "  * or set a headless token:        claude setup-token, then\n"
            "      security add-generic-password -a \"$USER\" "
            "-s claude-headless-token -w '<token>' -U\n"
            f"  (probe rc={result.returncode}; output: {blob[:200]!r})"
        )

    sys.exit(
        "auth pre-flight failed — live `agent -p` could not authenticate. "
        "Fix either path, then re-run:\n"
        "  * sign in to Cursor/agent again\n"
        "  * or export CURSOR_API_KEY for the worker environment\n"
        f"  (probe rc={result.returncode}; output: {blob[:200]!r})"
    )


def stage_skill_tree(
    sandbox: pathlib.Path,
    skill_dir: pathlib.Path,
    vendor: str,
    agent_files: list[pathlib.Path] | None = None,
) -> pathlib.Path:
    """Stage one skill tree plus optional agents into a vendor sandbox."""

    chosen = config(vendor)
    sandbox = pathlib.Path(sandbox)
    skill_dir = pathlib.Path(skill_dir)
    skill_file = skill_dir / "SKILL.md"
    if not skill_file.is_file():
        raise FileNotFoundError(f"SKILL.md not found under {skill_dir}")

    vendor_root = sandbox / _VENDOR_ROOTS[chosen.name]
    staged_skill_dir = vendor_root / "skills" / skill_dir.name
    staged_skill = staged_skill_dir / "SKILL.md"
    agents_root = vendor_root / "agents"

    # Create the vendor root first so a missing intermediate never races the
    # skills/ and agents/ mkdir calls, and so sandbox runners that block
    # creating a bare `.cursor` / `.claude` leaf fail with a clear path.
    vendor_root.mkdir(parents=True, exist_ok=True)
    (vendor_root / "skills").mkdir(parents=True, exist_ok=True)
    agents_root.mkdir(parents=True, exist_ok=True)

    if staged_skill_dir.exists():
        shutil.rmtree(staged_skill_dir)
    shutil.copytree(skill_dir, staged_skill_dir)

    stage_agents(sandbox, chosen.name, agent_files or [])

    return staged_skill


_AGENT_PREFIX_LINE_RE = re.compile(r"^([A-Z]+)_([A-Za-z0-9_-]+:.*)$")


def render_agent_frontmatter(text: str, vendor: str) -> str:
    """Render an agent file's frontmatter for one vendor, body unchanged.

    The rule mirrors ``rewrite_agent_frontmatter`` in
    ``deployment/deployment.sh``: an unprefixed line stays, the worker
    vendor's own uppercase prefix is stripped, and a line prefixed with any
    other deploy target is dropped together with its indented continuation
    block.
    """

    chosen = config(vendor)
    own = _VENDOR_AGENT_PREFIXES[chosen.name]
    in_frontmatter = False
    frontmatter_done = False
    skip_prefixed_block = False
    output: list[str] = []

    for line in text.splitlines():
        if not frontmatter_done and line == "---":
            output.append("---")
            if in_frontmatter:
                in_frontmatter = False
                frontmatter_done = True
            else:
                in_frontmatter = True
            continue

        if in_frontmatter:
            if skip_prefixed_block:
                if not line.strip() or line[:1].isspace():
                    continue
                skip_prefixed_block = False

            match = _AGENT_PREFIX_LINE_RE.match(line)
            if match:
                prefix, rest = match.group(1), match.group(2)
                if prefix == own:
                    output.append(rest)
                    continue
                if prefix in _KNOWN_AGENT_PREFIXES:
                    skip_prefixed_block = True
                    continue

        output.append(line)

    return "\n".join(output) + "\n"


def _split_agent_document(text: str) -> tuple[list[str], str]:
    """Split an agent file into frontmatter lines and body text."""

    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return [], text
    end = None
    for index in range(1, len(lines)):
        if lines[index].strip() == "---":
            end = index
            break
    if end is None:
        return [], text
    body_lines = lines[end + 1 :]
    while body_lines and not body_lines[0].strip():
        body_lines.pop(0)
    body = "\n".join(body_lines)
    if body_lines:
        body += "\n"
    return lines[1:end], body


def _frontmatter_entries(
    lines: list[str],
) -> list[tuple[str, str, list[str]]]:
    entries: list[tuple[str, str, list[str]]] = []
    current_block: list[str] | None = None
    for line in lines:
        match = re.match(r"^([A-Za-z0-9_-]+):\s*(.*)$", line)
        if match:
            key, value = match.group(1), match.group(2)
            block: list[str] = []
            entries.append((key, value, block))
            current_block = block
        elif current_block is not None and (
            not line.strip() or line[:1].isspace()
        ):
            current_block.append(line)
    return entries


def _tools_tokens(value: str, block: list[str]) -> set[str]:
    tokens: set[str] = set()

    def add_scalar(text: str) -> None:
        text = text.strip()
        if text.startswith("[") and text.endswith("]"):
            text = text[1:-1]
        for part in text.split(","):
            token = part.strip().strip('"').strip("'")
            if token:
                tokens.add(token)

    add_scalar(value)
    for line in block:
        stripped = line.strip()
        if stripped.startswith("-"):
            add_scalar(stripped[1:])
        elif stripped:
            add_scalar(stripped)
    return tokens


def _is_true(value: str) -> bool:
    return value.strip().strip('"').strip("'").lower() == "true"


def _is_deny(value: str) -> bool:
    return value.strip().strip('"').strip("'").lower() == "deny"


def _is_inherit_model(value: str) -> bool:
    return value.strip().strip('"').strip("'") == "inherit"


def render_opencode_agent(text: str) -> str:
    """Render a fixture agent in the OpenCode V2 frontmatter shape.

    Role inputs are read from the fixture's original frontmatter across every
    vendor prefix before prefixed keys are dropped, so a fixture such as
    ``readonly_checker`` with ``CURSOR_readonly`` and ``CLAUDE_tools`` still
    selects the read-only role. The emitted frontmatter carries only ``mode``,
    ``description``, ``model`` (when non-inherit), and ``permissions``.
    """

    frontmatter, body = _split_agent_document(text)
    entries = _frontmatter_entries(frontmatter)
    own_prefix = _VENDOR_AGENT_PREFIXES["deepseek"]
    mode: str | None = None
    description_lines: list[str] = []
    model: str | None = None
    read_only = False
    tools: set[str] = set()
    delegation_deny = False

    for key, value, block in entries:
        prefix: str | None = None
        base = key
        match = re.match(r"^([A-Z]+)_([A-Za-z0-9_-]+)$", key)
        if match and match.group(1) in _KNOWN_AGENT_PREFIXES:
            prefix, base = match.group(1), match.group(2)
        if base == "readonly":
            if _is_true(value):
                read_only = True
        elif base == "tools":
            tools |= _tools_tokens(value, block)
        elif base == "delegation":
            if _is_deny(value):
                delegation_deny = True
        elif base == "mode":
            if prefix is None or prefix == own_prefix:
                if mode is None:
                    mode = value.strip()
        elif base == "description":
            if prefix is None or prefix == own_prefix:
                if not description_lines:
                    description_lines = [value, *block]
        elif base == "model":
            if prefix is None or prefix == own_prefix:
                if model is None:
                    model = value.strip()

    lines: list[str] = ["---", f"mode: {mode or 'subagent'}"]
    if description_lines and description_lines[0].strip():
        lines.append(f"description: {description_lines[0]}")
        lines.extend(description_lines[1:])
    if model and not _is_inherit_model(model):
        lines.append(f"model: {model}")
    lines.append("permissions:")

    def rule(action: str, effect: str) -> None:
        lines.append(f"  - action: {action}")
        lines.append('    resource: "*"')
        lines.append(f"    effect: {effect}")

    if read_only:
        rule("edit", "deny")
        for action in ("read", "glob", "grep"):
            rule(action, "allow")
        rule("shell", "allow" if "Bash" in tools else "deny")
        for action in ("subagent", "skill", "execute"):
            rule(action, "deny")
    elif delegation_deny:
        for action in ("read", "glob", "grep", "edit", "shell"):
            rule(action, "allow")
        for action in ("skill", "subagent", "execute"):
            rule(action, "deny")
    else:
        for action in ("read", "glob", "grep", "edit", "shell", "skill", "subagent"):
            rule(action, "allow")

    lines.append("---")
    return "\n".join(lines) + "\n\n" + body


def stage_agents(
    workdir: pathlib.Path,
    vendor: str,
    agent_files: list[pathlib.Path] | None = None,
) -> list[pathlib.Path]:
    """Stage fixture agent files into the sandbox vendor agents directory.

    Each file's frontmatter is rendered for the worker's vendor and its body is
    copied unchanged. Claude and Cursor use ``render_agent_frontmatter``;
    DeepSeek uses ``render_opencode_agent`` for the OpenCode V2 shape.
    Discoverable agents that ``discover_artifacts`` names go through the deploy
    script's rendering instead. This helper is the minimal post micro-deploy
    path for fixture agents that are not among those names.
    """

    chosen = config(vendor)
    workdir = pathlib.Path(workdir)
    vendor_root = workdir / _VENDOR_ROOTS[chosen.name]
    agents_root = vendor_root / "agents"
    vendor_root.mkdir(parents=True, exist_ok=True)
    agents_root.mkdir(parents=True, exist_ok=True)
    staged: list[pathlib.Path] = []
    for agent_file in agent_files or []:
        agent_path = pathlib.Path(agent_file)
        if not agent_path.is_file():
            raise FileNotFoundError(f"agent file not found: {agent_path}")
        dest = agents_root / agent_path.name
        if chosen.name == "deepseek":
            rendered = render_opencode_agent(agent_path.read_text())
        else:
            rendered = render_agent_frontmatter(
                agent_path.read_text(), chosen.name
            )
        dest.write_text(rendered)
        shutil.copystat(agent_path, dest)
        staged.append(dest)
    return staged


def _claude_worker_env() -> dict[str, str]:
    """Return an env dict for a nested `claude -p` worker.

    A host `CLAUDE_CODE_EFFORT_LEVEL` would override the `--effort` flag the
    runner passes, while the cache key and run records name the flag's level,
    so the worker never inherits it.
    """

    env = os.environ.copy()
    env.pop("CLAUDECODE", None)
    env.pop("CLAUDE_CODE_EFFORT_LEVEL", None)
    env.pop("CLAUDE_CODE_SDK_HAS_OAUTH_REFRESH", None)
    env.pop("CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH", None)
    if not env.get("CLAUDE_CODE_OAUTH_TOKEN"):
        try:
            token = subprocess.run(
                [
                    "security",
                    "find-generic-password",
                    "-s",
                    "claude-headless-token",
                    "-w",
                ],
                capture_output=True,
                text=True,
                timeout=10,
            ).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            token = ""
        if token:
            env["CLAUDE_CODE_OAUTH_TOKEN"] = token
    return env
