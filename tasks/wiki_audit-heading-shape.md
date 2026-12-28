---
description: "Require auto_shaper_wiki's audit log heading to be the literal prescribed template with no added subject, keeping counts and pages fields machine-readable."
scope: plugins/knowledge_management/agents
created: 2026-12-25T22:04:46Z
updated: 2026-12-28T23:01:43Z
status: implemented
reported-by: "Andreas Hoffmann"
implemented-by: Andreas Hoffmann
design-extended: false
---

# Make the audit log heading the literal template shape

## Goal

`auto_shaper_wiki` writes the audit entry heading as the literal template `## [YYYY-MM-DD HH:MM] audit | N blocking, N warn, N info; M pages updated, K pages split`, with no added descriptive subject and no omitted page counts, so audit entries stay machine-readable across wikis.

## Context

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<append_audit_log_entry>` prescribes the heading template `## [YYYY-MM-DD HH:MM] audit | N blocking, N warn, N info; M pages updated, K pages split` and the clean-audit zero-change form. It does not state that the heading line is literal with no added subject.
- Observed in session `ses_d722f209` (OpenCode, 2026-12-19): it wrote `## [2026-12-19 11:35] audit | Full-wiki pass: 2 md-style fixes, 5 semantic fixes, scaffold alignment; 0 blocking, 0 warn, 89 info`, replacing the prescribed `M pages updated, K pages split` fields with a descriptive subject. The weekly review's verifier confirmed the deviation; the entry body still listed the changed files, so the impact is structural.
- Repository source and deployed copies agree on the current text. The repository's own `wiki/log.md` holds an older settled `audit | ...` heading with a descriptive subject; append-only protects settled entries, so the task changes future audit headings only.

## Approach

1. In `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<append_audit_log_entry>`, state that the heading line is the literal template with no added subject: counts by severity in the prescribed order and the `M pages updated, K pages split` fields, and the clean-audit zero-change form uses the same literal shape. Keep descriptive detail in the entry body, not the heading. Do not rewrite settled legacy entries; append-only protects them.
2. Keep the audit heading template and the `template_log.md` generic heading format consistent; do not add a new heading format.
3. Extend `tests/wiki/layer1/agent_contract.py` (and its `tests/wiki/layer1/run.sh` wiring) to pin the literal-template rule, with a negative fixture failing on the prior text. Follow the version-bump rules for `knowledge_management` and `auto_shaper_wiki` in the implementing commit.

## Acceptance

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<append_audit_log_entry>` states the audit heading is the literal template with no added subject, naming `N blocking, N warn, N info; M pages updated, K pages split` and the zero-change form; `rg -n "literal template" plugins/knowledge_management/agents/auto_shaper_wiki.md` and `rg -n "no added subject" plugins/knowledge_management/agents/auto_shaper_wiki.md` each exit 0 (both exit 1 on the prior text, so the pair flips only when the rule is added), and the Layer 1 contract check in the next item fails on the prior text for the zero-change literal shape.
- A deterministic Layer 1 contract check under `tests/wiki/layer1/` asserts the rule and fails on the prior text. `bash tests/wiki/run_all.sh` and `make lint` pass.
- The deployed agent copy matches the repository body after deployment; report any pending deployment rather than claiming it landed.
