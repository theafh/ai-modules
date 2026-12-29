#!/usr/bin/env python3
"""Contract checks for the wiki proposal gate's apply-authorization branch.

`wiki_import` and `wiki_wrapup` emit a full three-H2 proposal before the first
wiki-page write. The default branch waits for user selections; an explicit
apply authorization in the invoking turn emits the same proposal and applies
the batch in the same turn; an explicit proposal-only, review, STOP, or wait
instruction takes precedence over any inferred authorization and keeps the
wait. This check pins that branch, the retained waiting branch, and the
precedence rule in both front ends, and proves the check fails on the old
unconditional gate wording.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[2]
SKILLS = REPO_ROOT / "plugins/knowledge_management/skills"
IMPORT = SKILLS / "wiki_import/SKILL.md"
WRAPUP = SKILLS / "wiki_wrapup/SKILL.md"
HUB = SKILLS / "wiki/SKILL.md"
OPERATIONAL_DISCIPLINE = SKILLS / "wiki/references/operational_discipline.md"

# The pre-branch unconditional gate sentences. Their presence means the
# proposal gate lost its authorization branch.
OLD_UNCONDITIONAL = [
    re.compile(
        r"emit the proposal and wait for user selections before any wiki-page write",
        re.IGNORECASE,
    ),
    re.compile(r"wait for user selections before any write", re.IGNORECASE),
]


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


def has_any(text: str, *needles: str) -> bool:
    return any(needle.lower() in text.lower() for needle in needles)


def steps(text: str) -> list[str]:
    body = block(text, "steps")
    return [flat(s) for s in re.findall(r"(?m)^\s*<step>(.*?)</step>\s*$", body, re.DOTALL)]


def check_common(name: str, text: str, approval_block: str) -> None:
    for pattern in OLD_UNCONDITIONAL:
        require(
            pattern.search(text) is None,
            f"{name} still carries the unconditional gate sentence /{pattern.pattern}/",
        )

    propose = flat(block(text, "propose_then_act"))
    propose_lc = propose.lower()
    require(
        "explicit apply authorization" in propose_lc,
        f"{name} <propose_then_act> has no explicit apply authorization branch",
    )
    require(
        "three-h2 proposal" in propose_lc and "proposal_format" in propose_lc,
        f"{name} <propose_then_act> does not require the full three-H2 proposal",
    )
    require(
        has_any(propose_lc, "before the first wiki-page write", "before the first wiki write"),
        f"{name} <propose_then_act> does not place the proposal before the first write",
    )
    require(
        re.search(r"appl(?:y|ies) the batch in the same turn", propose_lc) is not None,
        f"{name} <propose_then_act> does not apply the batch in the same turn",
    )
    require(
        "wait for user selections" in propose_lc,
        f"{name} <propose_then_act> dropped the default waiting branch",
    )
    require(
        "intent rule" in propose_lc and "examples" in propose_lc,
        f"{name} <propose_then_act> does not state an intent rule with examples",
    )
    for example in ("update the wiki", "auto apply all the changes", "pre-approval"):
        require(
            example in propose_lc,
            f"{name} <propose_then_act> is missing the example {example!r}",
        )
    require(
        re.search(r'bare\s+"?then commit"?', propose_lc) is not None
        and "not the trigger" in propose_lc,
        f"{name} <propose_then_act> does not exclude a bare 'then commit' trigger",
    )
    require(
        has_any(propose_lc, "proposal-only", "review")
        and "stop" in propose_lc
        and "wait" in propose_lc
        and has_any(propose_lc, "takes precedence", "overrides")
        and "inferred apply authorization" in propose_lc,
        f"{name} <propose_then_act> lacks the proposal-only/review/STOP/wait precedence rule",
    )

    no_writes = flat(block(text, approval_block)).lower()
    require(
        "explicit apply authorization" in no_writes,
        f"{name} <{approval_block}> has no explicit apply authorization branch",
    )
    require(
        "three-h2 proposal" in no_writes
        and has_any(no_writes, "before the first wiki-page write", "before the first wiki write"),
        f"{name} <{approval_block}> does not require the proposal before the first write",
    )
    require(
        re.search(r"appl(?:y|ies) the batch in the same turn", no_writes) is not None
        and "wait" in no_writes,
        f"{name} <{approval_block}> does not state both apply and wait branches",
    )
    require(
        has_any(no_writes, "proposal-only", "review")
        and "stop" in no_writes
        and has_any(no_writes, "takes precedence", "overrides")
        and "inferred apply authorization" in no_writes,
        f"{name} <{approval_block}> lacks the proposal-only/review/STOP/wait precedence rule",
    )

    validation = flat(block(text, "validation")).lower()
    require(
        "explicit apply authorization" in validation,
        f"{name} <validation> has no explicit apply authorization branch",
    )
    require(
        "before approval" in validation
        and has_any(validation, "no wiki page is modified", "no wiki file is modified"),
        f"{name} <validation> dropped the no-write-before-approval check",
    )
    require(
        "three-h2 proposal" in validation,
        f"{name} <validation> does not pair the apply branch with the full proposal",
    )

    step_list = steps(text)
    final = step_list[-1]
    require(
        final.startswith("On approval or an explicit apply authorization"),
        f"{name} final step does not read 'On approval or an explicit apply authorization'",
    )
    require(
        "approved or explicitly authorized" in final,
        f"{name} final step does not cover an explicitly authorized batch",
    )

    for block_name in ("role", "objective"):
        body = flat(block(text, block_name))
        require(
            "explicitly authoriz" in body,
            f"{name} <{block_name}> does not state the explicit authorization branch",
        )
        require(
            has_any(body, "wait", "proposal"),
            f"{name} <{block_name}> dropped the proposal/triage framing",
        )

    require(
        "explicitly authorized" in flat(block(text, "defer_writes")),
        f"{name} <defer_writes> does not cover an explicitly authorized batch",
    )

    log_entry = flat(block(text, "log_entry"))
    require(
        "explicitly authorized" in log_entry,
        f"{name} <log_entry> does not cover an explicitly authorized batch",
    )
    require(
        "authorization" not in log_entry.lower()
        and "session detail" not in log_entry.lower(),
        f"{name} <log_entry> instructs recording authorization or session detail",
    )


def check_import(text: str) -> None:
    check_common("wiki_import", text, "no_wiki_page_writes_before_approval")
    handoff = flat(block(text, "capture_raw_mid_conversation"))
    require(
        "three-H2 proposal with its page-write gate" in handoff
        and "runs neither" in handoff,
        "wiki_import <capture_raw_mid_conversation> does not exempt the proposal gate",
    )
    require(
        "only write that lands before the proposal" in flat(
            block(text, "no_wiki_page_writes_before_approval")
        ),
        "wiki_import <no_wiki_page_writes_before_approval> dropped the raw-capture-only rule",
    )
    require(
        "authorization" not in flat(block(text, "confirm_resource")).lower(),
        "wiki_import <confirm_resource> was folded into the authorization branch",
    )


def check_wrapup(text: str) -> None:
    check_common("wiki_wrapup", text, "no_writes_before_approval")


def check_hub(shared_text: str, discipline_text: str) -> None:
    require(
        "explicit apply authorization" not in shared_text,
        "the wiki skill hub or references grew a local authorization block "
        "instead of each front end stating its own",
    )
    log_block = flat(block(discipline_text, "appending_to_log"))
    require(
        "only the wiki" in log_block,
        "hub <appending_to_log> no longer keeps log subjects to the wiki",
    )


# Minimal passing documents used only by the self-test. The real files are
# checked separately, so a passing synthetic fixture cannot mask a real file
# defect.
GOOD_IMPORT = """
<role>propose before any write and wait, or apply when the invoking turn explicitly authorizes applying.</role>
<objective>propose reconciliations and wait, or apply when the invoking turn explicitly authorizes applying.</objective>
<policy>
<confirm_resource>Confirm the pointer and kind.</confirm_resource>
<capture_raw_mid_conversation>The three-H2 proposal with its page-write gate belong to an explicit import invocation, so this branch runs neither.</capture_raw_mid_conversation>
<propose_then_act>Emit the full three-H2 proposal per `<proposal_format>` before the first wiki-page write. **Default:** wait for user selections. **Explicit apply authorization:** an intent rule with examples: "update the wiki", "fix all documentation issues, auto apply all the changes and then commit", "pre-approval: approve ALL NEW candidates"; a bare "then commit" is not the trigger; apply the batch in the same turn. **Proposal-only or review takes precedence:** proposal-only, review, STOP, or wait overrides any inferred apply authorization.</propose_then_act>
<defer_writes>Route approved or explicitly authorized items.</defer_writes>
</policy>
<steps>
<step>Emit the proposal.</step>
<step>On approval or an explicit apply authorization, open the entry for any approved or explicitly authorized write.</step>
</steps>
<output_contract>
<proposal_format>three H2 sections</proposal_format>
<no_wiki_page_writes_before_approval>The full three-H2 proposal is emitted before the first wiki-page write on both branches: the default branch waits for user selections, and an explicit apply authorization applies the batch in the same turn. An explicit proposal-only, review, STOP, or wait instruction takes precedence over any inferred apply authorization. The raw capture is the only write that lands before the proposal.</no_wiki_page_writes_before_approval>
<log_entry>One entry per approved or explicitly authorized batch.</log_entry>
<validation>No wiki page is modified before approval or before the full three-H2 proposal under an explicit apply authorization.</validation>
</output_contract>
"""

GOOD_WRAPUP = """
<role>propose before any write and wait, or apply when the invoking turn explicitly authorizes applying.</role>
<objective>propose reconciliations and wait, or apply when the invoking turn explicitly authorizes applying.</objective>
<policy>
<propose_then_act>Emit the full three-H2 proposal per `<proposal_format>` before the first wiki write. **Default:** wait for user selections. **Explicit apply authorization:** an intent rule with examples: "update the wiki", "fix all documentation issues, auto apply all the changes and then commit", "pre-approval: approve ALL NEW candidates"; a bare "then commit" is not the trigger; apply the batch in the same turn. **Proposal-only or review takes precedence:** proposal-only, review, STOP, or wait overrides any inferred apply authorization.</propose_then_act>
<defer_writes>Route approved or explicitly authorized items.</defer_writes>
</policy>
<steps>
<step>Emit the proposal.</step>
<step>On approval or an explicit apply authorization, open the entry for any approved or explicitly authorized write.</step>
</steps>
<output_contract>
<proposal_format>three H2 sections</proposal_format>
<no_writes_before_approval>The full three-H2 proposal is emitted before the first wiki write on both branches: the default branch waits for user selections, and an explicit apply authorization applies the batch in the same turn. An explicit proposal-only, review, STOP, or wait instruction takes precedence over any inferred apply authorization.</no_writes_before_approval>
<log_entry>One entry per approved or explicitly authorized batch.</log_entry>
<validation>No wiki file is modified before approval or before the full three-H2 proposal under an explicit apply authorization.</validation>
</output_contract>
"""


def expect_fail(check, text: str, label: str) -> None:
    try:
        check(text)
    except AssertionError:
        return
    raise AssertionError(f"self-test: check accepted {label}")


def self_test() -> None:
    require(block("x\n<a>\nbody\n</a>\n", "a") == "body", "multiline block parser failed")
    require(block("x\n<a>inline</a>\n", "a") == "inline", "inline block parser failed")

    check_import(GOOD_IMPORT)
    check_wrapup(GOOD_WRAPUP)

    # The old unconditional wording must fail in both front ends.
    old_import = GOOD_IMPORT.replace(
        "**Default:** wait for user selections.",
        "Emit the proposal and wait for user selections before any wiki-page write.",
    )
    expect_fail(check_import, old_import, "the old unconditional import gate")
    old_wrapup = GOOD_WRAPUP.replace(
        "**Default:** wait for user selections.",
        "Emit the proposal and wait for user selections before any write.",
    )
    expect_fail(check_wrapup, old_wrapup, "the old unconditional wrapup gate")

    # Dropping the authorization branch, the proposal-before-write order, or
    # the precedence rule must each fail.
    no_apply = re.sub(r"\*\*Explicit apply authorization:\*\*.*?\*\*Proposal-only", "**Proposal-only", GOOD_IMPORT, flags=re.DOTALL)
    expect_fail(check_import, no_apply, "an import gate without the apply branch")
    no_precedence = GOOD_IMPORT.replace(
        "**Proposal-only or review takes precedence:** proposal-only, review, STOP, or wait overrides any inferred apply authorization.",
        "",
    )
    expect_fail(check_import, no_precedence, "an import gate without precedence")
    no_wrapup_precedence = GOOD_WRAPUP.replace(
        "An explicit proposal-only, review, STOP, or wait instruction takes precedence over any inferred apply authorization.",
        "",
    )
    expect_fail(check_wrapup, no_wrapup_precedence, "a wrapup gate without precedence")
    no_step = GOOD_WRAPUP.replace(
        "On approval or an explicit apply authorization",
        "On approval",
    )
    expect_fail(check_wrapup, no_step, "a final step without the authorization branch")
    log_detail = GOOD_WRAPUP.replace(
        "One entry per approved or explicitly authorized batch.",
        "One entry per batch that records the authorization and session detail.",
    )
    expect_fail(check_wrapup, log_detail, "a log entry recording authorization")

    good_discipline = (
        "<appending_to_log>An entry is about the wiki, and only the wiki."
        "</appending_to_log>"
    )
    check_hub("<hub>no local gate</hub>", good_discipline)
    try:
        check_hub(
            "<hub>no local gate</hub>\nexplicit apply authorization",
            good_discipline,
        )
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: check_hub accepts a local authorization block"
        )


def shared_wiki_text() -> str:
    paths = [HUB, *sorted((SKILLS / "wiki/references").glob("*.md"))]
    return "\n\n".join(path.read_text(encoding="utf-8") for path in paths)


def main() -> int:
    self_test()
    check_import(IMPORT.read_text(encoding="utf-8"))
    check_wrapup(WRAPUP.read_text(encoding="utf-8"))
    check_hub(
        shared_wiki_text(),
        OPERATIONAL_DISCIPLINE.read_text(encoding="utf-8"),
    )
    print("wiki proposal-gate authorization contract: PASS")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
