---
description: "Add the in-wiki evidence-change propagation protocol: a source or claim change closes only when its dependency closure inside the same wiki is empty."
scope: plugins/knowledge_management/skills/wiki
created: 2026-12-03T15:21:01Z
updated: 2026-12-04T00:26:37Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Close an evidence change over the wiki before declaring it done

## Goal

The wiki family gains one rule and its reference: a source or claim change is not done until every page, quote, index line, log entry, and dependent summary inside the same wiki has been read in full, diffed against the change, and repaired, narrowed, removed, contested, or proven not stale. Completion is the empty dependency frontier, not the page that was edited.

## Context

The hub `plugins/knowledge_management/skills/wiki/SKILL.md` owns the shared rules, and `wiki_import`, `wiki_wrapup`, and `auto_shaper_wiki` inherit them. Existing rules already cover detection and ownership: the **Re-ingest compares before it writes** rule in `<capture_raw_source>` detects drift, `<write_or_update_pages>` states **Fact ownership**, `<contradictions_are_explicit>` records a conflict, and the lint and audit loop keeps structure clean.

Those rules stop at the write. A session review found the sidecar or summary fixed at depth 1 while pages two and three hops away kept old quotes and numbers; the audit's incremental working set excludes unchanged pages; and an agent fleet converges on the applied diff, not the corpus. The reference docs live in `plugins/knowledge_management/skills/wiki/references/`, and the wiki skill's own layout and page-type rules live in the hub.

## Approach

1. Add `plugins/knowledge_management/skills/wiki/references/propagation.md` with the protocol:
   - **Change events:** a `raw/` sidecar is created; a re-ingest returns `update`; a sidecar body is edited, including a transcript fixed, corrected, or re-captured; a declared-root source changes; a page claim is corrected, or a page is split, merged, renamed, or archived, recording the old path and slug of the page that moved, merged away, or was archived.
   - **Dependency edges:** `sources:` frontmatter; an inline link to the changed source or page; a `## Derived from` bullet; a verbatim quote found by a distinctive fingerprint; a page that summarizes or links to a dependent page; an `index.md` line or `log.md` entry. The `log.md` dependent is the work unit's own open entry, which the run folds or repairs under `<appending_to_log>`; a settled entry is read in full and disposed as `not-stale` with a span, never rewritten for content; the hub's structural or lint repair carve-out in `<appending_to_log>` stays the one permitted edit to a settled entry.
   - **The closure algorithm:** record old and new quote fingerprints and, for a split, merge, rename, or archive, the old path and slug of the affected page; seed the frontier mechanically by both old and new path, slug, and fingerprint; expand to a fixed point, re-seeding each dependent's distinctive phrases so a paraphrase without a link still enters; read every dependent in full and diff it; dispose each stale artifact as updated, narrowed, removed, contested, or not-stale with a span; run a second pass over every page visited.
   - **Coverage:** `full` means read end to end; `searched` and `unreachable` are surfaced narrowings, never coverage.
   - **Completion contract:** the empty frontier plus the recorded answers to the reference's completion questions.
   - **Agent-fleet rules:** partition by dependent page, union returns, recompute the closure over the union, have a verifier re-run it from scratch, and let no finder declare completion.
   - **Scope:** one wiki and its repository's declared source roots. Sibling wikis and other repositories are out of scope.
2. Add a hub block `<evidence_change_propagation>` in `<core_operations>` that states the rule, lists the triggers, cites `references/propagation.md`, and names the completion report. The block binds the hub's own write paths: add a closing step that runs the closure to `<ingest>`, to the split path in `<write_or_update_pages>`, and to `<archive>`, each citing `<evidence_change_propagation>`, so a plain ingest, split, or archive runs the closure before declaring itself done.
3. Add a `<propagation_closure>` pitfall to `<pitfalls>` and a `<propagation_report>` entry to `<output_contract>`.

**Out of scope:** cross-wiki and cross-repo propagation, because the protocol stays inside one wiki and its repository; the front-end and audit-agent hooks, owned by [the wiring task](../wiki_propagation-wiring.md); the closure script, owned by [the script task](../wiki_propagation-script.md).

## Acceptance

1. `plugins/knowledge_management/skills/wiki/references/propagation.md` exists and contains the change-event list, the dependency edges, the closure algorithm, the coverage contract, the completion contract, and the fleet rules. A grep finds `quote fingerprint`, `fixed point`, `searched`, `unreachable`, `empty frontier`, `settled entry`, `old path`, and `old slug` in it. The completion contract states that a `searched` or `unreachable` dependent keeps the frontier non-empty and the run incomplete until the page is read in full or the user explicitly narrows the scope, with that narrowing recorded in the report as a declared gap, and lists this rule among the completion questions.
2. The hub contains `<evidence_change_propagation>`, `<propagation_closure>`, and `<propagation_report>`, and the block cites `references/propagation.md`.
3. The reference names sibling wikis and other repositories as out of scope, and no closure step in it searches outside the wiki and its declared source roots.
4. The hub's `<propagation_report>` entry names the closure depth, the pages visited, the pages read in full, the pages searched or unreachable, the stale artifacts repaired by class, and the second-pass result.
5. `make lint` passes clean.
6. `<ingest>`, the split path in `<write_or_update_pages>`, and `<archive>` each carry a closing step that runs the propagation closure and cites `<evidence_change_propagation>`; a grep finds `<evidence_change_propagation>` inside each of those operations.
