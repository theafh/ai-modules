---
description: "Add the propagation_report fields to wiki_fix's report contract and auto_shaper_wiki's verify_output so every audit report carries the closure fields."
scope: plugins/knowledge_management
created: 2026-12-25T22:04:46Z
updated: 2026-12-29T00:14:42Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Include the propagation report in the wiki_fix and auto_shaper_wiki report contracts

## Goal

`wiki_fix` and `auto_shaper_wiki` name the propagation-closure report fields in their report contracts, so an audit that splits, merges, renames, archives, or corrects a claim cannot return a final report that omits the closure depth, visited pages, read-in-full pages, searched/unreachable pages, repaired classes, not-stale artifacts, and second-pass result.

## Context

- `plugins/knowledge_management/skills/wiki/SKILL.md` `<evidence_change_propagation>` requires the closure report through `<propagation_report>` in `<output_contract>`; `auto_shaper_wiki.md` `<verify_propagation_closure>` says `Report the closure through <propagation_report> in the hub's <output_contract>.`
- `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<verify_output>` enumerates the final lint outcome line, the log entry, and the per-file change report, but omits the `<propagation_report>` fields. `plugins/knowledge_management/skills/wiki_fix/SKILL.md` `<surface_report>` and `<final>` enumerate the relayed report fields without naming the propagation report (post-review commit `3fa50854` changed the relay to require the complete agent report verbatim, which helps only if the agent's own contract emits the closure fields). The hub `wiki/SKILL.md` `<lint_and_audit_report>` for the broad path returns only the per-file change list and audit-complete line, not the closure fields.
- Observed in session `ses_d722f953` (OpenCode, 2026-12-19): its synthetic final report split two pages and repointed links, then ended `audit complete — 8 issues resolved, 0 contested pages flagged` with no closure fields. The weekly review's verifier found the same omission in the front-end contract.
- Repository source and deployed copies agree on the current contracts.

## Approach

1. In `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<verify_output>`, add the `<propagation_report>` fields required by the hub's `<output_contract>`: closure depth, pages visited, pages read in full, pages searched or unreachable, stale artifacts repaired by class (`updated`, `narrowed`, `removed`, `contested`), artifacts proven `not-stale`, the second-pass result, the change event, and any declared user narrowing.
2. In `plugins/knowledge_management/skills/wiki_fix/SKILL.md` `<surface_report>` and `<final>`, name the same propagation-report fields among what the final response carries; keep the verbatim-relay requirement from `3fa50854` and do not duplicate the whole protocol there. Update the hub `wiki/SKILL.md` `<lint_and_audit_report>`'s broad-path sentence to include the propagation report alongside the per-file change list and audit-complete line.
3. Coordinate with [the unfiltered-closure task](../wiki_propagation-closure-unfiltered-run.md), which owns the no-filter rule and full-dependent read on the hub side; this task owns the report-contract fields. Also coordinate with [the lint outcome command form task](wiki_auto-shaper-lint-outcome-command-form.md) and [the premise reporting branch task](wiki_auto-shaper-premise-reporting-branch.md), which also edit `<verify_output>` in `auto_shaper_wiki.md`; keep each other's lint-outcome, premise-line, and propagation-report clauses.
4. Extend `tests/wiki/layer1/` contract checks to pin the propagation-report fields at all three edit sites: `agent_contract.py` for `auto_shaper_wiki.md` `<verify_output>`, a wiki_fix report contract check wired into `run.sh` for `wiki_fix/SKILL.md` `<surface_report>` and `<final>`, and `hub_output_contract.py` for the hub `<lint_and_audit>` entry's `names` list (`OPERATIONS["\`<lint_and_audit>\`"]["names"]`), each with a negative fixture failing on the prior contracts.

## Acceptance

- Each named block carries the propagation report inside the block itself: `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<verify_output>` names the closure depth, pages visited, pages read in full, pages searched or unreachable, repaired classes (`updated`, `narrowed`, `removed`, `contested`), `not-stale` artifacts, and the second-pass result; `plugins/knowledge_management/skills/wiki_fix/SKILL.md` `<surface_report>` and `<final>` name the same fields among the relayed report contents; and the hub `plugins/knowledge_management/skills/wiki/SKILL.md` `<lint_and_audit_report>` broad-path sentence names the propagation report (by `<propagation_report>` tag or its fields). A block-scoped check that extracts each named block and asserts those field names inside it fails on the prior text, where `<verify_output>`, `<surface_report>`, `<final>`, and `<lint_and_audit_report>` carry none of them.
- A deterministic Layer 1 contract check under `tests/wiki/layer1/` asserts all three contracts — the agent `<verify_output>` in `agent_contract.py`, `wiki_fix` `<surface_report>`/`<final>` in a report contract check wired into `run.sh`, and the hub `<lint_and_audit_report>` broad-path sentence through `hub_output_contract.py`'s `<lint_and_audit>` `names` list — and fails on the prior text. `bash tests/wiki/run_all.sh` and `make lint` pass.
- The deployed agent and wiki_fix copies match the repository body after deployment; report any pending deployment rather than claiming it landed.
