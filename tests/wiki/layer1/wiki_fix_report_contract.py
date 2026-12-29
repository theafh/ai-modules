#!/usr/bin/env python3
"""Contract checks for the wiki_fix report's propagation-report fields.

`wiki_fix` relays the `auto_shaper_wiki` agent's report verbatim and names what
that report carries. Its `<surface_report>` and `<final>` blocks must name the
propagation-report fields the hub's `<propagation_report>` requires, so the
front-end contract cannot omit the closure report. A negative fixture built
from the prior wording proves the check fails without those fields.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[2]
WIKI_FIX = REPO_ROOT / "plugins/knowledge_management/skills/wiki_fix/SKILL.md"

PROPAGATION_FIELDS = [
    "propagation report",
    "closure depth",
    "pages visited",
    "pages read in full",
    "pages searched or unreachable",
    "repaired by class",
    "`updated`, `narrowed`, `removed`, `contested`",
    "`not-stale`",
    "second-pass result",
    "change event",
    "user narrowing",
]

# The prior wording carried no propagation-report fields in either block.
PRIOR_WIKI_FIX = """\
<policy>
<surface_report>The final response includes the complete text of the `auto_shaper_wiki` agent's report verbatim: the full report body itself, never a summary, paraphrase, path reference, or pointer to a file. That report carries the per-file change list, each listed finding's disposition (fixed, refuted with its refuting span, or surfaced for the user's decision), the *findings left unfixed* list, the final lint outcome, and any contested or contradicting pages flagged for human review. When the caller's prompt also mandates a structured report block or a backup report file, the final response still carries the complete agent report verbatim alongside that block: the block sits beside the report and never replaces it, and when the prompt requires the block last, place the complete report text before the block.</surface_report>
</policy>
<output_contract>
<final>The agent's complete report relayed as `<surface_report>` requires: assess output, per-file change list, final lint outcome, and the `audit complete — N issues resolved, K contested pages flagged` line.</final>
</output_contract>
"""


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
    return re.sub(r"\s+", " ", text).strip()


def check_wiki_fix(text: str) -> None:
    for name in ("surface_report", "final"):
        body = flat(block(text, name))
        for field in PROPAGATION_FIELDS:
            require(
                field in body,
                f"wiki_fix <{name}> propagation report missing field: {field}",
            )
    surface = flat(block(text, "surface_report"))
    require(
        "complete text" in surface and "verbatim" in surface,
        "wiki_fix <surface_report> dropped the verbatim-relay requirement",
    )


def expect_fail(text: str, label: str) -> None:
    try:
        check_wiki_fix(text)
    except AssertionError:
        return
    raise AssertionError(f"self-test: check accepted {label}")


def self_test() -> None:
    require(block("x\n<a>\nbody\n</a>\n", "a") == "body",
            "multiline block parser failed")
    require(block("x\n<a>inline</a>\n", "a") == "inline",
            "inline block parser failed")
    expect_fail(PRIOR_WIKI_FIX, "the prior wiki_fix report contract")
    missing_field = WIKI_FIX.read_text(encoding="utf-8").replace(
        "artifacts proven `not-stale`,",
        "artifacts proven fresh,",
    )
    require(missing_field != WIKI_FIX.read_text(encoding="utf-8"),
            "self-test fixture did not drop the not-stale field")
    expect_fail(missing_field, "a report contract missing not-stale")


def main() -> int:
    self_test()
    check_wiki_fix(WIKI_FIX.read_text(encoding="utf-8"))
    print("wiki_fix report propagation contract: PASS")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
