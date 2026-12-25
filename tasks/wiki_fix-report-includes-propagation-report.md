---
description: "Add the propagation_report fields to wiki_fix's report contract and auto_shaper_wiki's verify_output so every audit report carries the closure fields."
scope: plugins/knowledge_management
created: 2026-12-25T22:04:46Z
updated: 2026-12-25T22:04:46Z
status: open
reported-by: "Andreas Hoffmann"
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
3. Coordinate with [the unfiltered-closure task](wiki_propagation-closure-unfiltered-run.md), which owns the no-filter rule and full-dependent read on the hub side; this task owns the report-contract fields.
4. Extend `tests/wiki/layer1/` contract checks (for example `agent_contract.py` and a wiki_fix report contract check wired into `run.sh`) to pin the propagation-report fields in both files, with a negative fixture failing on the prior contracts. Follow the version-bump rules for `knowledge_management`, `wiki_fix`, and `auto_shaper_wiki` in the implementing commit.

## Acceptance

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<verify_output>` names the propagation-report fields, `plugins/knowledge_management/skills/wiki_fix/SKILL.md` `<surface_report>` and `<final>` name them among the relayed report contents, and the hub `<lint_and_audit_report>` broad-path sentence names the propagation report; `rg -n "propagation_report|closure depth|pages read in full"` matches in those files.
- A deterministic Layer 1 contract check under `tests/wiki/layer1/` asserts both contracts and fails on the prior text. `bash tests/wiki/run_all.sh` and `make lint` pass.
- The deployed agent and wiki_fix copies match the repository body after deployment; report any pending deployment rather than claiming it landed.
