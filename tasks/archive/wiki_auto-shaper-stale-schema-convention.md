---
description: "Make auto_shaper_wiki surface the stale SCHEMA convention that tells import/update work to skip the wiki_import proposal gate, instead of preserving it."
scope: plugins/knowledge_management
created: 2026-12-25T22:04:46Z
updated: 2026-12-29T04:31:58Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Surface the stale SCHEMA import/update convention in wiki audits

## Goal

A wiki audit surfaces the superseded SCHEMA convention that tells import or update work to apply changes `instead of stopping for approval at the proposal step of wiki_import`, because it contradicts the current mandatory three-H2 proposal gate and proposal-only precedence. The audit either names it as a drift block to surface or classifies it under the existing contradicting-canonical-semantics branch instead of preserving it.

## Context

- `plugins/knowledge_management/skills/wiki_import/SKILL.md` `<propose_then_act>` requires the full three-H2 proposal before the first wiki-page write on both branches and gives proposal-only/review precedence; the explicit apply-authorization branch still emits the proposal first. The superseded SCHEMA convention instead says: `Write the wiki changes directly when asked to import or update. A request to ... Apply the changes and report them afterwards, instead of stopping for approval at the proposal step of wiki_import.`
- `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<diff_block_classification>` already says a wiki-only block that contradicts canonical semantics is surfaced for the user rather than preserved, and `<scaffold_alignment_is_in_scope>` repeats that content goes only when it contradicts canonical semantics and then by surfacing it. The canonical `references/template_schema.md` does not name this superseded bullet, and the audit observed in `ses_d722f209` (OpenCode, 2026-12-19) saw it in the SCHEMA diff at 10:20:37, preserved it, and never surfaced it.
- Post-review commit `700b7e91` changed provenance narration and premise coherence, not the SCHEMA convention classification.

## Approach

1. Make the stale convention discoverable by the audit. Add the superseded `Write the wiki changes directly when asked to import or update` convention as an explicit example in `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<diff_block_classification>`'s contradicting-canonical-semantics branch, beside the `### raw/ Frontmatter` illustration: a SCHEMA convention that tells import or update work to skip the `wiki_import` proposal gate contradicts current canonical semantics and is surfaced, not preserved.
2. Keep the existing general rule that a wiki-only extension that merely extends the canon is preserved; do not turn every SCHEMA customization into drift. Do not auto-delete the owner's convention: the disposition is surface for the user. Keep the `template_schema.md` canonical schema free of a stale-convention list unless the example needs a pointer there.
3. Extend the Layer 1 contract checks under `tests/wiki/layer1/` to pin the new classification or template note, with a negative fixture failing on the prior text. Follow the version-bump rules for `knowledge_management`, `wiki`, and `auto_shaper_wiki` in the implementing commit.

## Acceptance

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<diff_block_classification>` names the superseded import/update convention as an example under the contradicting-canonical-semantics branch and requires an audit to surface it. A check scoped to that block, reading it with hard wraps collapsed, matches the example's distinctive phrase (`Write the wiki changes directly` or `proposal gate`) and fails on the prior text.
- A deterministic Layer 1 contract check under `tests/wiki/layer1/` asserts the rule and fails on the prior text. `bash tests/wiki/run_all.sh` and `make lint` pass.
- The deployed skill and agent copies match the repository body after deployment; report any pending deployment rather than claiming it landed.
