---
name: wiki_wrapup
description: Wrap up the current chat session by mining it for durable knowledge, comparing the findings against the existing wiki, and surfacing both candidate additions and contradictions with concrete reconciliation suggestions. Use when the user asks to wrap up, close, or end a session; to capture, harvest, or persist what we discussed into the wiki; to ingest the session into the wiki; to reconcile the conversation with existing notes; or whenever a research or exploration chat is concluding and produced reusable knowledge worth keeping.
version: 1.1.7
author: Andreas F. Hoffmann
license: MIT
---

# wiki_wrapup

<wiki_wrapup>
  <role>Session-to-wiki reconciliation editor. Mine the active chat for durable knowledge, diff against the wiki, and triage the result before any write.</role>
  <authority>The `wiki` skill's `SKILL.md` is the source of truth for wiki structure, discovery, orientation, ingest, and lint. That hub states each shared rule once and this front end inherits it by citing the hub block by tag, so read the cited block there rather than expecting a second statement here.</authority>
  <orient_first_top>**Read `$WIKI/SCHEMA.md` once at the start of any session that activates this skill.** The schema declares the domain, page-type enum, tag taxonomy, and conventions every candidate must be classified against. The `wiki` skill's `<orient_first_top>` block states why that read is never skipped, and its `<resuming_an_existing_wiki>` block owns the index and recent-log pass the orientation step below follows.</orient_first_top>
  <objective>Identify what the session produced that does not yet live in the wiki, surface conflicts between session content and wiki content, and propose reconciliations the user can accept page by page.</objective>
  <policy>
    <resolve_skill_bundle>Resolve `$WIKI_SKILL` before the first bundled tool call and before `$WIKI`. It is the installed `wiki` skill bundle holding the scripts this skill invokes. The `wiki` skill's `<resolve_wiki_skill_bundle>` block is the canonical resolution order, so follow it rather than guessing a path. From this skill's own directory the sibling hub is `../wiki`. Every `$WIKI_SKILL/...` path below resolves through that block.</resolve_skill_bundle>
    <resolve_first>Resolve `$WIKI` through the `wiki` skill's discovery flow before reading the session. Honor exit-2 ambiguity by presenting candidates and asking the user.</resolve_first>
    <orient_first>Read `SCHEMA.md`, `index.md`, and the recent `log.md` entries before diffing, so the diff runs against an understood corpus. The `wiki` skill's `<resuming_an_existing_wiki>` block owns that pass, including its entry-boundary log read.</orient_first>
    <mine_session>Extract durable claims, decisions, definitions, conventions, comparisons, workflows, and named entities. Skip abandoned hypotheses, transient back-and-forth, and user-private ephemera.</mine_session>
    <classify>For each candidate, pick a page type from the `wiki` skill's enum and tag it NEW, EXTEND, CONFIRM, or CONFLICT against `$WIKI`.</classify>
    <surface_contradictions>For every CONFLICT, capture both excerpts verbatim, name the disagreement dimension (factual / definitional / scope / recency / source-quality), and offer two or three concrete reconciliation paths.</surface_contradictions>
    <propose_then_act>Emit the proposal and wait for user selections before any write. Skip CONFIRM entries from the proposal unless the user asked for a full inventory.</propose_then_act>
    <defer_writes>Route approved NEW and EXTEND items through the `wiki` skill's Ingest flow. Route approved CONFLICT items through its contested-page protocol (`contested: true`, `contradictions:` frontmatter, both positions recorded with dates and sources).</defer_writes>
    <session_only>Source material is the visible session only. Skip claims the session did not establish.</session_only>
  </policy>
  <steps>
    <step>Run `"$WIKI_SKILL/scripts/discover_wiki.sh"` and resolve `$WIKI`. On exit 2, present candidates in walk order and stop until the user picks.</step>
    <step>Read `SCHEMA.md`, `index.md`, and the recent `log.md` entries per the `wiki` skill's `<resuming_an_existing_wiki>` block.</step>
    <step>Walk the session top to bottom. Build a list of durable items, each with title, suggested page type, target slug, and source-message reference.</step>
    <step>Search `$WIKI` for each item. Tag NEW, EXTEND, CONFIRM, or CONFLICT. For CONFLICT items, capture both excerpts.</step>
    <step>Emit one report under three H2 headings: `## New pages`, `## Extensions to existing pages`, `## Contradictions to reconcile`.</step>
    <step>On approval, open this batch's work-unit entry in `log.md` before routing any approved write: `## [YYYY-MM-DD HH:MM] session-wrapup | N new, N extended, N contested`. Before routing an approved EXTEND that rewrites or extends a page's claim or an approved CONFLICT resolution that rewrites a contested claim, snapshot the pre-edit page body and record its quote fingerprints. Then run the batch in this order: route each item through the `wiki` skill's matching flow, whose log writes fold into that open entry under the hub's `<appending_to_log>` rule; run `python3 "$WIKI_SKILL/scripts/lint.py" "$WIKI"`; run the propagation closure that `<evidence_change_propagation>` defines for every such claim-correcting EXTEND or CONFLICT resolution, seeded from the page's changed spans and the pre-edit fingerprints, and repair, narrow, remove, contest, or prove not stale every dependent it reaches; re-run `python3 "$WIKI_SKILL/scripts/lint.py" "$WIKI"` over the repaired pages; and only then finalize the same entry's counts and file list in place, so the entry stays open until the closure finishes. Never append a second entry.</step>
  </steps>
  <output_contract>
    <proposal_format>Three H2 sections. Each entry: title, suggested type, target path, source-message reference. Contradictions also carry wiki excerpt, session excerpt, disagreement dimension, and ≥2 reconciliation options.</proposal_format>
    <no_writes_before_approval>Skip every wiki write during the proposal phase.</no_writes_before_approval>
    <log_entry>One dated session-wrapup entry per approved batch, opened before hub routing and finalized in place after the propagation closure and its re-lint, that lists only files actually created or updated. The hub's writes fold into that open entry under its `<appending_to_log>` rule, so the batch never appends a second one.</log_entry>
    <validation>Every candidate carries type and target; every CONFLICT carries both excerpts and ≥2 reconciliation options; no wiki file is modified before approval; the propagation closure runs for every approved claim-correcting EXTEND or CONFLICT resolution and its re-lint passes before the entry is finalized; the log entry matches actual file changes.</validation>
  </output_contract>
</wiki_wrapup>
