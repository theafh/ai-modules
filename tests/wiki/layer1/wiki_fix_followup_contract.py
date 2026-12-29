#!/usr/bin/env python3
"""Contract checks for wiki_fix's follow-up wiki edit or lint rule.

After the delegated audit report returns, a follow-up wiki edit or lint in the
same session must load the `wiki` hub's rules and use the resolved
`$WIKI_SKILL/scripts/lint.py` path. The check reads wiki_fix's `<steps>` block
with prose wraps collapsed and asserts that rule; a negative fixture built from
the prior steps proves the check fails without it, and a second fixture proves
it rejects the non-existent `$WIKI_SKILL/lint.py` path.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[2]
WIKI_FIX = REPO_ROOT / "plugins/knowledge_management/skills/wiki_fix/SKILL.md"

# The prior `<steps>` block carried only the delegation and relay steps.
PRIOR_STEPS = """\
<steps>
  <step>Invoke the `auto_shaper_wiki` agent, forwarding any narrower scope the user supplied.</step>
  <step>Relay the agent's complete report in the final response as `<surface_report>` requires.</step>
</steps>
"""

LINT_PATH = "$WIKI_SKILL/scripts/lint.py"


def steps(text: str) -> str:
    match = re.search(r"(?m)^\s*<steps>\n(.*?)\n\s*</steps>", text, re.DOTALL)
    if not match:
        raise AssertionError("missing <steps> block")
    return match.group(1)


def flat(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def check_followup(text: str) -> None:
    body = flat(steps(text))
    require("follow-up" in body, "wiki_fix <steps> carries no follow-up rule")
    require(
        "wiki edit or lint" in body,
        "wiki_fix <steps> follow-up rule does not cover a wiki edit or lint",
    )
    require(
        "load the `wiki` hub's rules" in body,
        "wiki_fix <steps> follow-up rule does not load the wiki hub's rules",
    )
    require(
        LINT_PATH in body,
        f"wiki_fix <steps> follow-up rule does not use `{LINT_PATH}`",
    )
    require(
        re.search(r"(?<!/)\$WIKI_SKILL/lint\.py", body) is None,
        "wiki_fix <steps> names a lint path outside scripts/",
    )


def expect_fail(text: str, label: str) -> None:
    try:
        check_followup(text)
    except AssertionError:
        return
    raise AssertionError(f"self-test: check accepted {label}")


def self_test() -> None:
    expect_fail(PRIOR_STEPS, "the prior wiki_fix <steps> block")
    wrong_path = PRIOR_STEPS.replace(
        "</steps>",
        "<step>For any follow-up wiki edit or lint, load the `wiki` hub's rules "
        "and run `python3 \"$WIKI_SKILL/lint.py\"`.</step>\n</steps>",
    )
    expect_fail(wrong_path, "a follow-up rule naming the non-existent lint path")


def main() -> int:
    self_test()
    check_followup(WIKI_FIX.read_text(encoding="utf-8"))
    print("wiki_fix follow-up hub-rules contract: PASS")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
