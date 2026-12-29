# Pitfalls

Reference for the quick-scan pitfalls, moved here from the hub. Read it before acting on any operation reminder.

<pitfalls>
Quick-scan reminders. See the named section for full guidance.

<resolve_before_writing>
**Resolve before writing.** `discover_wiki.sh` exit 2 means ambiguous, not "use the upstream". Always present candidates and ask the user, even when an `EXISTING:` parent wiki shows up in the list. Silent upstream adoption is a confidentiality and scoping mistake. *(see `<resolving_the_wiki_location>`)*
</resolve_before_writing>

<orient_first>
**Orient first.** Read SCHEMA + index + recent log before any operation. *(see `<resuming_an_existing_wiki>`)*
</orient_first>

<raw_is_read_only>
**`raw/` is read-only.** Corrections live in wiki pages, not in the source.
</raw_is_read_only>

<cross_references_are_layer_2>
**Cross-references are layer 2, not raw.** Synthesis links between sources live on the wiki page that cites both, never inside a raw body. *(see `<capture_raw_source>` in `<ingest>`)*
</cross_references_are_layer_2>

<update_navigation_reminder>
**Update navigation.** `index.md` and `log.md` lag → wiki degrades. *(see `<update_navigation>` in `<ingest>`)*
</update_navigation_reminder>

<log_only_what_changed>
**Log only what changed.** An operation that created or updated no wiki file writes no entry at all, and an entry that is written lists the wiki files actually created or updated; never narrate inspected-but-unchanged files or "did not edit" decisions. Every bullet's subject is a file under the wiki: a change elsewhere in the repository goes in that change's own commit message, and a finding worth keeping goes onto the page that owns it so the bullet names that page. A lint run is logged only when it changed files, and the audit run is the one zero-change exception, which `log.md`'s `Entries:` group states with its baseline reason. *(see the `Scope:` group in `log.md`'s preamble for the point-of-use copy of the subject rule, `<appending_to_log>` for when an entry is written and folded, `<update_navigation>` in `<ingest>` for what it lists)*
</log_only_what_changed>

<page_thresholds>
**Page thresholds.** Passing mentions don't earn a page. *(`template_schema.md`)*
</page_thresholds>

<cross_link_or_vanish>
**Cross-link or vanish.** Every page links to ≥2 others.
</cross_link_or_vanish>

<frontmatter_is_required>
**Frontmatter is required**: enables search, filtering, staleness detection.
</frontmatter_is_required>

<tags_from_taxonomy_only>
**Tags from taxonomy only.** Add new tags to SCHEMA first.
</tags_from_taxonomy_only>

<pages_stay_scannable>
**Pages stay scannable.** Split a `fixed`-growth page past ~200 lines and a growing page past ~500 lines, where the action is to split into sub-topics with cross-links or graduate entries to dedicated pages; detailed treatments go to dedicated pages.
</pages_stay_scannable>

<generalize_procedure_pages>
**Generalize procedure pages.** Name the rule, strip the instance, hoist worked content to `raw/` sidecars or concept pages. The page reads as a rule on a different task next month, or it isn't a procedure. *(see `<capture_procedure>`)*
</generalize_procedure_pages>

<procedure_or_concept>
**Procedure or concept?** File pages an operator reads as steps to follow under `procedures/`; file pages a reader reads as facts about how something works under `concepts/`. Wording the body as "rules govern X" does not turn a description into a procedure. *(see `<page_types>` and `<capture_procedure>`)*
</procedure_or_concept>

<confirm_scope>
**Confirm scope.** Ingests touching 10+ existing pages need user OK first.
</confirm_scope>

<rotate_log_at_500>
**Rotate the log at 500 entries**: rename `log.md` to `log-YYYY.md`, or to the first free `log-YYYY-N.md` when that name is taken, then start a fresh `log.md` from the canonical preamble in `references/template_log.md` and record the rotation as the new log's first entry. The new log carries no baseline, so the next audit reads every page in the wiki in full and records a fresh baseline only when it does, otherwise writing `unavailable`.
</rotate_log_at_500>

<contradictions_are_explicit>
**Contradictions are explicit.** Record both with dates, mark in frontmatter, flag for review.
</contradictions_are_explicit>

<propagation_closure>
**Propagate to the empty frontier.** A fix on the page that was edited leaves pages two and three hops away holding the old quote or number. Run the closure in `<evidence_change_propagation>` until the frontier is empty, and report the depth, the pages read in full, the repaired classes, and the second pass through `<propagation_report>`. *(see `<evidence_change_propagation>` and `references/propagation.md`)*
</propagation_closure>

</pitfalls>
