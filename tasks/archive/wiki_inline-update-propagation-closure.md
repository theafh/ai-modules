---
description: "Make an inline wiki page update run the evidence-change propagation closure and report it through <propagation_report> instead of stopping at lint."
scope: plugins/knowledge_management/skills/wiki
created: 2026-12-25T22:04:46Z
updated: 2026-12-29T00:43:56Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Close an inline wiki update over the propagation frontier

## Goal

An inline wiki page update that corrects a claim or creates or edits a `raw/` sidecar runs the evidence-change propagation closure and reports it through `<propagation_report>` before the operation is complete. Lint alone is not completion for a change event; the inline path cannot stop after `lint.py` and omit the closure.

## Context

- The hub `plugins/knowledge_management/skills/wiki/SKILL.md` already defines the rule in `<evidence_change_propagation>`: a source or claim change closes over the wiki before it is done, seeded with `python3 "$WIKI_SKILL/scripts/propagation.py" --wiki "$WIKI" --source <path> --fingerprint "<text>"` (or `--page <path>`), and reported through `<propagation_report>` in `<output_contract>`. Its `<write_or_update_pages>` has the **Claim-correcting updates close over the wiki.** bullet, and `<close_propagation>` states the closing step, but that block sits under `<ingest>` only.
- The inline path in `<lint_and_audit>` (`<narrow_inline_checks>` and `<inline_iteration_loop>`) describes running lint, fixing findings, and logging the counts; it never mentions the propagation closure or `<propagation_report>`. An agent following the inline path can stop at lint.
- Observed in session `ses_d7719f50` (OpenCode, 2026-12-18): it created `wiki/raw/notes/seibert-media-limit-2026-12-17.md` and corrected claims on three pages at 12:07:22, ran only `lint.py --quiet` at 12:07:41, and reached IDLE outcome=succeeded with no `propagation` string in the session. The weekly review's sweep also found `ses_d722f851` (`auto_shaper_wiki`) editing pages and running only lint, and `ses_d722f953` and `claude_67a441fc` adding the same omission for a follow-up edit and a raw sidecar.
- Repository source and the deployed copies under `~/.config/opencode/skills/wiki` and `~/.claude/skills/wiki` carry the same text.

## Approach

1. In `plugins/knowledge_management/skills/wiki/SKILL.md`, make the inline-update closing steps carry the closure explicitly. Add the propagation seed (`propagation.py --wiki "$WIKI" --source <path> --fingerprint "<text>"` or `--page <path>`), the read-every-dependent-in-full step, and the `<propagation_report>` requirement to `<write_or_update_pages>`'s closing steps and cite the rule from `<narrow_inline_checks>` / `<inline_iteration_loop>` so an inline update cannot stop at lint. Also rewrite the narrow-path sentence of `<lint_and_audit_report>` in `<output_contract>` in place — currently "For the narrow inline path, return the final finding counts by severity, logged to `log.md` as `<inline_iteration_loop>` directs." — so that an inline update which carried a change event returns the `<propagation_report>` alongside the finding counts, leaving the broad-path sentence for the sibling report task. Rewrite `<run_linter_and_iterate>`'s "Fix every blocking finding before declaring complete" sentence in place so it no longer declares lint the completion bar, pointing instead at `<evidence_change_propagation>` and `<close_propagation>`. Keep the existing one canonical statement in `<evidence_change_propagation>` and cite it rather than restating the whole protocol.
2. Preserve the exemption for a typo, link repair, or formatting fix, which runs no closure, and keep the closure scoped to the change events `<evidence_change_propagation>` names.
3. Extend the deterministic Layer 1 contract checks under `tests/wiki/layer1/` (for example `propagation_wiring_contract.py` and/or `hub_output_contract.py`) to pin that the inline path names the closure seed and `<propagation_report>`, with a negative case failing on the prior text that stopped at lint. Follow the repository's version-bump rules for the `knowledge_management` plugin and skill in the implementing commit.

Coordinate with [the unfiltered-closure task](../wiki_propagation-closure-unfiltered-run.md) and [the report-contract task](wiki_fix-report-includes-propagation-report.md): all three edit the hub's propagation contract and `tests/wiki/layer1/`, so keep the one canonical statement in `<evidence_change_propagation>` and each other's clauses when applying. Also coordinate with [the accepted-info contradiction task](../wiki_auto-shaper-accepted-info-contradiction.md), which adds the length-only heading-label carve-out to the same `<inline_iteration_loop>`; keep each other's clauses. Also coordinate with [the hub split task](../wiki_skill-loaded-content-truncation.md), which moves `<write_or_update_pages>` and `<evidence_change_propagation>` into references and re-points the checks that locate them; land before it, so its split carries this rule and the check into the moved reference.

## Acceptance

- `plugins/knowledge_management/skills/wiki/SKILL.md` `<write_or_update_pages>` and the inline-path blocks `<narrow_inline_checks>` / `<inline_iteration_loop>` state that an inline update with a change event runs the propagation closure seeded by `propagation.py` and reports it through `<propagation_report>`, and the typo/link-repair exemption remains. The narrow-path sentence of `<lint_and_audit_report>` in `<output_contract>` also names `<propagation_report>` for an inline update that carried a change event.
- A deterministic Layer 1 check under `tests/wiki/layer1/` asserts that each of `<write_or_update_pages>`, `<narrow_inline_checks>`, and `<inline_iteration_loop>` contains both `propagation.py` and `<propagation_report>`, asserts the narrow-path sentence of `<lint_and_audit_report>` names `<propagation_report>`, and a named check asserts the typo/link-repair exemption remains; its self-test or negative fixture fails on the pre-fix hub text (which lacks both tokens in those blocks). `bash tests/wiki/run_all.sh` (or the scoped Layer 1 invocation) and `make lint` pass.
- `plugins/knowledge_management/skills/wiki/SKILL.md` `<run_linter_and_iterate>` no longer declares lint the completion bar: its rewritten sentence cites `<evidence_change_propagation>` / `<close_propagation>`, and the deterministic Layer 1 check under `tests/wiki/layer1/` asserts the block names the closure and carries no lint-completion claim.
- The deployed copies under `~/.config/opencode/skills/wiki` and `~/.claude/skills/wiki` match the repository source after deployment; if deployment is not part of the implementing commit, report the pending deployment rather than claiming the deployed copy changed.
