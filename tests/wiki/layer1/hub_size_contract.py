#!/usr/bin/env python3
"""Contract checks for the wiki hub's loaded-content size and moved references.

The wiki hub `SKILL.md` must load in full under the harness output cap, so it
stays at or below 40,000 bytes. The large core-operation blocks moved out of
it must live in the reference files the hub points at, with their full body
and load-bearing content intact. A fixture copy of the pre-fix oversized hub
proves the check fails on the defect it exists to catch.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[2]
WIKI_DIR = REPO_ROOT / "plugins/knowledge_management/skills/wiki"
HUB = WIKI_DIR / "SKILL.md"
REFS = WIKI_DIR / "references"
PREFIX_HUB_FIXTURE = SCRIPT_DIR / "fixtures/hub_size_prefix_hub.md"
HUB_MAX_BYTES = 40000

# Each moved block, the reference file that owns it, and phrases that prove
# the block's body arrived whole rather than as a stub or pointer.
MOVED_BLOCKS = {
    "evidence_change_propagation": {
        "file": "references/propagation.md",
        "markers": [
            "A source or claim change closes over the wiki before it is done.",
            "Never pipe `propagation.py` output through `tail`, `head`, `awk`",
            "<propagation_report>",
        ],
    },
    "ingest": {
        "file": "references/ingest.md",
        "markers": [
            "<capture_raw_source>",
            "<write_or_update_pages>",
            "<non_canonical_raw_artifact_ingestion>",
            "<close_propagation>",
            "**Bulk ingest**",
        ],
    },
    "write_or_update_pages": {
        "file": "references/ingest.md",
        "markers": [
            "**Updating existing pages**: always bump the `updated` date.",
            "**Claim-correcting updates close over the wiki.**",
            "**Page thresholds.**",
        ],
    },
    "non_canonical_raw_artifact_ingestion": {
        "file": "references/ingest.md",
        "markers": [
            "**Capture a non-canonical artifact before a page draws on it.**",
        ],
    },
    "close_propagation": {
        "file": "references/ingest.md",
        "markers": ["**Close the change over the wiki.**"],
    },
    "capture_procedure": {
        "file": "references/capture_procedure.md",
        "markers": ["**Name the rule.**", "**Strip the instance.**"],
    },
    "query": {
        "file": "references/query.md",
        "markers": ["**File the answer back on the three-page-or-novel-reasoning trigger.**"],
    },
    "archive": {
        "file": "references/archive.md",
        "markers": ["Create `_archive/` if it doesn't exist"],
    },
    "lint_and_audit": {
        "file": "references/lint_and_audit.md",
        "markers": [
            "**Broad audits: spawn the `auto_shaper_wiki` agent.**",
            "**Narrow inline checks: run",
            "**Inline iteration loop.**",
        ],
    },
    "operational_discipline": {
        "file": "references/operational_discipline.md",
        "markers": [
            "**Every new heading carries a timestamp.**",
            "**Both records move only over pages read in full.**",
        ],
    },
    "pitfalls": {
        "file": "references/pitfalls.md",
        "markers": [
            "**Propagate to the empty frontier.**",
            "**Rotate the log at 500 entries**",
        ],
    },
}

REFERENCE_FILES = sorted({spec["file"] for spec in MOVED_BLOCKS.values()})

# Blocks that must not appear inline in the hub. `operational_discipline` and
# `pitfalls` keep a short pointer wrapper under the same tag in the hub; the
# rest carry no wrapper there.
INLINE_FORBIDDEN = {
    "evidence_change_propagation",
    "ingest",
    "write_or_update_pages",
    "non_canonical_raw_artifact_ingestion",
    "close_propagation",
    "capture_procedure",
    "query",
    "archive",
    "lint_and_audit",
}


def block(text: str, name: str) -> str:
    """Return a block's body, whether the tag spans lines or sits inline."""
    multiline = re.search(rf"(?m)^\s*<{name}>\n(.*?)\n\s*</{name}>", text, re.DOTALL)
    if multiline:
        return multiline.group(1)
    inline = re.search(rf"(?m)^\s*<{name}>(.*?)</{name}>\s*$", text)
    if inline:
        return inline.group(1)
    raise AssertionError(f"missing <{name}> block")


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def content_problems(name: str, body: str) -> list[str]:
    spec = MOVED_BLOCKS[name]
    return [
        f"<{name}> block in {spec['file']} is missing content marker: {marker}"
        for marker in spec["markers"]
        if marker not in body
    ]


def hub_problems(hub_text: str) -> list[str]:
    problems: list[str] = []
    size = len(hub_text.encode("utf-8"))
    if size > HUB_MAX_BYTES:
        problems.append(
            f"wiki hub is {size} bytes, above the {HUB_MAX_BYTES}-byte ceiling"
        )
    for name, spec in MOVED_BLOCKS.items():
        if name in INLINE_FORBIDDEN and re.search(rf"(?m)^\s*<{name}>", hub_text):
            problems.append(f"hub still carries an inline <{name}> block")
        if spec["file"] not in hub_text:
            problems.append(f"hub pointer does not name {spec['file']}")
    return problems


def reference_problems(refs_dir: Path) -> list[str]:
    problems: list[str] = []
    cache: dict[str, str] = {}
    for name, spec in MOVED_BLOCKS.items():
        rel = spec["file"]
        path = refs_dir.parent / rel
        if not path.is_file():
            problems.append(f"missing reference file: {rel}")
            continue
        text = cache.setdefault(rel, path.read_text(encoding="utf-8"))
        try:
            body = block(text, name)
        except AssertionError:
            problems.append(f"{rel} is missing the full <{name}> block")
            continue
        problems.extend(content_problems(name, body))
    return problems


def tree_problems(hub_text: str, refs_dir: Path) -> list[str]:
    return hub_problems(hub_text) + reference_problems(refs_dir)


def expect_fail(problems: list[str], needle: str, label: str) -> None:
    if not any(needle in problem for problem in problems):
        raise AssertionError(
            f"self-test: {label} did not report {needle!r} (got {problems!r})"
        )


def self_test() -> None:
    require(block("x\n<a>\nbody\n</a>\n", "a") == "body", "multiline block parser failed")
    require(block("x\n<a>inline</a>\n", "a") == "inline", "inline block parser failed")
    stub_problems = content_problems("write_or_update_pages", "")
    require(
        any("Updating existing pages" in problem for problem in stub_problems),
        "content check accepts an empty moved block",
    )

    fixture = PREFIX_HUB_FIXTURE.read_text(encoding="utf-8")
    problems = tree_problems(fixture, REFS)
    expect_fail(problems, "byte ceiling", "the pre-fix oversized hub fixture")
    expect_fail(problems, "inline <ingest> block", "the pre-fix oversized hub fixture")
    expect_fail(
        problems,
        "inline <evidence_change_propagation> block",
        "the pre-fix oversized hub fixture",
    )


def main() -> int:
    self_test()
    hub_text = HUB.read_text(encoding="utf-8")
    problems = tree_problems(hub_text, REFS)
    require(not problems, "; ".join(problems))
    print(
        f"wiki hub size contract: PASS ({len(hub_text.encode('utf-8'))} bytes, "
        f"{len(REFERENCE_FILES)} reference files, {len(MOVED_BLOCKS)} moved blocks)"
    )
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
