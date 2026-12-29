#!/usr/bin/env python3
"""prior_art_scan.py — deterministic Tier 1 prior-art gate for task creation.

Scans ``tasks/`` and ``tasks/archive/`` for the supplied distinctive terms and
reports every Tier 1 hit. Without ``--decision`` the run is a pre-call: it
reports hits and exits 1 on any hit so the caller escalates to Tier 2
classification, and exits 0 only when the scan finds no hit.

With ``--decision`` the caller supplies the recorded overlap classification at
a transient path. The record is four ``key: value`` lines:

    hit: tasks/archive/<name>.md   # relative to the project root (tasks root's parent)
    class: <overlap class>         # one of the base <prior_art> Tier 2 classes
    relatedness: related|incidental
    choice: <user choice>          # the fixed literal `proceed` for a Novel class

A ``Novel`` hit marked ``incidental`` (or carrying no ``related`` mark) exits 0
without a cross-link. A hit marked ``related`` — ``Novel`` or non-``Novel`` —
requires ``--task-file`` naming the staged draft, whose ``## Context`` section
must carry a markdown link resolving to the matched hit from the draft's final
``tasks/<scope>_<name>.md`` location. A non-``Novel`` hit marked ``incidental``
exits 1, because that mark is defined only for a keyword-overlap-only Novel hit.

Exit codes:
    0  no hits, --help, or a hit that may proceed
    1  pre-call hits, or a missing/malformed/mismatched decision record, or a
       related hit whose staged draft lacks the Context cross-link
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
DISCOVER_SCRIPT = SCRIPT_DIR / "discover_tasks.sh"

OVERLAP_CLASSES = (
    "Novel",
    "Already an open task",
    "Partially covered",
    "Already implemented",
    "Already deferred",
)
DECISION_KEYS = ("hit", "class", "relatedness", "choice")
RELATEDNESS_VALUES = ("related", "incidental")


def _load_lint_module():
    """Load the sibling lint.py for its markdown link parser."""
    if str(SCRIPT_DIR) not in sys.path:
        sys.path.insert(0, str(SCRIPT_DIR))
    import lint  # type: ignore

    return lint


def discover_tasks() -> Path:
    if not DISCOVER_SCRIPT.exists():
        sys.exit(f"discovery script missing: {DISCOVER_SCRIPT}")
    result = subprocess.run(
        [str(DISCOVER_SCRIPT)], capture_output=True, text=True, check=False,
    )
    path = result.stdout.strip()
    if not path:
        sys.exit("discover_tasks.sh produced no path")
    return Path(path)


def iter_task_files(tasks_root: Path) -> list[Path]:
    files: list[Path] = []
    for directory in (tasks_root, tasks_root / "archive"):
        if directory.is_dir():
            files.extend(
                sorted(p for p in directory.iterdir()
                       if p.is_file() and p.suffix == ".md")
            )
    return files


def find_hits(tasks_root: Path, terms: list[str]) -> list[Path]:
    lowered = [t.lower() for t in terms if t.strip()]
    if not lowered:
        return []
    hits: list[Path] = []
    for page in iter_task_files(tasks_root):
        try:
            content = page.read_text(encoding="utf-8").lower()
        except OSError:
            content = ""
        name = page.name.lower()
        if any(term in content or term in name for term in lowered):
            hits.append(page)
    return hits


def parse_decision(path: Path) -> tuple[dict[str, str] | None, str | None]:
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        return None, f"decision record unreadable: {exc}"
    record: dict[str, str] = {}
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if ":" not in line:
            return None, f"malformed decision line: {raw!r}"
        key, value = line.split(":", 1)
        key = key.strip()
        value = value.strip()
        if key in record:
            return None, f"duplicate decision key: {key}"
        record[key] = value
    if set(record) != set(DECISION_KEYS):
        return None, (
            "decision record must carry exactly the keys "
            + ", ".join(DECISION_KEYS)
        )
    for key in DECISION_KEYS:
        if not record[key]:
            return None, f"decision record has empty {key}"
    if record["class"] not in OVERLAP_CLASSES:
        return None, f"unknown overlap class: {record['class']!r}"
    if record["relatedness"] not in RELATEDNESS_VALUES:
        return None, f"unknown relatedness: {record['relatedness']!r}"
    return record, None


def context_section(body: str) -> str:
    lines = body.splitlines()
    start = None
    for index, line in enumerate(lines):
        if line.strip().lower() == "## context":
            start = index + 1
            break
    if start is None:
        return ""
    section: list[str] = []
    for line in lines[start:]:
        if line.startswith("## "):
            break
        section.append(line)
    return "\n".join(section)


def context_links_hit(
    task_file: Path,
    tasks_root: Path,
    hit: Path,
) -> bool:
    try:
        text = task_file.read_text(encoding="utf-8")
    except OSError:
        return False
    context = context_section(text)
    if not context:
        return False
    # Reference definitions may live anywhere in the body; append them so a
    # reference-style link inside Context resolves.
    definitions = "\n".join(
        line for line in text.splitlines()
        if line.lstrip().startswith("[") and "]:" in line
    )
    combined = context + "\n\n" + definitions
    lint = _load_lint_module()
    scrubbed = "\n".join(lint._scrub_code(combined))
    project_root = tasks_root.parent.resolve()
    final_page = tasks_root / task_file.name
    hit_resolved = hit.resolve()
    for _label, raw_target in lint.iter_markdown_links(scrubbed):
        target = lint._normalize_local_link_destination(raw_target)
        if target is None:
            continue
        if target.startswith("/"):
            absolute = Path(target).resolve()
            if absolute.exists():
                if absolute == hit_resolved:
                    return True
                continue
            target = target.lstrip("/")
            if not target:
                continue
        from_page = (final_page.parent / target).resolve()
        if from_page == hit_resolved:
            return True
        from_root = (project_root / target).resolve()
        if from_root == hit_resolved:
            return True
    return False


def main() -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Deterministic Tier 1 prior-art scan over tasks/ and "
            "tasks/archive/. Exits 1 on a Tier 1 hit in a pre-call (no "
            "--decision), and validates the recorded overlap classification "
            "and cross-link when --decision is supplied."
        ),
    )
    parser.add_argument(
        "--terms",
        action="append",
        default=[],
        metavar="TERM",
        help="Distinctive term to scan for (repeatable, case-insensitive).",
    )
    parser.add_argument(
        "--class",
        dest="overlap_class",
        metavar="CLASS",
        help="Overlap class from the base <prior_art> Tier 2 vocabulary: "
        + ", ".join(OVERLAP_CLASSES)
        + ".",
    )
    parser.add_argument(
        "--tasks-root",
        metavar="PATH",
        help="Tasks root to scan (defaults to the project's tasks/ resolved "
        "through discover_tasks.sh).",
    )
    parser.add_argument(
        "--decision",
        metavar="PATH",
        help="Transient decision record carrying hit, class, relatedness, "
        "and choice.",
    )
    parser.add_argument(
        "--task-file",
        metavar="PATH",
        help="Staged draft of the new task file, written at a transient path; "
        "its ## Context is checked for the cross-link when related.",
    )
    args = parser.parse_args()

    tasks_root = (
        Path(args.tasks_root).resolve()
        if args.tasks_root
        else discover_tasks().resolve()
    )
    project_root = tasks_root.parent.resolve()

    hits = find_hits(tasks_root, args.terms)
    if not hits:
        print("No Tier 1 hits.")
        return 0

    hit_by_rel: dict[str, Path] = {}
    for hit in hits:
        try:
            rel = hit.resolve().relative_to(project_root).as_posix()
        except ValueError:
            rel = hit.resolve().as_posix()
        hit_by_rel[rel] = hit
        print(f"Tier 1 hit: {rel}")

    if args.decision is None:
        print(
            "Tier 1 hits found; escalate to Tier 2 classification and re-run "
            "with --decision and --task-file."
        )
        return 1

    if args.overlap_class is None:
        print("FAIL: --decision requires --class", file=sys.stderr)
        return 1
    if args.overlap_class not in OVERLAP_CLASSES:
        print(
            f"FAIL: unknown overlap class: {args.overlap_class!r}",
            file=sys.stderr,
        )
        return 1

    record, error = parse_decision(Path(args.decision))
    if error is not None:
        print(f"FAIL: {error}", file=sys.stderr)
        return 1
    assert record is not None

    if record["class"] != args.overlap_class:
        print(
            f"FAIL: decision class {record['class']!r} does not match "
            f"supplied --class {args.overlap_class!r}",
            file=sys.stderr,
        )
        return 1

    hit_rel = record["hit"]
    hit_path = (project_root / hit_rel).resolve()
    matched = hit_by_rel.get(hit_rel)
    if matched is None or matched.resolve() != hit_path:
        print(
            f"FAIL: decision hit {hit_rel!r} does not match any found Tier 1 "
            "hit",
            file=sys.stderr,
        )
        return 1

    overlap_class = record["class"]
    relatedness = record["relatedness"]

    if overlap_class == "Novel":
        if record["choice"] != "proceed":
            print(
                "FAIL: a Novel decision record carries choice: proceed",
                file=sys.stderr,
            )
            return 1
        if relatedness == "incidental":
            print(f"Proceeding with Novel hit: {hit_rel} (incidental).")
            return 0
        # related: falls through to the cross-link check.
    else:
        if relatedness == "incidental":
            print(
                "FAIL: incidental is defined only for a Novel hit; "
                f"{overlap_class!r} requires related",
                file=sys.stderr,
            )
            return 1

    # Any hit marked related (Novel or non-Novel) needs the staged draft's
    # ## Context to link the matched hit.
    if not args.task_file:
        print(
            "FAIL: a related hit requires --task-file naming the staged draft",
            file=sys.stderr,
        )
        return 1
    task_file = Path(args.task_file)
    if not task_file.is_file():
        print(f"FAIL: staged task draft missing: {task_file}", file=sys.stderr)
        return 1
    if not context_links_hit(task_file, tasks_root, matched):
        print(
            "FAIL: staged draft's ## Context does not link the matched hit "
            f"{hit_rel} from its final tasks/ location",
            file=sys.stderr,
        )
        return 1
    print(
        f"Proceeding with {overlap_class} hit: {hit_rel} (related, linked)."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
