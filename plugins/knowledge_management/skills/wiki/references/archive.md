# Archive a Wiki Page

Reference for the `<archive>` operation, moved here from the hub. Read it when archiving a page.

<archive>
When content is fully superseded or the domain scope changes:

1. Create `_archive/` if it doesn't exist; move the page there preserving its
   path (e.g., `_archive/entities/old-page.md`).
2. Remove from `index.md`.
3. Update inbound links: replace with plain text + "(archived)".
4. Record the archive action in the work unit's open `log.md` entry, appending
   one only when none is open.
5. Run `python3 "$WIKI_SKILL/scripts/lint.py"`: a page link left pointing at
   the moved file surfaces as a blocking `broken-link`, and an `index.md`
   entry you left behind surfaces as an `index` warn (the linter parses index
   link targets and flags dangling ones), so both the inbound-link and
   index-removal steps are backstopped.
6. Close the archive over the wiki: run the propagation closure that
   `<evidence_change_propagation>` defines, seeded from the old path and slug
   of the archived page and the quote fingerprints it carried, and repair,
   narrow, remove, contest, or prove not stale every dependent the frontier
   reaches before reporting the archive complete through `<propagation_report>`.
</archive>
