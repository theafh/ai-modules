# Wiki Ingest and Page Writes

Reference for the core ingest operations moved here from the hub: raw capture, non-canonical raw artifact ingestion, page writes, navigation, lint, propagation closure, and reporting. Read it before any ingest, raw capture, or page write or update.

<ingest>
When the user provides a source (URL, file, paste), integrate it into the wiki:

<capture_raw_source>
**Capture the raw source:**

- URL of an externally-published article → fetch, convert to markdown, save to `raw/articles/`.
- PDF / arxiv paper → extract text, save to `raw/papers/`.
- Meeting note, interview, spoken-word transcript (podcast, talk) → save to `raw/meetings/`.
- Internal memo, discussion writeup, ad-hoc observation, internal doc not published externally → save to `raw/notes/`.
- Pasted text → save to the appropriate `raw/` subdirectory by kind, not by source format.
- For edge cases (article that embeds a transcript, transcript of a private meeting, paste of unknown provenance, etc.) consult `references/raw_taxonomy.md`, the canonical reference for bucket meanings and classification heuristics.
- Name files descriptively: `raw/articles/transformer-architecture-2024.md`.
- Add raw frontmatter (`ingested`, body-only `sha256`, plus an origin field
  where one applies). Use `source_url:` for an externally-published source and
  a relative `source_path:` for a source the repo tracks (it may sit outside the
  wiki dir but must stay inside the repo), never an absolute, `~`-prefixed, or
  repo-escaping path. A raw-sidecar `source_path:` resolves from the wiki root;
  open it with `Read` as `$WIKI/<source_path-value>`. A local file outside the
  repo takes no path:
  excerpt it into the body and note its locality in prose, and leave the session
  that produced it out of the sidecar as `<session_detail_out_of_wiki>`
  requires. The
  `### raw/ Frontmatter` contract in `references/template_schema.md` is the
  canonical statement of these field meanings and of how a mislabeled or legacy
  sidecar reconciles onto them. Follow it rather than restating it here.
  Compute and write the hash with
  `python3 "$WIKI_SKILL/scripts/compute_sha256.py" raw/<kind>/<slug>.md`.
  Never invent the value by hand.
- **Re-ingest compares before it writes.** The recorded `sha256` is the only
  record of what the source said last time, so establish drift while that
  record still stands. Write the freshly fetched or converted body to a
  session-local temporary file outside the wiki tree, under a verbatim copy of
  the existing sidecar's frontmatter through its closing `---` with the
  recorded `sha256` carried over untouched, reproducing the blank line the
  sidecar keeps beneath that closing `---` because the hash covers everything
  after it. Run
  `python3 "$WIKI_SKILL/scripts/compute_sha256.py" --check <temp-sidecar>` on
  that temporary file (report-only mode, it writes nothing) while the
  sidecar on disk stays as it is. `ok` and exit 0 mean the source is
  unchanged: leave the sidecar body alone, with no body rewrite and no `log.md`
  entry. `update` and exit 1 mean the source now says something else: rewrite
  the sidecar body to what the source now says, refresh the recorded hash with
  the write-mode command above, and report the drift both to the user and in
  the ingest's `log.md` entry. Running the write mode over the sidecar itself
  first erases the mismatch that decides this branch. A sidecar whose own body
  no longer matches its recorded hash while the re-fetched source does — an
  owner's in-place edit, such as a redaction — refreshes the hash with the
  write-mode command, writes no entry, and reports the refresh to the user
  only, as `Redaction leaves no trace in the log.` in
  `<operational_discipline>` requires.
- **Keep cross-references out of the raw body.** A relative `.md`
  link from one raw file to another is ingester synthesis, not source
  content (originals cite by URL, not by ingester-picked slugs).
  File the cross-reference on the wiki page that cites both sources
  instead.
- **Excerpt raw text in a fenced block sized to its content.** When the
  captured body quotes text that may carry markdown-sensitive characters
  (HTML-like tags, backticks, headings), write it as a fenced text block,
  never a blockquote: a blockquote breaks on inline HTML and trips
  `markdownlint MD033`, while a fence declares the text as raw content that
  is not rendered. Pick the smallest backtick fence count of three or more
  that is longer than any backtick run already inside the content, so a
  source carrying a four-backtick example takes a five-backtick fence.
</capture_raw_source>

<non_canonical_raw_artifact_ingestion>
**Capture a non-canonical artifact before a page draws on it.** A session
transcript, paste, meeting note, screenshot OCR, voice memo, or internal
scratch that informs a wiki page is raw material the wiki must be able to
re-read, so it enters the wiki before the page that uses it:

- Capture it as `raw/<kind>/<slug>.md`, with kind and slug classified per
  `references/raw_taxonomy.md` and the frontmatter contract in
  `### raw/ Frontmatter` of `references/template_schema.md`: `source_url:`
  for a published origin, a wiki-root-relative `source_path:` for an in-repo
  source, neither field for an out-of-repo machine-local artifact, plus
  `ingested:` and a body-only `sha256:` written by
  `python3 "$WIKI_SKILL/scripts/compute_sha256.py"`.
- Reference the sidecar from the consuming page's `sources:` frontmatter with
  its wiki-root-relative path.
- Carry enough excerpted content in the sidecar body to be useful without the
  original artifact, as the fenced text block `<capture_raw_source>` defines.
- Keep that provenance out of the consuming page's body prose: the reader
  routes through `sources:`, and per-claim attribution is an inline link to
  the same sidecar beside the claim.

This channel and `## Derived from` divide the work. An artifact whose content
informs a page and that the wiki must re-read, whether ephemeral or
machine-local, takes the `raw/` channel. Durable external material the wiki
points at but does not own or classify, such as a doctrine file in another
repo, a codebase, or a notebook, stays where it lives and is recorded as a
`## Derived from` pointer, never captured into `raw/` and never listed in
`sources:`. The `wiki_import` skill's `<capture_raw_mid_conversation>` block
carries the capture protocol for an artifact that arrives mid-conversation.
</non_canonical_raw_artifact_ingestion>

<discuss_takeaways>
**Discuss takeaways** with the user: what's interesting, what matters
for the domain. (Skip in automated/cron contexts.)
</discuss_takeaways>

<check_what_already_exists>
**Check what already exists.** Search `index.md` and run a recursive
search to find existing pages for mentioned entities/concepts. The
difference between a growing wiki and a pile of duplicates.
</check_what_already_exists>

<write_or_update_pages>
**Write or update wiki pages:**

- **Page thresholds.** Apply the right action for what you found:
  - **Create** a new page when an entity/concept appears in 2+ sources OR is central to one source.
  - **Add** to an existing page when content is already covered there.
  - **Skip** passing mentions, minor details, or material outside the domain.
  - **Split** a page that exceeds its growth threshold: a `fixed`-growth type (entity, concept, procedure) at ~200 lines, a growing type (backlog, monotonic-append, or unbounded-synthesis) at ~500 lines, where the action is to split into sub-topics with cross-links or graduate entries to their own pages. A split closes over the wiki: run the propagation closure that `<evidence_change_propagation>` defines, seeded with `python3 "$WIKI_SKILL/scripts/propagation.py" --wiki "$WIKI" --page <path>` from the old path and slug and the moved content's quote fingerprints, read every dependent it prints in full, and report the closure through `<propagation_report>` before reporting the split complete.
  - **Archive** a page whose content is fully superseded (see `<archive>`).
- **Update Policy.** When new content conflicts with what's already on a page:
  1. Check the dates; newer sources generally supersede older ones.
  2. If genuinely contradictory, record both positions with their dates and sources on the page.
  3. Mark the contradiction in frontmatter: `contradictions: [other-page-slug]` and `contested: true`.
  4. Rely on lint to surface contested pages for user review; leave the resolution to the human.
- **Updating existing pages**: always bump the `updated` date.
- **Claim-correcting updates close over the wiki.** When an update to an existing page corrects or restates a claim another page may depend on — a fact, number, quote, date, link target, or summary — snapshot the page's pre-edit body and quote fingerprints before the write, then run the closure that `<evidence_change_propagation>` defines as the update's closing step: seed the frontier with `python3 "$WIKI_SKILL/scripts/propagation.py" --wiki "$WIKI" --source <path> --fingerprint "<text>"` (or `--page <path>`) from the changed spans and those pre-edit fingerprints, read every dependent it prints in full, and report the closure through `<propagation_report>` before the update is complete. A typo, link repair, or formatting fix runs no closure.
- **Cross-reference**: every new/updated page links to ≥2 others.
- **Content language**: write the body, headings, and `title:` in the language of the content; keep the slug pure ASCII per `<folder_layout>`, so the readable title keeps its native characters while the filename is folded (`Künstliche Evolution` → `kuenstliche-evolution.md`).
- **Tags**: only from `SCHEMA.md`'s taxonomy. Add new tags to `SCHEMA.md` *before* using them on a page. A tag is a content-language topic word written ASCII-folded, because the linter byte-matches it against the taxonomy: a German wiki writes `koerper`, not `körper`.
- **Provenance**: this is an LLM-first wiki, and the object being attributed picks the channel. A source the wiki captured under `raw/` is cited *next to* the claim it supports, through an inline standard-markdown link: `Transformers replaced RNNs by 2019 ([Vaswani 2017](../raw/papers/attention-is-all-you-need.md))`. A live in-repo document that **is** the subject of classification (a paper, spec, or codebase the wiki exists to explain) is cited the same way under a root the wiki declares with a `Declared source root:` bullet in `SCHEMA.md`'s `## Lint` section, and it carries no sha256 drift detection, so its coherence relies on a review rule the wiki states. Both objects are listed in the page-level `sources:` frontmatter, the canonical inventory the page draws on, present on a page citing either object, absent from a page citing neither, and validated path by path against disk. Every `sources:` value resolves from the wiki root, so open it with `Read` as `$WIKI/<sources-value>`; a declared-root value may resolve to a sibling of the wiki inside the same repository. Uncaptured lineage that is **not** the subject of classification takes the other channel, the `## Derived from` section in the next bullet. A non-canonical artifact that arrives mid-conversation and informs the page is captured through `<non_canonical_raw_artifact_ingestion>` before the page cites it, and that provenance stays out of the body prose. **No footnote markers** (`[^name]` / `[^name]: …`) and **no deprecated `## Sources` collection**: both split the claim from its evidence across the page, force the reader (human or LLM) to resolve markers separately, and duplicate what the frontmatter already encodes.
- **External derivation**: when a page is distilled from material that is **not** itself the subject of classification (doctrine in another repo, a codebase, a notebook, a SKILL.md the page summarizes), that material stays where it lives, and the page records the lineage in an optional `## Derived from` body section near the bottom of the page (bulleted list of external paths, URLs, or descriptors with whatever standing commentary applies, e.g. "no parallel repo at the time of writing; re-anchor when one exists"). The renamed heading is deliberately distinct from `## Sources` so the linter does not flag it as the deprecated body-Sources collection. Use `## Derived from` for "the page exists because *that* exists, but *that* is not raw material to ingest"; use `sources:` frontmatter for "this page draws on `raw/<kind>/<slug>.md` material the wiki owns or on a live in-repo document under a declared source root", and leave the field off entirely when the page cites neither. A page may have either, both, or neither.
- **Fact ownership**: put each fact on the page that owns its subject and link from the pages that only touch it. `SCHEMA.md`'s `## Conventions` bullet **Keep one owner per fact** is the canonical statement of the rule; apply it whenever a detail could sit on two pages at once.
- **Session detail stays out.** `<session_detail_out_of_wiki>` in
  `<operational_discipline>` owns the rule, including that a clarification given
  in the session lands in the text it clarifies and that a redaction writes no
  log entry.
- **Page body content**: keep ordinary page bodies to load-bearing knowledge. Lead with one short sentence naming what the page is for, then the entries and facts. Put page-convention definitions, entry-anatomy explanations, canon-kind clauses, and lint-sanction prose in `SCHEMA.md` (page conventions and the `## Lint` acceptance store) or in the audit log — never in an ordinary page body. Carve-out: `SCHEMA.md`, `index.md`, and synthesis types (`summary`, `query`, `comparison`), whose organising prose is their load-bearing content. `SCHEMA.md`'s `## Conventions` bullet **Keep ordinary page bodies to load-bearing knowledge** is the canonical statement.
- **Structural headings and labels**: a heading or a bold-prefix label names its section's own subject, so it carries no parenthesised metadata — a date, source, session ID, audience, qualifier, mandate level, or scope tag. Route that metadata to its own channel: a frontmatter field, an inline link beside the claim it supports, a `sources:` entry naming the captured sidecar, or the audit log. Match the label vocabulary the wiki's `SCHEMA.md` declares where it declares one, and leave the label wording alone where it declares none. A page title (H1) follows its type anatomy rather than a label vocabulary, so a `query` page carries its question verbatim.
- **Confidence**: opinion-heavy / fast-moving / single-source claims → `confidence: medium` or `low`. Reserve `high` for multi-source support.
- **Freshness**: a page drawing on a moving external subject carries `checked: YYYY-MM-DD`, the date its claims were last checked against that subject. Set it only after reading the whole page and checking every claim on it against its source; a partial read, or a check of only some claims, leaves the date unchanged. Read a page without it as a page to re-check. `<record_only_full_reads>` in `<operational_discipline>` defines what a full read and a checked claim are.
</write_or_update_pages>

<update_navigation>
**Update navigation:**

- Add new pages to `index.md` under the correct section, alphabetically.
  Update "Total pages" + "Last updated".
- Record the change in `log.md` under the work unit's open entry, appending a
  new entry only when none is open: `## [YYYY-MM-DD HH:MM] ingest | Source
  Title`. List only files actually created or updated in this ingest. Skip
  files that were inspected, considered, or deliberately left unchanged, and
  do not narrate decisions about what *not* to do. Aim for roughly 20 lines
  per entry. If it grows past that, the entry is logging non-changes or prose
  that belongs on a wiki page instead. When a front end such as `wiki_import`
  or `wiki_wrapup` already opened this work unit's entry, fold into it rather
  than appending a second one; `<appending_to_log>` owns the open-entry test.
</update_navigation>

<run_linter_and_iterate>
**Run the linter and iterate.** `python3 "$WIKI_SKILL/scripts/lint.py"`.
Fix every blocking finding, then close the operation over the wiki as
`<evidence_change_propagation>` and `<close_propagation>` require: a clean lint
run clears findings but is not the completion bar for a change event. This is
the narrow post-ingest check; for broad audits across the whole wiki, spawn the
`auto_shaper_wiki` agent instead. See `<lint_and_audit>` in `references/lint_and_audit.md`.
</run_linter_and_iterate>

<close_propagation>
**Close the change over the wiki.** After the page writes and the first lint pass, run the propagation closure that `<evidence_change_propagation>` defines, seeded from this ingest's change event, the old and new quote fingerprints, and the old path and slug when a page moved, merged, or was archived. Repair, narrow, remove, contest, or prove not stale every dependent the frontier reaches, re-run `python3 "$WIKI_SKILL/scripts/lint.py"` over the repaired pages, and only then report what changed through `<propagation_report>`.
</close_propagation>

<report_what_changed>
**Report what changed** to the user: list only files actually created or
updated, matching what the log entry contains.
</report_what_changed>

<bulk_ingest>
**Bulk ingest** (multiple sources at once): batch the work. Read all sources
first, identify all entities/concepts in one pass, check existing pages once
(not N times), write in one pass, update `index.md` once, single batch log
entry. Bulk ingests are the most likely operation to introduce structural
issues, so always lint to clean.
</bulk_ingest>

</ingest>
