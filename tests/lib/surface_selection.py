#!/usr/bin/env python3
"""Changed-surface selection for the deterministic test gate.

The pure mapping lives in ``select_surfaces``: it takes the changed paths,
the discovered harness names, the package set, and the skill -> harnesses
relation, and returns the selected harnesses and packages, whether lint runs,
whether the full gate is forced, and the forcing reason. The CLI ``report``
subcommand discovers those inputs from the repository and prints the fixed
selection report the gate and Makefile read.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import subprocess
import sys
from dataclasses import dataclass

FULL_PREFIX_RULES = (
    ("tests/lib/", "tests/lib"),
    ("scripts/", "scripts"),
)
FULL_EXACT_RULES = {
    "tests/run_all.sh": "tests/run_all.sh",
    "Makefile": "Makefile",
    "toolchain.conf": "toolchain.conf",
}
WORKSPACE_CONFIG_FILES = {"package.json", "bun.lock", "tsconfig.json"}
DOC_SUFFIXES = (".md", ".mdc")
GATE_PACKAGE_JSON = pathlib.Path("harness-plugins/opencode_v2/package.json")


@dataclass(frozen=True)
class Selection:
    harnesses: tuple[str, ...]
    packages: tuple[str, ...]
    lint: bool
    forced: bool
    reason: str | None


def _full(harnesses, packages, reason):
    return Selection(
        harnesses=tuple(sorted(set(harnesses))),
        packages=tuple(sorted(set(packages))),
        lint=True,
        forced=True,
        reason=reason,
    )


def _is_docs(path: str) -> bool:
    return path.endswith(DOC_SUFFIXES) or path.startswith("docs/")


def select_surfaces(
    changed_paths,
    harnesses,
    packages,
    skill_harnesses,
) -> Selection:
    """Map changed paths to selected harnesses and packages, fail-safe.

    Every input is supplied by the caller, so this function reads no
    repository. Rules are prefix-only and the first match per path wins.
    """
    harness_set = set(harnesses)
    package_set = set(packages)
    changed = sorted(set(changed_paths))

    if not changed:
        return _full(harness_set, package_set, "empty-changed-set")

    selected_harnesses: set[str] = set()
    selected_packages: set[str] = set()
    all_docs = True
    forced_reason: str | None = None

    for path in changed:
        if path in FULL_EXACT_RULES:
            forced_reason = forced_reason or FULL_EXACT_RULES[path]
            continue
        matched_prefix = False
        for prefix, reason in FULL_PREFIX_RULES:
            if path.startswith(prefix):
                forced_reason = forced_reason or reason
                matched_prefix = True
                break
        if matched_prefix:
            continue

        parts = path.split("/")

        if len(parts) >= 3 and parts[0] == "tests":
            name = parts[1]
            if name in harness_set:
                selected_harnesses.add(name)
                all_docs = False
            else:
                forced_reason = forced_reason or "unknown-path"
            continue

        if len(parts) >= 2 and parts[0] == "deployment":
            if "deployment" in harness_set:
                selected_harnesses.add("deployment")
                all_docs = False
            else:
                forced_reason = forced_reason or "unknown-path"
            continue

        if len(parts) >= 2 and parts[0] == "harness-plugins":
            if (
                len(parts) == 3
                and parts[2] in WORKSPACE_CONFIG_FILES
            ):
                selected_packages.update(package_set)
                all_docs = False
                continue
            if len(parts) >= 4:
                package = parts[2]
                if package in package_set:
                    selected_packages.add(package)
                    all_docs = False
                else:
                    forced_reason = forced_reason or "unknown-path"
                continue
            if _is_docs(path):
                continue
            forced_reason = forced_reason or "unknown-path"
            continue

        if len(parts) >= 5 and parts[0] == "plugins" and parts[2] == "skills":
            skill = parts[3]
            related = set(skill_harnesses.get(skill, ()))
            if len(related) > 1:
                forced_reason = forced_reason or "shared-skill"
                continue
            if len(related) == 1:
                selected_harnesses.add(next(iter(related)))
                all_docs = False
            elif skill in harness_set:
                selected_harnesses.add(skill)
                all_docs = False
            else:
                forced_reason = forced_reason or "skill-without-harness"
            continue

        if len(parts) >= 2 and parts[0] == "plugins":
            forced_reason = forced_reason or "plugin"
            continue

        if len(parts) >= 2 and parts[0] == "styles":
            forced_reason = forced_reason or "styles"
            continue

        if _is_docs(path):
            continue

        forced_reason = forced_reason or "unknown-path"

    if forced_reason is not None:
        return _full(harness_set, package_set, forced_reason)

    if not selected_harnesses and not selected_packages:
        if all_docs:
            return Selection(
                harnesses=(),
                packages=(),
                lint=True,
                forced=False,
                reason=None,
            )
        return _full(harness_set, package_set, "no-selection")

    return Selection(
        harnesses=tuple(sorted(selected_harnesses)),
        packages=tuple(sorted(selected_packages)),
        lint=True,
        forced=False,
        reason=None,
    )


def _git(root: pathlib.Path, args: list[str], binary: bool = False):
    return subprocess.run(
        ["git", *args],
        cwd=root,
        capture_output=True,
        text=not binary,
    )


def _git_text(root: pathlib.Path, args: list[str]) -> str | None:
    proc = _git(root, args)
    if proc.returncode != 0:
        return None
    return proc.stdout.strip()


def discover_harnesses(root: pathlib.Path) -> list[str]:
    tests = root / "tests"
    if not tests.is_dir():
        return []
    names = []
    for entry in sorted(tests.iterdir()):
        if not entry.is_dir() or entry.name == "lib":
            continue
        if (
            (entry / "run_all.sh").is_file()
            or (entry / "script_tests" / "run.sh").is_file()
            or (entry / "evals" / "test_run.py").is_file()
            or (entry / "evals" / "test_grade.py").is_file()
        ):
            names.append(entry.name)
    return names


def discover_packages(root: pathlib.Path) -> list[str]:
    manifest = root / GATE_PACKAGE_JSON
    if not manifest.is_file():
        return []
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    workspaces = data.get("workspaces", [])
    if not isinstance(workspaces, list):
        return []
    return sorted(name for name in workspaces if isinstance(name, str))


def _skill_dirs(root: pathlib.Path) -> dict[str, str]:
    """Map skill name to its plugins/<plugin>/skills/<skill> directory path."""
    skills: dict[str, str] = {}
    plugins = root / "plugins"
    if not plugins.is_dir():
        return skills
    for plugin in sorted(plugins.iterdir()):
        if not plugin.is_dir():
            continue
        skills_dir = plugin / "skills"
        if not skills_dir.is_dir():
            continue
        for skill in sorted(skills_dir.iterdir()):
            if skill.is_dir():
                skills[skill.name] = f"plugins/{plugin.name}/skills/{skill.name}"
    return skills


def _declared_skill_names(text: str) -> set[str]:
    """Skill names a harness declares in its evals.json."""
    try:
        data = json.loads(text)
    except ValueError:
        return set()
    names: set[str] = set()
    stack = [data]
    while stack:
        item = stack.pop()
        if isinstance(item, dict):
            for key, value in item.items():
                if key in ("skill", "skill_name") and isinstance(value, str):
                    names.add(value)
                elif isinstance(value, (dict, list)):
                    stack.append(value)
        elif isinstance(item, list):
            stack.extend(item)
    return names


def discover_skill_harnesses(
    root: pathlib.Path, harnesses: list[str]
) -> dict[str, list[str]]:
    skills = _skill_dirs(root)
    relation: dict[str, list[str]] = {name: [] for name in skills}
    if not skills:
        return relation
    patterns = {
        name: re.compile(
            r"(?<![A-Za-z0-9_-])" + re.escape(path) + r"(?![A-Za-z0-9_-])"
        )
        for name, path in skills.items()
    }
    declared_relation: dict[str, list[str]] = {name: [] for name in skills}
    path_relation: dict[str, list[str]] = {name: [] for name in skills}
    for harness in harnesses:
        listed = _git(
            root,
            [
                "ls-files",
                "--",
                f"tests/{harness}",
            ],
        )
        if listed.returncode != 0:
            continue
        for rel in sorted(set(listed.stdout.splitlines())):
            if not rel:
                continue
            file_path = root / rel
            try:
                text = file_path.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            declared = (
                _declared_skill_names(text)
                if file_path.name == "evals.json"
                else set()
            )
            for skill in declared:
                if skill in declared_relation:
                    declared_relation[skill].append(harness)
            for skill, path_pattern in patterns.items():
                if path_pattern.search(text):
                    path_relation[skill].append(harness)
    for skill in relation:
        chosen = set(declared_relation[skill]) | set(path_relation[skill])
        relation[skill] = sorted(chosen)
    return relation


def _resolve_default_branch(root: pathlib.Path, remote: str) -> str | None:
    symref = _git_text(
        root, ["symbolic-ref", "--quiet", f"refs/remotes/{remote}/HEAD"]
    )
    if symref:
        prefix = f"refs/remotes/{remote}/"
        if symref.startswith(prefix):
            return symref[len(prefix):]
    for candidate in ("main", "master"):
        exists = _git(
            root,
            [
                "show-ref",
                "--verify",
                "--quiet",
                f"refs/remotes/{remote}/{candidate}",
            ],
        )
        if exists.returncode == 0:
            return candidate
    return None


def _changed_paths(root: pathlib.Path, base: str) -> list[str]:
    paths: set[str] = set()
    diff = _git(
        root,
        ["diff", "--name-only", "--no-renames", "-z", base],
        binary=True,
    )
    if diff.returncode == 0:
        for item in diff.stdout.split(b"\0"):
            if item:
                paths.add(item.decode("utf-8", errors="surrogateescape"))
    others = _git(
        root,
        ["ls-files", "--others", "--exclude-standard", "-z"],
        binary=True,
    )
    if others.returncode == 0:
        for item in others.stdout.split(b"\0"):
            if item:
                paths.add(item.decode("utf-8", errors="surrogateescape"))
    return sorted(paths)


def resolve_changed(
    root: pathlib.Path, explicit_base: str | None
) -> tuple[str | None, list[str], str | None]:
    """Return (base commit, changed paths, forcing reason or None)."""
    current = _git_text(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])
    upstream = _git_text(
        root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]
    )
    if upstream and "/" in upstream:
        remote = upstream.split("/", 1)[0]
    else:
        remote = "origin"
    default_branch = _resolve_default_branch(root, remote)
    on_default = (
        default_branch is not None
        and current is not None
        and current == default_branch
    )

    base: str | None = None
    if explicit_base:
        target = explicit_base
        base = _git_text(root, ["merge-base", "HEAD", target])
    else:
        if default_branch is not None:
            target = upstream or f"{remote}/{default_branch}"
            base = _git_text(root, ["merge-base", "HEAD", target])

    changed = _changed_paths(root, base) if base else []
    if on_default:
        reason = "default-branch"
    elif explicit_base:
        reason = None if base else "base-unresolved"
    elif default_branch is None or base is None:
        reason = "base-unresolved"
    else:
        reason = None
    return base, changed, reason


def _report_lines(
    base: str | None,
    changed: list[str],
    selection: Selection,
) -> list[str]:
    lines = [f"base: {base if base else 'unresolved'}"]
    lines.extend(f"changed: {path}" for path in changed)
    lines.append(
        "harness: "
        + (",".join(selection.harnesses) if selection.harnesses else "none")
    )
    lines.append(
        "packages: "
        + (",".join(selection.packages) if selection.packages else "none")
    )
    lines.append("lint: yes")
    lines.append(f"forced: {selection.reason if selection.forced else 'none'}")
    return lines


def report(root: pathlib.Path, mode: str, explicit_base: str | None) -> list[str]:
    harnesses = discover_harnesses(root)
    packages = discover_packages(root)
    skill_harnesses = discover_skill_harnesses(root, harnesses)
    base, changed, git_reason = resolve_changed(root, explicit_base)

    if mode == "all":
        selection = _full(harnesses, packages, "all")
    else:
        selection = select_surfaces(
            changed, harnesses, packages, skill_harnesses
        )
        if git_reason is not None:
            selection = _full(harnesses, packages, git_reason)
    return _report_lines(base, changed, selection)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    report_parser = sub.add_parser("report")
    report_parser.add_argument("--mode", choices=("changed", "all"), required=True)
    report_parser.add_argument("--base", default=None)
    args = parser.parse_args(argv)

    root = pathlib.Path.cwd()
    if args.command == "report":
        for line in report(root, args.mode, args.base):
            print(line)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
