---
description: "Reconcile auto_shaper_wiki's conflicting rules on intentional length-only heading-label info findings so one rule wins and the live info bucket stays unreviewed-only."
scope: plugins/knowledge_management
created: 2026-12-25T22:04:46Z
updated: 2026-12-25T22:06:56Z
status: open
reported-by: "Andreas Hoffmann"
---

# Reconcile auto_shaper_wiki's accepted-info contradiction

## Goal

`auto_shaper_wiki` states one rule for an intentional length-only `heading-label` info finding: either it is recorded once as an `- Accepted finding:` bullet in `$WIKI/SCHEMA.md`'s `## Lint` section, or it is left standing with only the owner's request required to accept it. The `<lint_clean>` clean bar and `<fix_heading_label>` agree, and a future audit does not re-justify the same finding.

## Context

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<lint_clean>` says: `Every info-level finding that is intentional is recorded once as an - Accepted finding: … bullet in $WIKI/SCHEMA.md's ## Lint section, which drops it from the live report and the live counts, so the live info bucket at exit holds only findings no one has reviewed yet.` The same rule appears in `<relint_until_clean>`, `<verify_output>`, and `<linter_is_truth_for_structure>`, and the hub `plugins/knowledge_management/skills/wiki/SKILL.md` `<inline_iteration_loop>` states the accepted-finding route with no heading-label carve-out.
- `<fix_heading_label>`'s **Length-only findings.** branch says the opposite: `A heading-label finding whose only problem is structural text past 60 characters is acceptable info: leave it standing, and record it with an - Accepted finding: bullet only when the owner asks to accept it.`
- Observed in session `ses_d722f851` (OpenCode, 2026-12-19): its log recorded `Remaining lint: 12 heading-label length-only info findings, left standing as acceptable info per the heading-label rule.` The weekly review's sweep found the remerge child `ses_d722f209` leaving 19 live.
- Repository source and deployed copies agree on both passages.

## Approach

1. Add length-only `heading-label` findings to `<lint_clean>`'s explicit carve-out list (alongside the log-rotation and `raw/` filename carve-outs) and mirror the carve-out in the hub's accepted-finding route, so the `<fix_heading_label>` leave-standing rule wins without an Accepted bullet. Remove the contradictory general wording that would require an Accepted bullet for a length-only finding, so no agent can satisfy both readings.
2. Keep `<remediate>`, `<relint_until_clean>`, `<verify_output>`, and `<linter_is_truth_for_structure>` consistent with the chosen rule, and update the `## Lint` grammar documentation only if the chosen rule changes what a bullet records.
3. Extend `tests/wiki/layer1/agent_contract.py` (and its `tests/wiki/layer1/run.sh` wiring) to pin the chosen rule and prove the opposite branch is gone, with a negative fixture failing on the prior contradictory text. Follow the version-bump rules for `knowledge_management` and `auto_shaper_wiki` in the implementing commit.

## Acceptance

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` carries the length-only `heading-label` carve-out in `<lint_clean>` and the hub's accepted-finding route, and no longer contradicts it with an every-intentional-info-is-accepted rule; the leave-standing disposition is stated consistently across `<lint_clean>`, `<fix_heading_label>`, `<remediate>`, `<relint_until_clean>`, `<verify_output>`, and `<linter_is_truth_for_structure>`, and the hub route agrees.
- A deterministic Layer 1 contract check under `tests/wiki/layer1/` asserts the carve-out disposition and fails on the prior contradictory text. `bash tests/wiki/run_all.sh` and `make lint` pass.
- The deployed agent and wiki skill copies match the repository body after deployment; report any pending deployment rather than claiming it landed.
