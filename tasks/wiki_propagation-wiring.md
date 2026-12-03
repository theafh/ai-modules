---
description: "Run the in-wiki propagation closure after every change in wiki_import, wiki_wrapup, and auto_shaper_wiki, and re-lint the repaired pages."
scope: plugins/knowledge_management
created: 2026-12-03T15:21:01Z
updated: 2026-12-03T15:21:01Z
status: open
reported-by: Andreas Hoffmann
---

# Wire the propagation closure into the import, wrapup, and audit flows

## Goal

Every wiki write path runs the closure that [the closure task](wiki_propagation-closure.md) defines after its change lands: `wiki_import` after an approved import, `wiki_wrapup` after a corrected claim, and `auto_shaper_wiki` after an audit edits a page. A run is not complete while a dependent page still carries a superseded quote, number, link, or summary.

## Context

The closure rule and its reference are delivered by the closure task: the hub block `<evidence_change_propagation>`, the reference `plugins/knowledge_management/skills/wiki/references/propagation.md`, and the `<propagation_report>` output entry. The front ends and the audit agent inherit the hub rules through their `<authority>` references.

The three write paths currently stop at the write. `wiki_import`'s steps open a log entry, route the approved writes, lint, and finalize; `<capture_raw_mid_conversation>` captures a mid-conversation artifact and returns to the caller. `wiki_wrapup` mirrors that flow. `auto_shaper_wiki` derives an incremental working set that excludes unchanged pages, runs `fix_stale_page` only for pages more than 90 days older than their newest source, and verifies the applied diff.

## Approach

1. **`wiki_import`:** add a step after the approved-write and lint step that runs the closure over the captured source, seeds from the sidecar path and the new quote fingerprints (plus the old ones on a re-capture), keeps the log entry open until the closure finishes, and re-runs `python3 "$WIKI_SKILL/scripts/lint.py" "$WIKI"` over the repaired pages. Add the closure trigger to `<capture_raw_mid_conversation>` so a transcript fixed or added mid-conversation also runs it. Update the validation line.
2. **`wiki_wrapup`:** add the same closure step for every corrected claim, seeded from the corrected page's changed spans and the old-version fingerprints, with the same re-lint and validation.
3. **`auto_shaper_wiki`:** seed and size the closure in `<assess>` from the planned edit set; execute it in `<remediate>` after the fixes, before `<advance_checked_dates>`; gate it in `<verify>` with a second pass over every page visited, not only the edited pages. Add `references/propagation.md` to `<read_canonical_references>`. Qualify the scoped-run carve-out: a scoped run reads the closure but repairs only the listed pages and reports the rest in *findings left unfixed*.
4. Bump the `wiki_import`, `wiki_wrapup`, and `knowledge_management` versions at commit time under the repo versioning rules.

**Out of scope:** the closure rule and reference, owned by the closure task; the closure script, owned by [the script task](wiki_propagation-script.md); cross-wiki and cross-repo propagation.

## Acceptance

1. `wiki_import` contains a closure step after its approved-write step, a closure trigger in `<capture_raw_mid_conversation>`, and a re-lint of the repaired pages; grep finds `evidence_change_propagation` and `lint.py" "$WIKI"` in the file.
2. `wiki_wrapup` contains the closure step and the re-lint; grep finds `evidence_change_propagation` and `lint.py" "$WIKI"` in the file.
3. `auto_shaper_wiki` contains a `<propagation_closure>` assess block, an `<execute_propagation_closure>` remediate block, and a `<verify_propagation_closure>` verify block; the verify block says the second pass covers every page visited; `references/propagation.md` appears in `<read_canonical_references>`.
4. The scoped-run section names the closure among the narrowed blocks and sends out-of-scope dependents to *findings left unfixed*.
5. `make lint` passes clean.
