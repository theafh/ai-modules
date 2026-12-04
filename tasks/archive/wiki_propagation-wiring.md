---
description: "Run the in-wiki propagation closure after every change in wiki_import, wiki_wrapup, and auto_shaper_wiki, and re-lint the repaired pages."
scope: plugins/knowledge_management
created: 2026-12-03T15:21:01Z
updated: 2026-12-04T01:44:02Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Wire the propagation closure into the import, wrapup, and audit flows

## Goal

Every wiki write path runs the closure that [the closure task](wiki_propagation-closure.md) defines after its change lands: `wiki_import` after an approved import, `wiki_wrapup` after a corrected claim, and `auto_shaper_wiki` after an audit edits a page. A run is not complete while a dependent page still carries a superseded quote, number, link, or summary.

## Context

The closure rule and its reference are delivered by the closure task: the hub block `<evidence_change_propagation>`, the reference `plugins/knowledge_management/skills/wiki/references/propagation.md`, and the `<propagation_report>` output entry. The front ends inherit the hub rules through their `<authority>` references; the audit agent reads them through its `<read_canonical_references>` block.

The three write paths currently stop at the write. `wiki_import`'s steps open a log entry, route the approved writes, lint, and finalize; `<capture_raw_mid_conversation>` captures a mid-conversation artifact and returns to the caller. `wiki_wrapup` mirrors that flow. `auto_shaper_wiki` derives an incremental working set that excludes unchanged pages, runs `fix_stale_page` only for pages more than 90 days older than their newest source, and verifies the applied diff.

## Approach

1. **`wiki_import`:** rewrite the existing final `<step>` in place into the ordered sequence route → lint → closure → re-lint → finalize: route each approved item, run the lint, run the closure over the captured source seeded from the sidecar path and the new quote fingerprints, add on a re-capture the pre-rewrite fingerprints that `<capture_raw>` records from the existing sidecar body before the **Re-ingest compares before it writes** rewrite replaces it, re-run `python3 "$WIKI_SKILL/scripts/lint.py" "$WIKI"` over the repaired pages, and only then finalize the same entry's counts and file list in place, so the entry stays open until the closure finishes. State in `<capture_raw_mid_conversation>` that the block only captures the sidecar and returns to the calling flow, and that the calling flow that requested the page write runs the same closure after that write; the capture block never runs the closure itself, because it returns before the page write exists. Update the validation line.
2. **`wiki_wrapup`:** fire the closure for every approved write that corrects a claim — an approved EXTEND that rewrites or extends a page's claim; before the write, capture the page's pre-edit body fingerprints, and after the write seed the closure from the page's changed spans and those pre-edit fingerprints, with the same re-lint and validation.
3. **`auto_shaper_wiki`:** seed and size the closure in `<assess>` from the planned edit set; execute it in `<remediate>` after the fixes, before `<advance_checked_dates>`; gate it in `<verify>` with a second pass over every page visited, not only the edited pages. Add `references/propagation.md` to `<read_canonical_references>`. Qualify the scoped-run carve-out: a scoped run computes the closure graph without reading dependent page bodies and lists each dependent path outside the listed set in *findings left unfixed*; it repairs only the listed pages. Fold the closure-repaired pages into `<append_audit_log_entry>`'s file list and into `<report_changes>`, so the run's record names every page it changed, not only the lint-fix pages.
4. Bump the `wiki_import`, `wiki_wrapup`, and `knowledge_management` versions at commit time under the repo versioning rules.

**Out of scope:** the closure rule and reference, owned by the closure task; the closure script, owned by [the script task](../wiki_propagation-script.md); cross-wiki and cross-repo propagation.

## Acceptance

1. `wiki_import` contains a closure run after its approved-write step, a handoff in `<capture_raw_mid_conversation>` naming the calling flow as the closure runner after the page write, and a re-lint of the repaired pages; the capture step records the pre-rewrite fingerprints from the existing sidecar body before the re-ingest rewrite replaces it; grep finds `evidence_change_propagation`, `lint.py" "$WIKI"`, and `pre-rewrite` in the file.
2. `wiki_wrapup` contains the closure step, names its seeding event (an approved EXTEND that rewrites or extends a page's claim), snapshots the pre-edit page before the write, and runs the re-lint; grep finds `evidence_change_propagation`, `lint.py" "$WIKI"`, `approved EXTEND`, and `pre-edit` in the file.
3. `auto_shaper_wiki` contains a `<propagation_closure>` assess block, an `<execute_propagation_closure>` remediate block, and a `<verify_propagation_closure>` verify block; the verify block says the second pass covers every page visited; `references/propagation.md` appears in `<read_canonical_references>`.
4. The scoped-run section names the closure among the narrowed blocks, states that the run computes the closure graph without reading dependent bodies, and sends out-of-scope dependents to *findings left unfixed*.
5. `make lint` passes clean.
6. `<append_audit_log_entry>`'s file-list rule and `<report_changes>` include the closure-repaired pages in the run's change set; grep finds `closure-repaired` in both blocks.
