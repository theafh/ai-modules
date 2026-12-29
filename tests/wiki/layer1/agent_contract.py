#!/usr/bin/env python3
"""Contract checks for the auto_shaper_wiki prompt.

The wiki Layer 1 harness is deterministic shell/Python. The
auto_shaper_wiki behavior itself is prose executed by an agent, so these
checks pin the load-bearing prompt contract that protects token-cost
changes from becoming fidelity regressions.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[2]
AGENT = REPO_ROOT / "plugins/knowledge_management/agents/auto_shaper_wiki.md"


def section(text: str, name: str) -> str:
    match = re.search(rf"<{name}>\n(.*?)\n\s*</{name}>", text, re.DOTALL)
    if not match:
        raise AssertionError(f"missing <{name}> section")
    return match.group(1)


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def flat(s: str) -> str:
    return re.sub(r"\s+", " ", s)


def derive_cold_reads(
    pages: set[str],
    baseline: str | None,
    changed: set[str],
    grep_hits: set[str],
    contradiction_peers: dict[str, set[str]],
) -> set[str]:
    """Mirror the prompt's working-set contract for a tiny fixture trace.

    `grep_hits` carries leakage-prefilter hits only: an ordinary content
    search for a cross-reference returns an excerpt, not a cold read.
    """
    if baseline is None:
        return set(pages)

    reads = set(changed) | set(grep_hits)
    for page in list(reads):
        reads.update(contradiction_peers.get(page, set()))
    return reads & pages


def derive_recorded_baseline(
    previous_baseline: str | None,
    changed_pages: set[str],
    read_in_full: set[str],
    current_commit: str,
) -> str:
    """Mirror the audit entry's baseline contract.

    The baseline advances to `current_commit` only when every page that
    changed since the previous baseline was read in full; otherwise the
    entry repeats the previous baseline, or records `unavailable` when
    there is none. On a first audit, `changed_pages` is every page in the
    wiki.
    """
    if changed_pages <= read_in_full:
        return current_commit
    return previous_baseline or "unavailable"


def check_heading_label_h1_review_only(text: str) -> None:
    """Pin the heading-label move's H1 disposition on the prompt surface.

    The `l*` lint scenarios can observe the two heuristics the script emits,
    but not what the agent does with an H1 hit. This check holds the
    `<fix_heading_label>` block to the disposition the task decided: an H1
    date-suffix finding is review-only, and the move rewrites no H1 title.
    """

    block = section(text, "fix_heading_label")
    collapsed = flat(block)
    require("heading-label" in block,
            "heading-label move no longer names lint's heading-label category")
    require("H1 date-suffix finding is review-only" in collapsed,
            "heading-label move lost the H1 review-only disposition")
    require("leave the title unchanged" in collapsed,
            "heading-label move no longer leaves the H1 title unchanged")
    require("performs no rewrite of an H1" in collapsed,
            "heading-label move no longer states it rewrites no H1")


HUB = REPO_ROOT / "plugins/knowledge_management/skills/wiki/SKILL.md"
LINT_AND_AUDIT = (
    REPO_ROOT
    / "plugins/knowledge_management/skills/wiki/references/lint_and_audit.md"
)
OPERATIONAL_DISCIPLINE = (
    REPO_ROOT
    / "plugins/knowledge_management/skills/wiki/references/operational_discipline.md"
)


def check_accepted_info_carveout_contract(
    text: str, hub_text: str | None = None
) -> None:
    """Pin the length-only heading-label carve-out and the accepted-info rule.

    The leave-standing disposition wins: a length-only `heading-label` finding
    stays live as acceptable info without an `- Accepted finding:` bullet
    unless the owner asks to accept it, while every other intentional
    info-level finding (such as `size`) keeps the `- Accepted finding:` bullet
    route. The prior every-intentional-info-is-accepted wording must not
    return on the agent prompt or the hub.
    """

    if hub_text is None:
        hub_text = LINT_AND_AUDIT.read_text(encoding="utf-8")

    lint_clean = flat(section(text, "lint_clean"))
    require(
        "Every other info-level finding that is intentional is recorded once as an "
        "`- Accepted finding: …` bullet" in lint_clean,
        "<lint_clean> no longer narrows the Accepted-finding rule to every other "
        "intentional info-level finding",
    )
    require(
        "apart from the carve-outs below that stay live by design" in lint_clean,
        "<lint_clean> no longer accounts for the carve-outs in its live info bucket",
    )
    require(
        "Every info-level finding that is intentional is recorded once"
        not in lint_clean,
        "<lint_clean> still carries the unconditional every-intentional-info-is-accepted rule",
    )
    require(
        "live info bucket at exit holds only findings no one has reviewed yet."
        not in lint_clean,
        "<lint_clean> still claims the live info bucket holds only unreviewed findings",
    )
    require(
        "length-only `heading-label` finding (structural text past 60 characters) is "
        "the third carve-out" in lint_clean,
        "<lint_clean> does not carry the length-only heading-label carve-out",
    )
    require(
        "leaves it standing as acceptable info without an `- Accepted finding:` bullet"
        in lint_clean
        and "recorded only when the owner asks to accept it" in lint_clean,
        "<lint_clean> does not state the leave-standing disposition without a bullet",
    )

    heading_label = flat(section(text, "fix_heading_label"))
    require(
        "Length-only findings." in heading_label
        and "leave it standing without an `- Accepted finding:` bullet" in heading_label
        and "only when the owner asks to accept it" in heading_label,
        "<fix_heading_label> does not state the leave-standing disposition without a bullet",
    )

    relint = flat(section(text, "relint_until_clean"))
    require(
        "record it once as an `- Accepted finding: …` bullet" in relint,
        "<relint_until_clean> lost the Accepted-finding route for intentional info findings",
    )
    require(
        "length-only `heading-label` carve-out is the exception" in relint
        and "leave it standing without a bullet" in relint
        and "record a bullet only when the owner asks to accept it" in relint,
        "<relint_until_clean> does not carry the length-only heading-label carve-out",
    )

    linter_truth = flat(section(text, "linter_is_truth_for_structure"))
    require(
        "except a length-only `heading-label` finding" in linter_truth
        and "leaves standing as acceptable info without a bullet" in linter_truth
        and "unless the owner asks to accept it" in linter_truth,
        "<linter_is_truth_for_structure> does not scope its Accepted-finding route "
        "to exclude the length-only heading-label carve-out",
    )

    oversized = flat(section(text, "fix_oversized_page"))
    require(
        "`- Accepted finding: size — <wiki-root-relative-path>`" in oversized,
        "<fix_oversized_page> no longer names the Accepted-finding bullet route for size",
    )

    hub = flat(hub_text)
    require(
        "except a length-only `heading-label` finding" in hub
        and "stays live as acceptable info without a bullet" in hub
        and "unless the owner asks to accept it" in hub,
        "wiki hub accepted-finding route does not carry the length-only "
        "heading-label carve-out",
    )
    require(
        "for intentional info-level findings only (grammar that section documents). "
        "The next run" not in hub,
        "wiki hub still carries the unconditional every-intentional-info-is-accepted rule",
    )


def accepted_info_carveout_prior(text: str) -> str:
    """Rebuild the prior contradictory wording on the agent prompt."""

    return text.replace(
        "    other info-level finding that is intentional is recorded once as an\n"
        "    `- Accepted finding: …` bullet in `$WIKI/SCHEMA.md`'s `## Lint`\n"
        "    section, which drops it from the live report and the live\n"
        "    counts, so the live info bucket at exit holds only findings no\n"
        "    one has reviewed yet, apart from the carve-outs below that stay\n"
        "    live by design. A `log` rotation finding is the first\n"
        "    carve-out that never reaches that bucket: it is a warn past 500\n"
        "    entries and blocking past 1000, and `<fix_log_rotation>`\n"
        "    clears it by rotating the log rather than by accepting it. A live\n"
        "    `filename` warn on a `raw/` sidecar is the second carve-out:\n"
        "    `<raw_directory_read_only>` keeps `raw/` content and paths\n"
        "    untouched, so the agent reports that sidecar path and the warn\n"
        "    stays live while the audit still exits clean. The carve-out is\n"
        "    scoped to `raw/` sidecars; a page's `filename` warn stays live\n"
        "    until `<fix_non_ascii_filename>` renames the page. A length-only\n"
        "    `heading-label` finding (structural text past 60 characters) is\n"
        "    the third carve-out: `<fix_heading_label>` leaves it standing as\n"
        "    acceptable info without an `- Accepted finding:` bullet, and a\n"
        "    bullet is recorded only when the owner asks to accept it. A\n"
        "    scoped run meets the carve-out stated in `<confirmed_findings_scope>`,\n"
        "    which keeps every exception above.",
        "    info-level finding that is intentional is recorded once as an\n"
        "    `- Accepted finding: …` bullet in `$WIKI/SCHEMA.md`'s `## Lint`\n"
        "    section, which drops it from the live report and the live\n"
        "    counts, so the live info bucket at exit holds only findings no\n"
        "    one has reviewed yet. A `log` rotation finding is the one\n"
        "    exception that never reaches that bucket: it is a warn past 500\n"
        "    entries and blocking past 1000, and `<fix_log_rotation>`\n"
        "    clears it by rotating the log rather than by accepting it. A live\n"
        "    `filename` warn on a `raw/` sidecar is the second carve-out:\n"
        "    `<raw_directory_read_only>` keeps `raw/` content and paths\n"
        "    untouched, so the agent reports that sidecar path and the warn\n"
        "    stays live while the audit still exits clean. The carve-out is\n"
        "    scoped to `raw/` sidecars; a page's `filename` warn stays live\n"
        "    until `<fix_non_ascii_filename>` renames the page. A scoped run\n"
        "    meets the carve-out stated in `<confirmed_findings_scope>`, which\n"
        "    keeps every exception above.",
    )


def check_accepted_info_carveout(text: str) -> None:
    """Run the accepted-info carve-out contract and prove its fail branches."""

    check_accepted_info_carveout_contract(text)
    prior = accepted_info_carveout_prior(text)
    require(
        prior != text,
        "self-test fixture did not reconstruct the prior accepted-info text",
    )
    try:
        check_accepted_info_carveout_contract(prior)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: accepted-info check accepted prior contradictory agent text"
        )

    hub_text = LINT_AND_AUDIT.read_text(encoding="utf-8")
    hub_prior = hub_text.replace(
        "for intentional\n"
        "  info-level findings only (grammar that section documents), except a\n"
        "  length-only `heading-label` finding, which stays live as acceptable info\n"
        "  without a bullet unless the owner asks to accept it. The next run drops an\n"
        "  accepted finding from the live report and the live counts and lists it\n"
        "  under `ACKNOWLEDGED`.",
        "for intentional\n"
        "  info-level findings only (grammar that section documents). The next run\n"
        "  drops the finding from the live report and the live counts and lists it\n"
        "  under `ACKNOWLEDGED`.",
    )
    require(
        hub_prior != hub_text,
        "self-test fixture did not reconstruct the prior hub accepted-finding text",
    )
    try:
        check_accepted_info_carveout_contract(text, hub_text=hub_prior)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: accepted-info check accepted prior contradictory hub text"
        )

    no_carveout = text.replace(
        " A length-only\n"
        "    `heading-label` finding (structural text past 60 characters) is\n"
        "    the third carve-out: `<fix_heading_label>` leaves it standing as\n"
        "    acceptable info without an `- Accepted finding:` bullet, and a\n"
        "    bullet is recorded only when the owner asks to accept it. ",
        " ",
    )
    require(
        no_carveout != text,
        "self-test fixture did not drop the length-only carve-out from <lint_clean>",
    )
    try:
        check_accepted_info_carveout_contract(no_carveout)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: accepted-info check accepted text missing the carve-out"
        )


def check_premise_coherence_contract(text: str) -> None:
    """Pin the premise-coherence block and its surrounding wiring."""

    verify = section(text, "verify")
    require("<premise_coherence>" in verify,
            "<verify> has no <premise_coherence> block")
    require(
        verify.find("<premise_coherence>") < verify.find("<verify_propagation_closure>"),
        "<premise_coherence> is not placed before <verify_propagation_closure>",
    )
    block = flat(section(text, "premise_coherence"))

    for phrase in [
        "run's own body-change set",
        "planned or approved edit paths",
        "filtered to pages whose body changed",
        "run's own recorded edit log",
        "both the old and new path of a rename",
        "never from a comparison against a repository baseline",
        "pre-existing uncommitted edits are never seeded",
        "metadata-only edits",
        "`raw/` sidecars",
        "`log.md`, `index.md`, and `SCHEMA.md`",
        "session temporary directory outside `$WIKI`",
    ]:
        require(phrase in block,
                f"premise_coherence seed rule missing phrase: {phrase}")

    for phrase in [
        "`Page anatomy` table",
        "`## <Type> Pages`",
        "frontmatter title and H1",
        "edited section heading and its lead-in or table intro",
        "label definition, threat-model, or classification clause",
        "claim's own label and qualifier consistency",
        "contradicts the page's stated scope, ordering premise, section subject, "
        "an invoked definition, or its own label or qualifier",
    ]:
        require(phrase in block,
                f"premise_coherence framing carriers/conflict test missing phrase: {phrase}")

    block_lc = block.lower()
    require(re.search(r"\brevert or refute\b", block_lc) is not None,
            "premise_coherence is missing the revert-or-refute disposition")
    require(re.search(r"\brelocate\b", block_lc) is not None,
            "premise_coherence is missing the relocate disposition")
    require(re.search(r"\bamend the framing\b", block_lc) is not None
            and "deciding evidence span" in block,
            "premise_coherence is missing the amend-with-recorded-evidence disposition")
    require(re.search(r"\bsurface\b", block_lc) is not None
            and "`contradictions: [other-page-slug]`" in block,
            "premise_coherence is missing the surface disposition or its no-frontmatter-misuse rule")
    require("scoped run" in block and "findings left unfixed" in block,
            "premise_coherence is missing the scoped-run rule")

    require("`<verify_propagation_closure>` repairs a page body" in block
            and "iterating until the closure adds no new body change" in block,
            "premise_coherence is missing closure re-entry and iteration")
    require("`<remediation_contract>`" in block
            and "`<two_pass_remediation>`" in block
            and "no silent resolution of a genuine ambiguity" in block,
            "premise_coherence is not subordinated to remediation_contract and two_pass_remediation")
    require("old and new quote fingerprints" in block
            and "old and new path on a relocation" in block
            and "seed the verify closure frontier from them" in block,
            "premise_coherence does not record fingerprints and seed the closure frontier")

    report_changes = flat(section(text, "report_changes"))
    require("premise-coherence line" in report_changes
            and "naming the page" in report_changes
            and "branch taken" in report_changes
            and "deciding evidence span" in report_changes,
            "<report_changes> does not require a premise-coherence line per changed page")
    verify_output = flat(section(text, "verify_output"))
    require("premise-coherence line" in verify_output
            and "naming the page" in verify_output
            and "branch taken" in verify_output
            and "deciding evidence span" in verify_output,
            "<verify_output> does not require a premise-coherence line per changed page")
    fix_workflow = flat(section(text, "fix_workflow"))
    require("premise_coherence" in fix_workflow
            and "coherent with the page's framing and labels" in fix_workflow,
            "<fix_workflow> re-read step does not include premise coherence")
    minimal = flat(section(text, "minimal_changes_per_fix"))
    require("framing amendment required to keep an edited claim coherent belongs to that fix" in minimal,
            "<minimal_changes_per_fix> does not treat a required framing amendment as part of the fix")

    remediation = flat(section(text, "remediation_contract"))
    require("governs only contradictions between wiki pages" in remediation
            and "intra-page claim-versus-framing conflict routes to `<premise_coherence>`" in remediation,
            "<remediation_contract> does not route intra-page conflicts and scope the contested-page protocol to cross-page contradictions")
    description = text.split("---", 2)[1]
    require("premise coherence" in description
            and "contradictions between wiki pages stay scoped to the contested-page protocol" in description,
            "frontmatter description does not route intra-page conflicts and scope the contested-page protocol to cross-page contradictions")
    confirmed = flat(section(text, "confirmed_findings_scope"))
    require("intra-page claim-versus-framing conflict through `<premise_coherence>`" in confirmed
            and "contested-page protocol is reserved for contradictions between pages" in confirmed,
            "<confirmed_findings_scope> does not route intra-page premise conflicts to premise_coherence")
    contradictions = flat(section(text, "contradictions_surfaced"))
    require("Contradictions between pages are surfaced" in contradictions
            and "intra-page claim-versus-framing conflict is not a cross-page contradiction and routes to `<premise_coherence>`" in contradictions,
            "<contradictions_surfaced> does not scope itself to cross-page contradictions and point intra-page conflicts to premise_coherence")
    require("including a contradiction, a conflict between two real values" not in text,
            "stale cross-page-only contradiction routing sentence remains in <remediation_contract>")


def check_premise_coherence(text: str) -> None:
    """Pin the premise-coherence verify step and prove its fail branches.

    A negative self-test proves the contract check fails on prior text without
    the block and on a copy whose report lines dropped the requirement.
    """

    check_premise_coherence_contract(text)
    prior = re.sub(r"<premise_coherence>.*?</premise_coherence>", "", text, flags=re.DOTALL)
    try:
        check_premise_coherence_contract(prior)
    except AssertionError:
        pass
    else:
        raise AssertionError("self-test: premise-coherence check accepted prior text without the block")
    no_report_line = text.replace("premise-coherence line", "premise note")
    try:
        check_premise_coherence_contract(no_report_line)
    except AssertionError:
        pass
    else:
        raise AssertionError("self-test: premise-coherence check accepted text without the report lines")


def check_full_read_before_edit_contract(text: str) -> None:
    """Pin the full-read precondition before an edit and a clean verdict."""

    fix_workflow = flat(section(text, "fix_workflow"))
    for phrase in [
        "partial slice",
        "search excerpt",
        "range read that does not cover the whole file",
        "fix-constraint violation",
        "complete a full read",
        "<record_only_full_reads>",
        "use `Read` to locate the span",
        "stages the file for `Edit`",
        "must complete before the `Edit`",
    ]:
        require(phrase in fix_workflow,
                f"<fix_workflow> full-read-before-edit rule missing phrase: {phrase}")

    premise = flat(section(text, "premise_coherence"))
    for phrase in [
        "partial slice",
        "fix-constraint violation",
        "complete a full read",
        "no-conflict verdict",
        "not read in full",
        "<record_only_full_reads>",
    ]:
        require(phrase in premise,
                f"<premise_coherence> full-read rule missing phrase: {phrase}")


def full_read_prior(text: str) -> str:
    """Rebuild the prior wording that allowed partial-read edits and verdicts."""

    prior = text.replace(
        "    A page edited from a partial slice, a search excerpt, or a range read\n"
        "    that does not cover the whole file is a fix-constraint violation: the\n"
        "    run must complete a full read of the affected file(s), as the `<record_only_full_reads>` block in\n"
        "    `references/operational_discipline.md` defines a full read, before editing\n"
        "    it.\n\n",
        "",
    )
    prior = prior.replace(
        "    When the active `Edit` tool enforces a read-before-edit precondition,\n"
        "    use `Read` to locate the span the fix will change. That locating `Read`\n"
        "    only locates the span and stages the file for `Edit`; it does not\n"
        "    authorize the edit. A full read covering the whole file, as the `<record_only_full_reads>` block in\n"
        "    `references/operational_discipline.md` defines it, must complete before the\n"
        "    `Edit`; reserve Bash `grep`/`cat`/`tail` for counting, log-offset or\n"
        "    entry-anchor retrieval, the wiki skill's\n"
        "    `<too_large_to_read_in_one_shot>` locate-then-`Read` path, and its\n"
        "    `<appending_to_log>` post-edit verification in\n"
        "    `references/operational_discipline.md`, because Bash output alone\n"
        "    does not satisfy `Edit`'s precondition.",
        "    When the active `Edit` tool enforces a read-before-edit precondition,\n"
        "    use `Read` to locate the span the fix will change. `Read` both shows the\n"
        "    content and stages the file for `Edit`; reserve Bash `grep`/`cat`/`tail`\n"
        "    for counting, log-offset or entry-anchor retrieval, the wiki skill's\n"
        "    `<too_large_to_read_in_one_shot>` locate-then-`Read` path, and its\n"
        "    `<appending_to_log>` post-edit verification, because Bash output alone does\n"
        "    not satisfy `Edit`'s precondition.",
    )
    prior = prior.replace(
        "    framing and labels before declaring the audit complete. A page edited\n"
        "    from a partial slice, a search excerpt, or a range read that does not\n"
        "    cover the whole file is a fix-constraint violation, and the run must\n"
        "    complete a full read of the page before editing it. This check may not\n"
        "    record a no-conflict verdict for a page not read in full; the\n"
        "    `<record_only_full_reads>` block in\n"
        "    `references/operational_discipline.md` defines what a full read is. Run this\n"
        "    step before `<verify_propagation_closure>` so any framing or claim repair",
        "    framing and labels before declaring the audit complete. Run this step\n"
        "    before `<verify_propagation_closure>` so any framing or claim repair",
    )
    return prior


def check_full_read_before_edit(text: str) -> None:
    """Run the full-read contract and prove its fail branches."""

    check_full_read_before_edit_contract(text)
    prior = full_read_prior(text)
    require(prior != text, "self-test fixture did not reconstruct the prior full-read text")
    try:
        check_full_read_before_edit_contract(prior)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: full-read check accepted prior text without the rule"
        )
    no_premise = text.replace(
        "    framing and labels before declaring the audit complete. A page edited\n"
        "    from a partial slice, a search excerpt, or a range read that does not\n"
        "    cover the whole file is a fix-constraint violation, and the run must\n"
        "    complete a full read of the page before editing it. This check may not\n"
        "    record a no-conflict verdict for a page not read in full; the\n"
        "    `<record_only_full_reads>` block in\n"
        "    `references/operational_discipline.md` defines what a full read is. Run this\n"
        "    step before `<verify_propagation_closure>` so any framing or claim repair",
        "    framing and labels before declaring the audit complete. Run this step\n"
        "    before `<verify_propagation_closure>` so any framing or claim repair",
    )
    try:
        check_full_read_before_edit_contract(no_premise)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: full-read check accepted text missing the premise_coherence rule"
        )
    no_workflow = text.replace(
        "    A page edited from a partial slice, a search excerpt, or a range read\n"
        "    that does not cover the whole file is a fix-constraint violation: the\n"
        "    run must complete a full read of the affected file(s), as the `<record_only_full_reads>` block in\n"
        "    `references/operational_discipline.md` defines a full read, before editing\n"
        "    it.\n\n",
        "",
    )
    try:
        check_full_read_before_edit_contract(no_workflow)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: full-read check accepted text missing the fix_workflow rule"
        )


def check_narration_untouched_contract(text: str) -> None:
    """Pin the untouched-body rule for a narrated uncaptured source (AS-29).

    `<fix_provenance_violation>` is the canonical statement: surfacing a
    narrated uncaptured source leaves the page body and narration sentence
    unchanged and reports the `wiki_import` routing only. The narrated-source
    branches of the other three blocks reference it.
    """

    canonical = flat(section(text, "fix_provenance_violation"))
    require("leave the page body unchanged" in canonical,
            "<fix_provenance_violation> does not state the narrated source leaves the page body unchanged")
    require("narration sentence byte-for-byte intact" in canonical
            and "never rewrite, fold, or delete it" in canonical,
            "<fix_provenance_violation> does not protect the narration sentence from rewriting, folding, or deletion")
    require("create no sidecar" in canonical
            and "no provenance prose" in canonical,
            "<fix_provenance_violation> does not keep the untouched-body rule beside the no-sidecar and no-provenance-prose rules")
    require("per-file change report only" in canonical,
            "<fix_provenance_violation> does not confine the wiki_import routing to the per-file change report")
    for name in (
        "narrated_uncaptured_provenance",
        "fix_external_source_pointer",
        "two_pass_remediation",
    ):
        branch = flat(section(text, name))
        require("untouched-body rule" in branch and "<fix_provenance_violation>" in branch,
                f"<{name}> narrated-source branch does not reference the canonical untouched-body rule")


def narration_prior(text: str) -> str:
    """Rebuild the prior wording that lacked the untouched-body rule."""

    prior = text.replace(
        "prose, create no sidecar, add no `sources:` entry, `raw/` link, or\n"
        "      `## Derived from` section, and leave the page body unchanged,\n"
        "      including the existing narration sentence byte-for-byte intact —\n"
        "      never rewrite, fold, or delete it. Surface the artifact for\n"
        "      `wiki_import` routing in the per-file change report only, and\n"
        "      never fabricate a path, because lint reports one as blocking\n"
        "      `broken-source`. This untouched-body rule is canonical here; the\n"
        "      narrated-source branches of `<narrated_uncaptured_provenance>`,\n"
        "      `<fix_external_source_pointer>`, and `<two_pass_remediation>`\n"
        "      reference it.",
        "prose, create no sidecar, and surface the artifact for\n"
        "      `wiki_import` routing in the per-file change report. Never\n"
        "      fabricate a path, because lint reports one as blocking\n"
        "      `broken-source`.",
    )
    prior = prior.replace(
        "routes it, never writes a sidecar, and leaves the page body and\n"
        "    narration sentence unchanged under its canonical untouched-body rule.\n"
        "    A mid-conversation artifact the",
        "routes it and never writes a sidecar. A mid-conversation artifact the",
    )
    prior = prior.replace(
        "change report instead of writing provenance prose or creating a\n"
        "       sidecar, leaving the page body and narration sentence unchanged\n"
        "       under the canonical untouched-body rule in\n"
        "       `<fix_provenance_violation>`.",
        "change report instead of writing provenance prose or creating a\n"
        "       sidecar.",
    )
    prior = prior.replace(
        "this move adds no provenance prose and creates no sidecar, leaves\n"
        "      the page body and narration sentence unchanged under the canonical\n"
        "      untouched-body rule in `<fix_provenance_violation>`, and surfaces\n"
        "      the artifact for `wiki_import` in the per-file change report.",
        "this move adds no provenance prose and creates no sidecar, and it\n"
        "      surfaces the artifact for `wiki_import` in the per-file change\n"
        "      report.",
    )
    return prior


def check_narration_untouched(text: str) -> None:
    """Run the narration-untouched contract and prove its fail branch."""

    check_narration_untouched_contract(text)
    prior = narration_prior(text)
    require(prior != text, "self-test fixture did not reconstruct the prior narration text")
    try:
        check_narration_untouched_contract(prior)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: narration-untouched check accepted prior text without the rule"
        )


def check_premise_coherence_completeness_contract(text: str) -> None:
    """Pin the all-carriers framing-amendment rule (AS-31)."""

    block = flat(section(text, "premise_coherence"))
    for phrase in [
        "A framing amendment must resolve every conflicting framing carrier it touches in the same run",
        "title/H1",
        "opening section",
        "every section heading and table intro",
        "conflicting claim row",
        "any surviving claim-versus-framing contradiction is not internally coherent",
        "never report it coherent while any conflict remains",
        "partial amendment",
        "explicitly not an accepted resolution",
    ]:
        require(phrase in block,
                f"premise_coherence completeness rule missing phrase: {phrase}")


def premise_completeness_prior(text: str) -> str:
    """Rebuild the prior premise-coherence wording that accepted partial amendments."""

    prior = text.replace(
        "acceptable because a nearby note clarifies it. A page with any surviving\n"
        "    claim-versus-framing contradiction is not internally coherent: never\n"
        "    report it coherent while any conflict remains.",
        "acceptable because a nearby note clarifies it.",
    )
    prior = prior.replace(
        "narrower scope, recording the deciding evidence span in the report.\n"
        "       A framing amendment must resolve every conflicting framing carrier\n"
        "       it touches in the same run. After choosing `amend`, re-read the\n"
        "       page's title/H1, opening section, every section heading and table\n"
        "       intro, and the conflicting claim row, and resolve every remaining\n"
        "       conflict in the same run by amending all conflicting carriers,\n"
        "       relocating the claim, reverting or refuting it, or surfacing it\n"
        "       when genuinely ambiguous. A partial amendment that strips the\n"
        "       premise from the opening section while leaving a conflicting\n"
        "       section heading such as \"Internet-facing\" or a conflicting **P0**\n"
        "       row in place is explicitly not an accepted resolution and is never\n"
        "       reported as internally coherent.",
        "narrower scope, recording the deciding evidence span in the report.",
    )
    return prior


def check_premise_coherence_completeness(text: str) -> None:
    """Run the all-carriers contract and prove its fail branch."""

    check_premise_coherence_completeness_contract(text)
    prior = premise_completeness_prior(text)
    require(prior != text, "self-test fixture did not reconstruct the prior premise text")
    try:
        check_premise_coherence_completeness_contract(prior)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: premise-coherence completeness check accepted prior text without the rule"
        )


def check_premise_no_conflict_disposition_contract(text: str) -> None:
    """Pin the no-conflict premise-coherence disposition for conflict-free pages.

    A changed page whose conflict test finds no claim-versus-framing conflict
    takes a `no conflict` disposition with its checked evidence span, beside
    the four conflict branches; the prior contract that forced one of the four
    conflict branches for every changed page is gone.
    """

    premise = flat(section(text, "premise_coherence"))
    for phrase in [
        "**No-conflict disposition.**",
        "conflict test finds no claim-versus-framing conflict",
        "takes the `no conflict` disposition",
        "recording the checked evidence span",
        "beside the four conflict branches",
        "the four branches apply only when the conflict test finds a conflict",
        "never takes one merely to fill a premise-coherence line",
    ]:
        require(phrase in premise,
                f"premise_coherence no-conflict disposition missing phrase: {phrase}")

    report_changes = flat(section(text, "report_changes"))
    require("premise-coherence line" in report_changes
            and "`no conflict`" in report_changes
            and "checked evidence span" in report_changes
            and "conflict branch taken" in report_changes
            and "deciding evidence span" in report_changes,
            "<report_changes> does not name the no-conflict disposition beside the four conflict branches")
    require("the branch taken (revert or refute, relocate, amend with the deciding evidence span, or surface for the user)"
            not in report_changes,
            "<report_changes> still forces a conflict branch for every changed page")

    verify_output = flat(section(text, "verify_output"))
    require("premise-coherence line" in verify_output
            and "`no conflict`" in verify_output
            and "checked evidence span" in verify_output
            and "conflict branch taken" in verify_output
            and "deciding evidence span" in verify_output,
            "<verify_output> does not name the no-conflict disposition beside the four conflict branches")
    require("include a premise-coherence line naming the page, the branch taken, and the deciding evidence span."
            not in verify_output,
            "<verify_output> still forces a conflict branch for every changed page")

    audit_log = flat(section(text, "append_audit_log_entry"))
    require("`no conflict`" in audit_log
            and "checked evidence span" in audit_log
            and "conflict branch taken" in audit_log
            and "deciding evidence span" in audit_log,
            "<append_audit_log_entry> does not name the no-conflict disposition beside the four conflict branches")
    require("the branch taken, and the deciding evidence span in the entry body"
            not in audit_log,
            "<append_audit_log_entry> still forces a conflict branch for every changed page")


def premise_no_conflict_prior(text: str) -> str:
    """Rebuild the prior wording that forced a conflict branch on every page."""

    prior = text.replace(
        "    **No-conflict disposition.** A changed page whose conflict test finds no\n"
        "    claim-versus-framing conflict takes the `no conflict` disposition, recording\n"
        "    the checked evidence span, beside the four conflict branches above. The\n"
        "    page keeps its existing framing and labels; the four branches apply only\n"
        "    when the conflict test finds a conflict, and a page with no conflict never\n"
        "    takes one merely to fill a premise-coherence line.\n\n",
        "",
    )
    prior = prior.replace(
        "    changed page whose `<premise_coherence>` check ran, record the page, the\n"
        "    disposition taken (`no conflict` with its checked evidence span, or the\n"
        "    conflict branch taken with the deciding evidence span), and the evidence\n"
        "    span that decided it in the entry body, so the disposition joins the log.\n"
        "    A clean audit",
        "    changed page whose `<premise_coherence>` check ran, record the page, the\n"
        "    branch taken, and the deciding evidence span in the entry body, so the\n"
        "    disposition joins the log. A clean audit",
    )
    prior = prior.replace(
        "    routing reaches the user either way. For every page whose body this run\n"
        "    changed, include one premise-coherence line naming the page, the\n"
        "    disposition taken (`no conflict` with its checked evidence span, or the\n"
        "    conflict branch taken: revert or refute, relocate, amend with the deciding\n"
        "    evidence span, or surface for the user), and the evidence span that\n"
        "    decided it.\n"
        "  </report_changes>",
        "    routing reaches the user either way. For every page whose body this run\n"
        "    changed, include one premise-coherence line naming the page, the branch\n"
        "    taken (revert or refute, relocate, amend with the deciding evidence span,\n"
        "    or surface for the user), and the deciding evidence span.\n"
        "  </report_changes>",
    )
    prior = prior.replace(
        "    for the shipped template. For every page whose body this run changed,\n"
        "    include a premise-coherence line naming the page, the disposition taken\n"
        "    (`no conflict` with its checked evidence span, or the conflict branch\n"
        "    taken with the deciding evidence span), and the evidence span that decided\n"
        "    it. A scoped run adds the per-entry",
        "    for the shipped template. For every page whose body this run changed,\n"
        "    include a premise-coherence line naming the page, the branch taken, and\n"
        "    the deciding evidence span. A scoped run adds the per-entry",
    )
    return prior


def check_premise_no_conflict_disposition(text: str) -> None:
    """Run the no-conflict contract and prove its fail branch on prior text."""

    check_premise_no_conflict_disposition_contract(text)
    prior = premise_no_conflict_prior(text)
    require(prior != text,
            "self-test fixture did not reconstruct the prior no-conflict text")
    try:
        check_premise_no_conflict_disposition_contract(prior)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: no-conflict check accepted prior text forcing a conflict branch on every page"
        )


def check_wiki_tree_only_contract(text: str) -> None:
    """Pin the bounded write authority and its outside-wiki reporting route.

    The agent's write authority ends at `$WIKI/`; a defect outside it is
    reported through the *outside-wiki findings* list and never repaired.
    """

    block = flat(section(text, "wiki_tree_only"))
    for phrase in [
        "`$WIKI/` is the only durable write target",
        "Reads outside `$WIKI` are allowed and expected for verification",
        "defect found outside `$WIKI/` is reported, never repaired",
        "No command or tool call may mutate state outside `$WIKI/`, locally or remotely",
        "permission, ownership, service, package, firewall, or git-config change",
        "`chmod`, `chown`, `git config`, `systemctl`, `apt`, and `service`",
        "illustrative examples",
        "not an exhaustive blacklist",
        "agent's own `git mv` metadata inside the wiki's repository",
        "session-local temporary files the wiki skill explicitly permits outside the wiki tree",
        "outside-wiki findings* list with its path, the evidence span",
        "proposed remedy",
        "never a contested-page case",
        "never edits a wiki page to record or reconcile it",
        "a page that is accurate against its in-wiki source stays as it stands",
    ]:
        require(phrase in block,
                f"<wiki_tree_only> missing phrase: {phrase}")

    remediation = flat(section(text, "remediation_contract"))
    require("finds: **autonomously apply every fix that is safe and deterministic, and surface"
            not in remediation,
            "<remediation_contract> still carries unqualified 'autonomously apply every fix'")
    require("inside `<wiki_tree_only>`'s write boundary" in remediation,
            "<remediation_contract> does not qualify its fix authority by <wiki_tree_only>")
    require("safe to run unattended: every write stays inside `$WIKI/` under `<wiki_tree_only>`"
            in remediation,
            "<remediation_contract> no longer grounds unattended safety in the write boundary")
    require("Everything else inside `$WIKI/` goes to the user" in remediation,
            "<remediation_contract> 'Everything else' sentence does not exclude outside-wiki defects")
    require("A defect outside `$WIKI/` is not one of these cases" in remediation
            and "`<wiki_tree_only>` is the one rule that routes it to the outside-wiki findings list"
            in remediation
            and "reported and never repaired" in remediation
            and "never enters the contested-page protocol" in remediation,
            "<remediation_contract> does not route outside-wiki defects to the outside-wiki findings list only")

    report = flat(section(text, "report_changes"))
    require("*outside-wiki findings* list" in report
            and "found outside `$WIKI/` with its path, the evidence span" in report
            and "proposed remedy" in report
            and "repairs none (`<wiki_tree_only>`)" in report,
            "<report_changes> does not name the outside-wiki findings channel with path, evidence span, and proposed remedy")
    verify_output = flat(section(text, "verify_output"))
    require("*outside-wiki findings* list" in verify_output
            and "found outside `$WIKI/` with its path, the evidence span, and a proposed remedy"
            in verify_output
            and "reported and never repaired" in verify_output,
            "<verify_output> does not name the outside-wiki findings channel with path, evidence span, and proposed remedy")

    # Canonical once: the hub carries no copy, and wiki_fix cites the block by
    # tag from <policy> without restating its rules or touching <delegate>.
    repo_root = AGENT.parents[3]
    hub = (repo_root / "plugins/knowledge_management/skills/wiki/SKILL.md").read_text(
        encoding="utf-8"
    )
    require("<wiki_tree_only>" not in hub,
            "wiki hub carries a copy of the <wiki_tree_only> boundary")
    wiki_fix = (repo_root / "plugins/knowledge_management/skills/wiki_fix/SKILL.md").read_text(
        encoding="utf-8"
    )
    policy = section(wiki_fix, "policy")
    require("<wiki_tree_only>" in policy,
            "wiki_fix <policy> does not cite <wiki_tree_only>")
    delegate_match = re.search(r"<delegate>(.*?)</delegate>", wiki_fix, re.DOTALL)
    require(delegate_match is not None, "wiki_fix has no <delegate> block")
    delegate = delegate_match.group(1)
    require("Do not duplicate its scope, re-list its checks, or narrow it unless the user supplied an explicit narrower scope."
            in flat(delegate),
            "wiki_fix <delegate> sentence was altered")
    require("<wiki_tree_only>" not in delegate,
            "wiki_fix places the boundary citation inside <delegate>")
    require("that block is the canonical statement of the write-authority boundary"
            in flat(policy),
            "wiki_fix <policy> does not cite the agent's <wiki_tree_only> block as canonical")


def check_wiki_tree_only(text: str) -> None:
    """Run the boundary contract and prove its fail branches.

    The negative self-test rebuilds the prior unbounded prompt (no
    <wiki_tree_only> block, unqualified remediation wording) and requires the
    check to reject it, then drops a carve-out from the block and requires the
    check to reject that too.
    """

    check_wiki_tree_only_contract(text)
    prior = re.sub(r"<wiki_tree_only>.*?</wiki_tree_only>", "", text, flags=re.DOTALL)
    prior = prior.replace(
        "**inside\n`<wiki_tree_only>`'s write boundary, autonomously apply every fix that is safe\nand deterministic, and surface only genuine judgment calls**",
        "**autonomously apply every fix that is safe and deterministic, and surface only genuine judgment calls**",
    )
    try:
        check_wiki_tree_only_contract(prior)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: wiki_tree_only check accepted prior text without the boundary"
        )
    no_carveout = text.replace(
        "and the session-local temporary files\n      the wiki skill explicitly permits outside the wiki tree",
        "",
    )
    try:
        check_wiki_tree_only_contract(no_carveout)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: wiki_tree_only check accepted a block missing a carve-out"
        )


def check_audit_heading_literal_template_contract(text: str) -> None:
    """Pin the literal audit log heading template.

    `<append_audit_log_entry>` prescribes the heading as the literal template
    with no added descriptive subject, keeping the severity counts and the
    `M pages updated, K pages split` fields machine-readable. The clean-audit
    zero-change form uses the same literal template shape, and settled legacy
    entries stay untouched under append-only.
    """

    block = flat(section(text, "append_audit_log_entry"))
    for phrase in [
        "## [YYYY-MM-DD HH:MM] audit | N blocking, N warn, N info; M pages updated, K pages split",
        "The heading line is the literal template above with no added subject",
        "no descriptive subject before or after the `audit |` separator",
        "`M pages updated, K pages split` fields",
        "The clean-audit zero-change form uses the same literal template shape",
        "## [YYYY-MM-DD HH:MM] audit | 0 blocking, 0 warn, 0 info; 0 pages updated, 0 pages split",
        "Keep descriptive detail in the entry body, never in the heading",
        "Do not rewrite settled legacy entries",
        "append-only protects them",
        "this rule governs future audit headings only",
    ]:
        require(phrase in block,
                f"<append_audit_log_entry> literal-template rule missing phrase: {phrase}")


def audit_heading_literal_template_prior(text: str) -> str:
    """Rebuild the prior wording that omitted the literal-template rule."""

    return text.replace(
        "    The heading line is the literal template above with no added subject:\n"
        "    write the counts by severity in the prescribed order and the\n"
        "    `M pages updated, K pages split` fields, with no descriptive subject\n"
        "    before or after the `audit |` separator. The clean-audit zero-change\n"
        "    form uses the same literal template shape\n"
        "    (`## [YYYY-MM-DD HH:MM] audit | 0 blocking, 0 warn, 0 info; 0 pages updated, 0 pages split`).\n"
        "    Keep descriptive detail in the entry body, never in the heading. Do not\n"
        "    rewrite settled legacy entries that carry a descriptive subject;\n"
        "    append-only protects them, and this rule governs future audit headings\n"
        "    only.\n\n",
        "",
    )


def check_audit_heading_literal_template(text: str) -> None:
    """Run the literal-template contract and prove its fail branches.

    The negative fixture reconstructs the prior text, whose zero-change form
    was only the parenthesized counts with no literal heading shape, and
    requires the check to reject it. A second fixture restores permission
    for an added descriptive subject and requires rejection too.
    """

    check_audit_heading_literal_template_contract(text)
    prior = audit_heading_literal_template_prior(text)
    require(prior != text,
            "self-test fixture did not reconstruct the prior audit-heading text")
    try:
        check_audit_heading_literal_template_contract(prior)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: audit-heading check accepted prior text without the literal-template rule"
        )
    permits_subject = text.replace(
        "with no added subject",
        "with an optional descriptive subject",
    )
    require(permits_subject != text,
            "self-test fixture did not restore permission for an added subject")
    try:
        check_audit_heading_literal_template_contract(permits_subject)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: audit-heading check accepted wording permitting an added subject"
        )


CLOCK_READ_COMMAND = "date '+%Y-%m-%d %H:%M'"
CLOCK_READ_POINTER_RE = re.compile(
    r"timestamp rule in `references/operational_discipline\.md`"
)


def _format_unit(template_text: str) -> str:
    """Return the flattened `> Format:` preamble unit of template_log.md."""
    lines = template_text.splitlines()
    start = next(
        (i for i, line in enumerate(lines) if line.startswith("> Format: ")),
        None,
    )
    require(start is not None, "template_log.md has no `> Format:` unit")
    unit: list[str] = []
    for line in lines[start:]:
        if unit and re.match(r"^> [A-Z][A-Za-z0-9_-]*: ", line):
            break
        if not line.startswith(">"):
            break
        unit.append(line)
    return flat("\n".join(unit))


def _hub_timestamp_paragraph(hub_text: str) -> str:
    marker = "**Every new heading carries a timestamp.**"
    start = hub_text.find(marker)
    require(start != -1, "wiki operational discipline has no timestamp paragraph")
    end = hub_text.find("\n\n", start)
    require(end != -1, "wiki timestamp paragraph is not terminated")
    return flat(hub_text[start:end])


def _log_entry_step(text: str) -> str:
    steps = re.findall(r"<step>(.*?)</step>", text, re.DOTALL)
    matches = [
        step for step in steps
        if "log.md" in step and "## [YYYY-MM-DD HH:MM]" in step
    ]
    require(
        len(matches) == 1,
        f"expected one log-entry step opening a timestamped heading, found {len(matches)}",
    )
    return flat(matches[0])


def check_log_heading_clock_read_contract(
    text: str,
    *,
    hub_text: str | None = None,
    template_text: str | None = None,
    import_text: str | None = None,
    wrapup_text: str | None = None,
) -> None:
    """Pin the clock-read instruction at every log-heading writer site.

    Each site that opens a `## [YYYY-MM-DD HH:MM]` log or audit heading reads
    the timestamp from `date '+%Y-%m-%d %H:%M'` where the heading is written
    rather than inventing it; the import and wrapup steps carry the command or
    point at the timestamp rule in `references/operational_discipline.md`.
    """
    repo_root = AGENT.parents[3]
    if hub_text is None:
        hub_text = (
            repo_root
            / "plugins/knowledge_management/skills/wiki/references/operational_discipline.md"
        ).read_text(encoding="utf-8")
    if template_text is None:
        template_text = (
            repo_root
            / "plugins/knowledge_management/skills/wiki/references/template_log.md"
        ).read_text(encoding="utf-8")
    if import_text is None:
        import_text = (
            repo_root / "plugins/knowledge_management/skills/wiki_import/SKILL.md"
        ).read_text(encoding="utf-8")
    if wrapup_text is None:
        wrapup_text = (
            repo_root / "plugins/knowledge_management/skills/wiki_wrapup/SKILL.md"
        ).read_text(encoding="utf-8")

    hub_paragraph = _hub_timestamp_paragraph(hub_text)
    require(
        CLOCK_READ_COMMAND in hub_paragraph,
        "wiki timestamp paragraph does not read the clock with date '+%Y-%m-%d %H:%M'",
    )
    require(
        "local 24-hour" in hub_paragraph,
        "wiki timestamp paragraph lost its local 24-hour wording",
    )

    format_unit = _format_unit(template_text)
    require(
        CLOCK_READ_COMMAND in format_unit,
        "template_log.md `> Format:` unit does not read the clock with date '+%Y-%m-%d %H:%M'",
    )

    audit_block = flat(section(text, "append_audit_log_entry"))
    require(
        CLOCK_READ_COMMAND in audit_block,
        "<append_audit_log_entry> does not read the clock with date '+%Y-%m-%d %H:%M'",
    )

    rotation_block = flat(section(text, "fix_log_rotation"))
    require(
        CLOCK_READ_COMMAND in rotation_block,
        "<fix_log_rotation> does not read the clock with date '+%Y-%m-%d %H:%M'",
    )

    for name, doc in (("wiki_import", import_text), ("wiki_wrapup", wrapup_text)):
        step = _log_entry_step(doc)
        require(
            CLOCK_READ_COMMAND in step or CLOCK_READ_POINTER_RE.search(step) is not None,
            f"{name} log-entry step neither reads the clock with date '+%Y-%m-%d %H:%M' "
            "nor points at the hub timestamp rule",
        )


def check_log_heading_clock_read(text: str) -> None:
    """Run the clock-read contract and prove its fail branch per writer site."""

    check_log_heading_clock_read_contract(text)
    repo_root = AGENT.parents[3]
    hub_text = (
        repo_root
        / "plugins/knowledge_management/skills/wiki/references/operational_discipline.md"
    ).read_text(encoding="utf-8")
    template_text = (
        repo_root / "plugins/knowledge_management/skills/wiki/references/template_log.md"
    ).read_text(encoding="utf-8")
    import_text = (
        repo_root / "plugins/knowledge_management/skills/wiki_import/SKILL.md"
    ).read_text(encoding="utf-8")
    wrapup_text = (
        repo_root / "plugins/knowledge_management/skills/wiki_wrapup/SKILL.md"
    ).read_text(encoding="utf-8")

    hub_prior = hub_text.replace(
        " in local 24-hour time, reading the\n"
        "timestamp from `date '+%Y-%m-%d %H:%M'` where the heading is written instead\n"
        "of guessing it. The time\n",
        " in local 24-hour time. The time\n",
    )
    require(hub_prior != hub_text, "self-test fixture did not reconstruct prior hub text")

    template_prior = template_text.replace(
        "> 24-hour wall-clock time, read from `date '+%Y-%m-%d %H:%M'` where the heading\n"
        "> is written, and it is what keeps every new heading unique.",
        "> 24-hour wall-clock time, and it is what keeps every new heading unique.",
    )
    require(template_prior != template_text,
            "self-test fixture did not reconstruct prior template text")

    agent_prior = text.replace(
        "      entries moved to. Read its timestamp from\n"
        "      `date '+%Y-%m-%d %H:%M'` where the heading is written instead of\n"
        "      guessing it. `rotate` is a member",
        "      entries moved to. `rotate` is a member",
    ).replace(
        "    Read the heading timestamp from `date '+%Y-%m-%d %H:%M'` where you write\n"
        "    the heading instead of guessing it.\n\n",
        "",
    )
    require(agent_prior != text, "self-test fixture did not reconstruct prior agent text")

    import_prior = import_text.replace(
        " Take the heading timestamp from `date '+%Y-%m-%d %H:%M'` where the heading "
        "is written, per the timestamp rule in `references/operational_discipline.md`.",
        "",
    )
    require(import_prior != import_text,
            "self-test fixture did not reconstruct prior wiki_import text")

    wrapup_prior = wrapup_text.replace(
        " Take the heading timestamp from `date '+%Y-%m-%d %H:%M'` where the heading "
        "is written, per the timestamp rule in `references/operational_discipline.md`.",
        "",
    )
    require(wrapup_prior != wrapup_text,
            "self-test fixture did not reconstruct prior wiki_wrapup text")

    stale_import = import_text.replace(
        "Take the heading timestamp from `date '+%Y-%m-%d %H:%M'` where the heading "
        "is written, per the timestamp rule in `references/operational_discipline.md`.",
        "Follow the hub's timestamp rule.",
    )
    require(stale_import != import_text,
            "self-test fixture did not reconstruct stale wiki_import pointer")

    prior_cases = [
        ("hub timestamp paragraph", dict(hub_text=hub_prior)),
        ("template_log Format unit", dict(template_text=template_prior)),
        ("auto_shaper_wiki", dict(agent_text=agent_prior)),
        ("wiki_import log-entry step", dict(import_text=import_prior)),
        ("wiki_wrapup log-entry step", dict(wrapup_text=wrapup_prior)),
        ("wiki_import stale hub timestamp pointer", dict(import_text=stale_import)),
    ]
    for label, overrides in prior_cases:
        agent = overrides.pop("agent_text", text)
        try:
            check_log_heading_clock_read_contract(agent, **overrides)
        except AssertionError:
            pass
        else:
            raise AssertionError(
                f"self-test: clock-read check accepted prior text at {label}"
            )


def check_lint_outcome_command_form_contract(text: str) -> None:
    """Pin the lint outcome line's command form in `<verify_output>`.

    A parent session copies the reported lint line and runs it from the
    repository root, so the line prints the counts alone or the resolved
    `python3 "$WIKI_SKILL/scripts/lint.py" "$WIKI"` invocation, never a
    bare shorthand that hits ENOENT from the repository root.
    """
    verify_output = flat(section(text, "verify_output"))
    require(
        "lint outcome line" in verify_output,
        "<verify_output> no longer names the final lint outcome line",
    )
    require(
        "counts alone" in verify_output,
        "<verify_output> does not permit the counts alone as the lint outcome line",
    )
    require(
        'python3 "$WIKI_SKILL/scripts/lint.py" "$WIKI"' in verify_output,
        "<verify_output> does not name the resolved lint invocation",
    )
    require(
        "actual paths substituted" in verify_output,
        "<verify_output> does not require the run's actual paths in the printed command",
    )
    require(
        "never print a bare shorthand" in verify_output
        and "python3 lint.py wiki" in verify_output,
        "<verify_output> does not forbid a bare shorthand with its example",
    )


def check_lint_outcome_command_form(text: str) -> None:
    """Run the lint outcome command-form contract and prove its fail branch."""

    check_lint_outcome_command_form_contract(text)

    prior = text.replace(
        "    The final lint outcome line prints the severity counts alone, or\n"
        "    prints them beside the resolved\n"
        '    `python3 "$WIKI_SKILL/scripts/lint.py" "$WIKI"` invocation with the\n'
        "    run's actual paths substituted for the `$WIKI_SKILL` and `$WIKI`\n"
        '    placeholders (`python3 "<resolved WIKI_SKILL>/scripts/lint.py"\n'
        '    "<resolved WIKI>"`), so a parent session that copies the line can\n'
        "    run it from the repository root; never print a bare shorthand such\n"
        "    as `python3 lint.py wiki` or the unsubstituted variable form. The\n"
        "    report also carries the log entry written, and a\n"
        "    per-file change report grouped as:",
        "    The final lint outcome line, the log entry written, and a\n"
        "    per-file change report grouped as:",
    )
    require(
        prior != text,
        "self-test fixture did not reconstruct the prior lint outcome text",
    )
    try:
        check_lint_outcome_command_form_contract(prior)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: lint outcome command-form check accepted prior text"
        )

    shorthand_allowed = text.replace(
        "never print a bare shorthand such\n"
        "    as `python3 lint.py wiki` or the unsubstituted variable form.",
        "a bare shorthand such as `python3 lint.py wiki` is acceptable.",
    )
    require(
        shorthand_allowed != text,
        "self-test fixture did not reconstruct the shorthand-permitting text",
    )
    try:
        check_lint_outcome_command_form_contract(shorthand_allowed)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: lint outcome command-form check accepted a bare shorthand"
        )


def check_stale_schema_convention_contract(text: str) -> None:
    """Pin the stale SCHEMA import/update convention classification.

    `<diff_block_classification>`'s contradicting-canonical-semantics branch
    names the superseded convention that tells import or update work to skip
    the `wiki_import` proposal gate as an illustration and requires an audit
    to surface it, not preserve it.
    """

    block = flat(section(text, "diff_block_classification"))
    require(
        "Write the wiki changes directly when asked to import or update" in block,
        "<diff_block_classification> lost the superseded SCHEMA import/update "
        "convention illustration",
    )
    require(
        "proposal gate" in block,
        "<diff_block_classification> lost the wiki_import proposal gate reference",
    )
    require(
        "contradicts the current mandatory three-H2 proposal gate" in block
        and "proposal-only precedence" in block,
        "<diff_block_classification> does not name the canonical semantics the "
        "stale convention contradicts",
    )
    require(
        "surfaced for the user, not preserved" in block,
        "<diff_block_classification> does not require surfacing the stale "
        "convention instead of preserving it",
    )


def stale_schema_convention_prior(text: str) -> str:
    """Rebuild the prior wording that lacked the stale-convention example."""

    return text.replace(
        "        origin contract, so it is surfaced, not kept. A `SCHEMA.md`\n"
        "        convention that tells import or update work to skip the\n"
        "        `wiki_import` proposal gate is a second motivating\n"
        "        illustration: a convention saying `Write the wiki changes\n"
        "        directly when asked to import or update` and apply them\n"
        "        instead of stopping for approval at the proposal step\n"
        "        contradicts the current mandatory three-H2 proposal gate and\n"
        "        proposal-only precedence, so it is surfaced for the user, not\n"
        "        preserved. An undeclared\n",
        "        origin contract, so it is surfaced, not kept. An undeclared\n",
    )


def check_stale_schema_convention(text: str) -> None:
    """Run the stale-convention contract and prove its fail branch."""

    check_stale_schema_convention_contract(text)
    prior = stale_schema_convention_prior(text)
    require(
        prior != text,
        "self-test fixture did not reconstruct the prior stale-convention text",
    )
    try:
        check_stale_schema_convention_contract(prior)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: stale-convention check accepted prior text without the example"
        )


def check_propagation_report_contract(text: str) -> None:
    """Pin the propagation-report fields inside `<verify_output>`.

    The final audit report must carry the closure report the hub's
    `<propagation_report>` requires, so the agent's own report contract names
    every closure field rather than only pointing at the hub.
    """

    verify_output = flat(section(text, "verify_output"))
    for phrase in [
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
    ]:
        require(phrase in verify_output,
                f"<verify_output> propagation report missing phrase: {phrase}")


def check_propagation_report(text: str) -> None:
    """Run the propagation-report contract and prove its fail branches."""

    check_propagation_report_contract(text)
    prior = text.replace(
        "    it. The report also carries the propagation report: the closure depth\n"
        "    reached, the pages visited, the pages read in full, the pages searched\n"
        "    or unreachable, the stale artifacts repaired by class (`updated`,\n"
        "    `narrowed`, `removed`, `contested`), the artifacts proven `not-stale`,\n"
        "    the second-pass result, the change event that started the run, and any\n"
        "    user narrowing recorded as a declared gap. A scoped run adds the per-entry\n",
        "    it. A scoped run adds the per-entry\n",
    )
    require(prior != text,
            "self-test fixture did not reconstruct the prior verify_output text")
    try:
        check_propagation_report_contract(prior)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: propagation-report check accepted prior text without the fields"
        )
    no_not_stale = text.replace("the artifacts proven `not-stale`,", "")
    require(no_not_stale != text,
            "self-test fixture did not drop the not-stale field")
    try:
        check_propagation_report_contract(no_not_stale)
    except AssertionError:
        pass
    else:
        raise AssertionError(
            "self-test: propagation-report check accepted text missing not-stale"
        )


def main() -> int:
    text = AGENT.read_text(encoding="utf-8")

    if "--only" in sys.argv:
        checks = {
            "heading_label_h1_review_only":
                lambda: check_heading_label_h1_review_only(text),
            "accepted_info_carveout":
                lambda: check_accepted_info_carveout(text),
            "premise_coherence":
                lambda: check_premise_coherence(text),
            "premise_coherence_completeness":
                lambda: check_premise_coherence_completeness(text),
            "premise_no_conflict_disposition":
                lambda: check_premise_no_conflict_disposition(text),
            "full_read_before_edit":
                lambda: check_full_read_before_edit(text),
            "narration_untouched":
                lambda: check_narration_untouched(text),
            "wiki_tree_only":
                lambda: check_wiki_tree_only(text),
            "audit_heading_literal_template":
                lambda: check_audit_heading_literal_template(text),
            "log_heading_clock_read":
                lambda: check_log_heading_clock_read(text),
            "lint_outcome_command_form":
                lambda: check_lint_outcome_command_form(text),
            "propagation_report":
                lambda: check_propagation_report(text),
            "stale_schema_convention":
                lambda: check_stale_schema_convention(text),
        }
        index = sys.argv.index("--only")
        name = sys.argv[index + 1] if index + 1 < len(sys.argv) else ""
        if name not in checks:
            print(
                f"FAIL: unknown check {name!r}; known: {', '.join(sorted(checks))}",
                file=sys.stderr,
            )
            return 1
        checks[name]()
        print(f"agent contract check: {name} — passed")
        return 0

    read_canonical = section(text, "read_canonical_references")
    working_set = section(text, "derive_page_audit_working_set")
    page_first = section(text, "page_first_iteration")
    scaffold = section(text, "scaffold_drift")
    raw_subtree = section(text, "raw_subtree_drift")
    contradiction = section(text, "cross_page_contradiction")
    audit_log = section(text, "append_audit_log_entry")
    iterate_policy = section(text, "iterate_page_first_not_check_first")

    # Orientation trim: the wiki-owned scaffold remains a full read, while
    # skill-owned canonical references are demand-loaded.
    require("Read `$WIKI/SCHEMA.md` end-to-end" in text, "SCHEMA full read was weakened")
    require("Read `$WIKI/index.md` end-to-end" in text, "index full read was weakened")
    recent_log = section(text, "read_recent_log")
    require("<resuming_an_existing_wiki>" in recent_log,
            "recent log read no longer cites the hub entry-anchor recipe")
    require('tail -n 350 "$WIKI/log.md"' not in text,
            "retired fixed-line log read idiom remains in the agent")
    require("without whole-file preloads" in read_canonical, "canonical orientation is not demand-loaded")
    require("by contiguous semantic block" in read_canonical, "wiki skill is not read by semantic block")
    require("<record_only_full_reads>" in read_canonical,
            "canonical read omits the full-read record rule")
    require("**Freshness**" in read_canonical,
            "canonical read omits the Freshness bullet")
    require("Defer the \"Page thresholds\" figure" in read_canonical, "threshold read is not deferred")
    require("as on-demand references" in read_canonical, "templates are not on-demand")
    require(re.search(r"read the relevant template section only when a\s+diff block needs interpretation", read_canonical),
            "template reads are not diff-block-scoped")
    require(re.search(r"`mkdir` calls in\s+`init_wiki\.sh`", raw_subtree),
            "raw subtree check does not derive from init_wiki.sh mkdir calls")
    require("quote only the relevant bucket descriptions" in raw_subtree,
            "raw taxonomy read is not scoped to relevant buckets")
    require("Read the canonical scaffold references" not in read_canonical,
            "old unconditional canonical-reference mandate remains")
    require("template_schema.md` —" not in read_canonical,
            "old template_schema full-read bullet remains")

    for command in [
        'diff -u "$WIKI/SCHEMA.md" "$WIKI_SKILL/references/template_schema.md"',
        'diff -u "$WIKI/index.md"  "$WIKI_SKILL/references/template_index.md"',
        '<(sed \'/^## \\[/,$d\' "$WIKI/log.md")',
    ]:
        require(command in scaffold, f"missing scaffold diff command: {command}")

    # Page-walk scoping: first audit covers all pages; incremental runs are
    # scoped by git evidence, additive grep hits, and contradiction peers.
    for phrase in [
        "First audit or unknown baseline",
        "the working set is the full page inventory",
        "Incremental audit",
        "git diff --name-status <baseline> -- \"$WIKI\"",
        "git status --short -- \"$WIKI\"",
        "unchanged since it last passed a cold walk stays out",
        "Read\n      both sides of the pair in full",
        "lint outcome\n    never gates page selection",
    ]:
        require(phrase in working_set, f"missing working-set contract phrase: {phrase}")

    require("a grep miss removes nothing" in flat(working_set),
            "leakage-prefilter sentence lost its no-removal half")

    # The prefilter sentence carries its own scope: an ordinary content search
    # for a cross-reference returns an excerpt, so only a leakage-prefilter hit
    # adds a page to the cold-read set.
    require(
        "A grep hit from this leakage prefilter adds the page to the full-read set"
        in flat(working_set),
        "leakage-prefilter sentence lost its prefilter scope",
    )

    # A narrower request scope confines the changed-page part of the cold-read
    # set, while the contradiction-peer carve-out still reads both sides of a
    # same-subject pair in full. A build that drops the scope rule, or writes it
    # as an unconditional restriction of the cold-read set, fails this pin.
    require(
        "restrict the changed-page part of the cold-read set to the pages under that "
        "scope, leaving the **Contradiction peers** rule to read both sides of a "
        "same-subject pair in full" in flat(working_set),
        "narrower-scope rule is missing its contradiction-peer carve-out",
    )

    require("read the page body in full" in page_first, "page-first walk no longer cold-reads pages")
    require("per-page subagents" in page_first, "optional page-boundary parallelism is not documented")
    require("read the\n    candidate peer pages in full" in contradiction,
            "contradiction peers are not full-read")
    require("Audit baseline:" in audit_log, "audit log does not record a future diff baseline")
    require("Cold page reads:" in audit_log, "audit log does not record the read set")

    # Clean audits must still leave a baseline; otherwise an incremental re-run
    # of an already-clean wiki falls back to a full re-read — the task's
    # headline saving. (Real end-to-end behavior is checked by an operator
    # run/re-run, not here; this only pins the prose contract.)
    compile_list = section(text, "compile_issue_list")

    require("append_audit_log_entry" in flat(compile_list),
            "clean-exit path no longer records the audit baseline before reporting clean")
    require("on every completed audit" in flat(audit_log),
            "audit log entry is not pinned to every audit; clean runs would skip the baseline")
    require("zero-change outcome entry" in flat(audit_log),
            "append_audit_log_entry does not sanction the clean-audit baseline record")

    # The baseline moves only over a complete read; otherwise the entry repeats
    # the previous baseline. This is the clause that keeps a partial run from
    # making the next audit skip pages nobody read.
    require("only when this run read in full every page that changed since the "
            "previous usable baseline" in flat(audit_log),
            "audit log no longer conditions the baseline on a complete read")
    require("repeats the previous usable baseline unchanged" in flat(audit_log),
            "audit log no longer holds the previous baseline on a partial read")
    require("`Cold page reads:` lists only the pages this run read in full" in flat(audit_log),
            "Cold page reads is not scoped to full reads")

    advance_checked = section(text, "advance_checked_dates")
    require("set `checked` to today's date in that page's frontmatter when the page "
            "already carries the field" in flat(advance_checked),
            "checked stamp sentence is missing from the write step")
    require("`<confirm_large_bulk_changes>`, which gates fixes, does not apply to it"
            in flat(advance_checked),
            "checked stamp is not exempted from bulk-change confirmation")

    require("Run one cold full read for each page in that set" in iterate_policy,
            "page-first policy no longer requires cold full reads")

    reflective_checks = [
        "topic_mixing",
        "type_anatomy_mismatch",
        "section_order_or_gaps",
        "procedure_instance_leakage",
        "procedure_vs_concept_misclassification",
        "tag_drift",
        "provenance_violation",
        "external_source_pointer",
        "confidence_violation",
        "cross_page_contradiction",
    ]
    for check in reflective_checks:
        require(check in text, f"reflective check missing from agent text: {check}")

    # Banned mechanisms from the deferred attempt stay absent.
    banned_patterns = {
        "grep-gated page selection": r"grep[- ]gated page selection",
        "lint-clean skip": r"lint[^.\n]{0,80}clean[^.\n]{0,80}skip[^.\n]{0,80}page",
        "size-scaled read cap": r"size[- ]scaled read cap|read cap|cap[^.\n]{0,40}read",
        "grep hit as read precondition": r"grep hit[^.\n]{0,80}precondition[^.\n]{0,80}read",
    }
    for label, pattern in banned_patterns.items():
        require(re.search(pattern, text, re.IGNORECASE) is None, f"banned mechanism present: {label}")

    pages = {
        "concepts/widget-default.md",
        "concepts/widget-policy.md",
        "procedures/widget-default-procedure.md",
        "concepts/unchanged-reference.md",
    }
    contradiction_peers = {
        "concepts/widget-default.md": {"concepts/widget-policy.md"},
    }

    first = derive_cold_reads(pages, None, set(), set(), contradiction_peers)
    require(first == pages, f"first-audit fallback read set wrong: {sorted(first)}")

    second = derive_cold_reads(
        pages,
        "abc123",
        {"concepts/widget-default.md"},
        set(),
        contradiction_peers,
    )
    require(
        second == {"concepts/widget-default.md", "concepts/widget-policy.md"},
        f"incremental contradiction read set wrong: {sorted(second)}",
    )

    ungreppable_procedure = derive_cold_reads(
        pages,
        "abc123",
        {"procedures/widget-default-procedure.md"},
        set(),
        contradiction_peers,
    )
    require(
        ungreppable_procedure == {"procedures/widget-default-procedure.md"},
        f"ungreppable procedure read set wrong: {sorted(ungreppable_procedure)}",
    )

    baseline_cases = [
        ("abc123", {"concepts/a.md", "procedures/b.md"},
         {"concepts/a.md", "procedures/b.md"}, "def456", "def456"),
        ("abc123", {"concepts/a.md", "procedures/b.md"},
         {"concepts/a.md"}, "def456", "abc123"),
        (None, {"concepts/a.md", "procedures/b.md"},
         {"concepts/a.md"}, "def456", "unavailable"),
        (None, {"concepts/a.md", "procedures/b.md"},
         {"concepts/a.md", "procedures/b.md"}, "def456", "def456"),
    ]
    for previous, changed, read_in_full, current, expected in baseline_cases:
        actual = derive_recorded_baseline(previous, changed, read_in_full, current)
        require(
            actual == expected,
            f"recorded baseline wrong for previous={previous!r}, "
            f"read_in_full={sorted(read_in_full)}: {actual!r} != {expected!r}",
        )

    semantic_flags = []
    if {"concepts/widget-default.md", "concepts/widget-policy.md"} <= second:
        semantic_flags.append("cross_page_contradiction")
    if "procedures/widget-default-procedure.md" in ungreppable_procedure:
        semantic_flags.append("procedure_vs_concept_misclassification")

    require(
        semantic_flags == [
            "cross_page_contradiction",
            "procedure_vs_concept_misclassification",
        ],
        f"fixture semantic flags wrong: {semantic_flags}",
    )

    check_heading_label_h1_review_only(text)
    check_accepted_info_carveout(text)
    check_premise_coherence(text)
    check_premise_coherence_completeness(text)
    check_premise_no_conflict_disposition(text)
    check_full_read_before_edit(text)
    check_narration_untouched(text)
    check_wiki_tree_only(text)
    check_audit_heading_literal_template(text)
    check_log_heading_clock_read(text)
    check_lint_outcome_command_form(text)
    check_propagation_report(text)
    check_stale_schema_convention(text)

    print("auto_shaper_wiki contract trace:")
    print(f"  first audit cold reads: {', '.join(sorted(first))}")
    print(f"  second audit cold reads: {', '.join(sorted(second))}")
    print(f"  ungreppable procedure cold reads: {', '.join(sorted(ungreppable_procedure))}")
    print(f"  fixture semantic flags: {', '.join(semantic_flags)}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
