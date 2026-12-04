#!/usr/bin/env python3
"""Contract checks for the wiki propagation-closure wiring.

The three wiki write paths are prose executed by an agent, so the Layer 1
harness pins the load-bearing prompt surface: the import, wrapup, and audit
flows must each run the closure the hub's `<evidence_change_propagation>` rule
defines, re-lint the repaired pages, and record every page the closure changed.
A self-test proves the checks fail on the defects they exist to catch.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[2]
SKILLS = REPO_ROOT / "plugins/knowledge_management/skills"
AGENT = REPO_ROOT / "plugins/knowledge_management/agents/auto_shaper_wiki.md"


def block(text: str, name: str) -> str:
    """Return a block's content, whether the tag spans lines or sits inline."""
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


def flat(text: str) -> str:
    return re.sub(r"\s+", " ", text)


def ordered(text: str, *needles: str) -> bool:
    at = -1
    for needle in needles:
        found = text.find(needle, at + 1)
        if found == -1:
            return False
        at = found
    return True


def check_import(text: str) -> None:
    steps = block(text, "steps")
    final = re.findall(r"(?m)^\s*<step>(.*?)</step>\s*$", steps, re.DOTALL)[-1]
    final_flat = flat(final)
    require(
        ordered(
            final_flat,
            "route each item",
            "run the propagation closure",
            "re-run",
            "finalize",
        ),
        "wiki_import final step is not route -> lint -> closure -> re-lint -> finalize",
    )
    require(
        "evidence_change_propagation" in final,
        "wiki_import final step does not cite the propagation rule",
    )
    require(
        'lint.py" "$WIKI"' in final,
        "wiki_import final step does not re-lint the repaired pages",
    )
    require(
        "pre-rewrite" in block(text, "capture_raw"),
        "wiki_import capture_raw does not record pre-rewrite fingerprints",
    )
    handoff = flat(block(text, "capture_raw_mid_conversation"))
    require(
        "calling flow" in handoff and "runs the closure" in handoff,
        "wiki_import mid-conversation handoff does not name the closure runner",
    )
    require(
        "never runs the propagation closure itself" in handoff,
        "wiki_import mid-conversation block claims to run the closure itself",
    )


def check_wrapup(text: str) -> None:
    steps = block(text, "steps")
    final = re.findall(r"(?m)^\s*<step>(.*?)</step>\s*$", steps, re.DOTALL)[-1]
    final_flat = flat(final)
    require(
        "approved EXTEND" in final,
        "wiki_wrapup final step does not name its seeding event",
    )
    require(
        "pre-edit" in final,
        "wiki_wrapup final step does not snapshot the pre-edit page",
    )
    require(
        "evidence_change_propagation" in final,
        "wiki_wrapup final step does not cite the propagation rule",
    )
    require(
        'lint.py" "$WIKI"' in final,
        "wiki_wrapup final step does not re-lint the repaired pages",
    )
    require(
        ordered(final_flat, "route each item", "run the propagation closure", "finalize"),
        "wiki_wrapup final step is not route -> closure -> re-lint -> finalize",
    )
    require(
        "CONFLICT" in final_flat,
        "wiki_wrapup final step does not cover an approved CONFLICT resolution",
    )
    require(
        "CONFLICT" in flat(block(text, "validation")),
        "wiki_wrapup validation does not cover an approved CONFLICT resolution",
    )


def check_agent(text: str) -> None:
    assess = block(text, "assess")
    remediate = block(text, "remediate")
    verify = block(text, "verify")
    require("<propagation_closure>" in assess, "agent has no <propagation_closure> assess block")
    require(
        "<execute_propagation_closure>" in remediate,
        "agent has no <execute_propagation_closure> remediate block",
    )
    require(
        "<verify_propagation_closure>" in verify,
        "agent has no <verify_propagation_closure> verify block",
    )
    gate = flat(block(text, "verify_propagation_closure"))
    require(
        "over every page visited" in gate,
        "agent verify block does not cover every page visited",
    )
    require(
        "references/propagation.md" in block(text, "read_canonical_references"),
        "agent canonical references do not name references/propagation.md",
    )
    scoped = flat(block(text, "confirmed_findings_scope"))
    require(
        "computes the closure graph" in scoped,
        "scoped-run section does not name the closure graph computation",
    )
    require(
        "without reading the bodies of dependents" in scoped,
        "scoped-run section reads dependent bodies outside the listed set",
    )
    require(
        "findings left unfixed" in scoped,
        "scoped-run section does not send out-of-scope dependents to findings left unfixed",
    )
    require(
        "closure-repaired" in block(text, "append_audit_log_entry"),
        "append_audit_log_entry omits closure-repaired pages",
    )
    require(
        "closure-repaired" in block(text, "report_changes"),
        "report_changes omits closure-repaired pages",
    )


def check_hub(text: str) -> None:
    write = flat(block(text, "write_or_update_pages"))
    require(
        "Claim-correcting updates close over the wiki" in write,
        "hub <write_or_update_pages> has no claim-correcting update closure bullet",
    )
    require(
        "pre-edit body" in write and "changed spans" in write,
        "hub claim-correcting update bullet does not seed the closure from the changed spans",
    )
    propagation = flat(block(text, "evidence_change_propagation"))
    require(
        "ordinary-update path" in propagation,
        "hub <evidence_change_propagation> does not name the ordinary-update path",
    )
    require(
        "split path in" in propagation and "<write_or_update_pages>" in propagation,
        "hub <evidence_change_propagation> no longer names the split path",
    )


def self_test() -> None:
    require(block("x\n<a>\nbody\n</a>\n", "a") == "body", "multiline block parser failed")
    require(block("x\n<a>inline</a>\n", "a") == "inline", "inline block parser failed")
    require(ordered("a b c", "a", "b", "c"), "ordered accepts a correct order")
    require(not ordered("a c b", "a", "b", "c"), "ordered accepts a broken order")
    broken = "<steps>\n<step>broken</step>\n</steps>\n"
    for check in (check_import, check_wrapup, check_hub, check_agent):
        try:
            check(broken)
        except AssertionError:
            pass
        else:
            raise AssertionError(f"{check.__name__} accepts a broken text")


def main() -> int:
    self_test()
    check_import((SKILLS / "wiki_import/SKILL.md").read_text(encoding="utf-8"))
    check_wrapup((SKILLS / "wiki_wrapup/SKILL.md").read_text(encoding="utf-8"))
    check_hub((SKILLS / "wiki/SKILL.md").read_text(encoding="utf-8"))
    check_agent(AGENT.read_text(encoding="utf-8"))
    print("wiki propagation-wiring contract: PASS")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
