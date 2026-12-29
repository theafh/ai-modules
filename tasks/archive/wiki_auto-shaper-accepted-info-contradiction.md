---
description: "Reconcile auto_shaper_wiki's conflicting rules on intentional length-only heading-label info findings so one rule wins and the live info bucket stays unreviewed-only."
scope: plugins/knowledge_management
created: 2026-12-25T22:04:46Z
updated: 2026-12-29T04:11:50Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Reconcile auto_shaper_wiki's accepted-info contradiction

## Goal

`auto_shaper_wiki` states one rule for an intentional length-only `heading-label` info finding: either it is recorded once as an `- Accepted finding:` bullet in `$WIKI/SCHEMA.md`'s `## Lint` section, or it is left standing with only the owner's request required to accept it. The `<lint_clean>` clean bar and `<fix_heading_label>` agree, and a future audit does not re-justify the same finding.

## Context

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<lint_clean>` says: `Every info-level finding that is intentional is recorded once as an - Accepted finding: … bullet in $WIKI/SCHEMA.md's ## Lint section, which drops it from the live report and the live counts, so the live info bucket at exit holds only findings no one has reviewed yet.` The same rule appears in `<relint_until_clean>`; `<linter_is_truth_for_structure>` states the route's scope only, and `<verify_output>` carries only report shape with no accepted-finding wording. The hub `plugins/knowledge_management/skills/wiki/SKILL.md` `<inline_iteration_loop>` states the accepted-finding route with no heading-label carve-out.
- `<fix_heading_label>`'s **Length-only findings.** branch says the opposite: `A heading-label finding whose only problem is structural text past 60 characters is acceptable info: leave it standing, and record it with an - Accepted finding: bullet only when the owner asks to accept it.`
- Observed in session `ses_d722f851` (OpenCode, 2026-12-19): its log recorded `Remaining lint: 12 heading-label length-only info findings, left standing as acceptable info per the heading-label rule.` The weekly review's sweep found the remerge child `ses_d722f209` leaving 19 live.
- Repository source and deployed copies agree on both passages.

## Approach

1. Add length-only `heading-label` findings to `<lint_clean>`'s explicit carve-out list (alongside the log-rotation and `raw/` filename carve-outs) and mirror the carve-out in the hub's accepted-finding route, so the `<fix_heading_label>` leave-standing rule wins without an Accepted bullet. Coordinate with [the inline-update propagation closure task](wiki_inline-update-propagation-closure.md), which also edits the hub's `<inline_iteration_loop>` to cite the propagation closure; keep each other's accepted-finding carve-out and propagation rule. Coordinate also with [the hub split task](../wiki_skill-loaded-content-truncation.md), which lands after this task, moves `<inline_iteration_loop>` into a reference, and re-points the contract check. Narrow `<lint_clean>`'s general sentence rather than deleting it: keep the `- Accepted finding:` bullet route for every other intentional info-level finding (for example `size`, which `<topic_separation>` and `<fix_oversized_page>` still require to be recorded as a bullet), and rewrite the "live info bucket at exit holds only findings no one has reviewed yet" clause to account for the carve-outs, so no agent can satisfy both readings.
2. Keep the blocks that state the rule — `<lint_clean>`, `<fix_heading_label>`, `<relint_until_clean>`, and `<linter_is_truth_for_structure>` — consistent with the chosen rule; `<remediate>` carries the rule through its `<fix_heading_label>` child, and `<verify_output>` carries only report shape and is left unchanged. Update the `## Lint` grammar documentation only if the chosen rule changes what a bullet records.
3. Extend `tests/wiki/layer1/agent_contract.py` (and its `tests/wiki/layer1/run.sh` wiring) to pin the chosen rule and prove the opposite branch is gone, with a negative fixture failing on the prior contradictory text. Follow the version-bump rules for `knowledge_management` and `auto_shaper_wiki` in the implementing commit.

**Out of scope:** deploying the edited components; `make deploy` and `make update` are user-gated and run only when the user asks, so the implementing report notes any pending deployment instead of claiming it landed.

## Acceptance

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` carries the length-only `heading-label` carve-out in `<lint_clean>` and the hub's accepted-finding route, and no longer contradicts it with an every-intentional-info-is-accepted rule; the leave-standing disposition is stated consistently across `<lint_clean>`, `<fix_heading_label>`, `<relint_until_clean>`, and `<linter_is_truth_for_structure>`, and the hub route agrees. A non-length-only intentional info-level finding (such as `size`) still names the `- Accepted finding:` bullet route.
- A deterministic Layer 1 contract check under `tests/wiki/layer1/` asserts the carve-out disposition and fails on the prior contradictory text. `bash tests/wiki/run_all.sh` and `make lint` pass.
- The repository sources of `plugins/knowledge_management/agents/auto_shaper_wiki.md` and `plugins/knowledge_management/skills/wiki/SKILL.md` are the verified copies: both tree artefacts hold the reconciled disposition, and the implementing report records deployment status as a note without claiming a deployment the implementer did not run.
