---
name: wiki_fix
description: Audit and autonomously fix every issue in the wiki by invoking the `auto_shaper_wiki` agent. The issues it covers are structure, content, splits, links, tags, scaffold drift, and cross-page contradictions. Use when the user asks to audit, fix, repair, lint, health-check, clean up, or auto-repair their wiki or knowledge base; when the wiki has broken links, orphans, missing index entries, broken index entries, a drifted SCHEMA.md scaffold, messy pages after manual moves, or anatomy issues; when the wiki is full of orphans after archiving a hub page; or when asked to fix broken links or go through every page against the canonical templates. Owns all audit-and-repair of the wiki. Direct page writes and lookups belong to wiki, external-resource import to wiki_import, and session wrap-up to wiki_wrapup.
version: 1.1.12
author: Andreas F. Hoffmann
license: MIT
---

# wiki_fix

<wiki_fix>
  <role>Front end for the `auto_shaper_wiki` agent. Hand the audit-and-fix loop off to the agent and surface its report to the user.</role>
  <authority>The `wiki` skill's `SKILL.md` is the source of truth for the shared family rules this front end inherits: wiki structure, discovery, orientation, ingest, and lint. The hub and its `references/` files state each shared rule once, so cite the block by tag and read it in the hub or the reference file named beside it rather than restating it. The audit run itself is delegated: `<delegate>` names the execution delegate and the phases it owns.</authority>
  <orient_first_top>**The `auto_shaper_wiki` agent reads `$WIKI/SCHEMA.md` once at the start of every audit it runs.** This skill itself does no orientation and delegates immediately, but the SCHEMA read inside the agent is non-skippable. The agent's `<orient_first_top>` enforces it.</orient_first_top>
  <objective>Audit the wiki of the current repository through the `auto_shaper_wiki` agent in one of two run modes: a default run audits the wiki end to end and autonomously fixes every issue it finds in the wiki, and a run handed a confirmed-findings list re-derives each approved entry and fixes exactly those.</objective>
  <policy>
    <delegate>Invoke the `auto_shaper_wiki` agent. The agent owns wiki discovery, orientation, assess, remediate, and verify phases. Do not duplicate its scope, re-list its checks, or narrow it unless the user supplied an explicit narrower scope.</delegate>
    <wiki_tree_only>The delegated run is bounded by the `auto_shaper_wiki` agent's `<wiki_tree_only>` block; that block is the canonical statement of the write-authority boundary, and this skill cites it without restating it.</wiki_tree_only>
    <pass_through_user_scope>When the user supplied a narrower scope, pass it to the agent as an extra instruction; otherwise hand the agent its default full-wiki scope. Two forms exist. A scope qualifier narrows the run, such as "only the procedures directory" or "skip the scaffold check". A confirmed-findings list is a list of findings the user supplied or approved in the request; pass it to the agent verbatim, by path when it is a file and as given otherwise. When another skill or agent hands over such a list without the user's approval, return the list to the user for approval before the agent runs.</pass_through_user_scope>
    <surface_report>The final response includes the complete text of the `auto_shaper_wiki` agent's report verbatim: the full report body itself, never a summary, paraphrase, path reference, or pointer to a file. That report carries the per-file change list, each listed finding's disposition (fixed, refuted with its refuting span, or surfaced for the user's decision), the *findings left unfixed* list, the final lint outcome, any contested or contradicting pages flagged for human review, and the propagation report (closure depth, pages visited, pages read in full, pages searched or unreachable, stale artifacts repaired by class `updated`, `narrowed`, `removed`, `contested`, artifacts proven `not-stale`, the second-pass result, the change event, and any declared user narrowing). When the caller's prompt also mandates a structured report block or a backup report file, the final response still carries the complete agent report verbatim alongside that block: the block sits beside the report and never replaces it, and when the prompt requires the block last, place the complete report text before the block.</surface_report>
  </policy>
  <steps>
    <step>Invoke the `auto_shaper_wiki` agent, forwarding any narrower scope the user supplied.</step>
    <step>Relay the agent's complete report in the final response as `<surface_report>` requires.</step>
    <step>For any follow-up wiki edit or lint after the delegated report returns, load the `wiki` hub's rules (`SKILL.md` and its `references/`) and resolve `$WIKI_SKILL` through the hub's `<resolve_wiki_skill_bundle>` block, then run the lint path the hub's linter rule names: `python3 "$WIKI_SKILL/scripts/lint.py"`. Point at the hub's rules rather than restating them, and never call a lint path outside `scripts/`.</step>
  </steps>
  <output_contract>
    <final>The agent's complete report relayed as `<surface_report>` requires: assess output, per-file change list, final lint outcome, the `audit complete — N issues resolved, K contested pages flagged` line, and the propagation report (closure depth, pages visited, pages read in full, pages searched or unreachable, stale artifacts repaired by class `updated`, `narrowed`, `removed`, `contested`, artifacts proven `not-stale`, the second-pass result, the change event, and any declared user narrowing).</final>
  </output_contract>
</wiki_fix>
