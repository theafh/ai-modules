# Evidence-Change Propagation

Reference for the `<evidence_change_propagation>` rule block, moved here from the hub, and its protocol. It defines how a source or claim change closes over the wiki that holds it: which events start a run, which edges carry staleness, how the closure is computed, what counts as coverage, and what the run records before it reports done.

The rule: a source or claim change is done when the dependency frontier inside the same wiki is empty, not when the page that changed is fixed. Every page, quote, `index.md` line, `log.md` entry, and dependent summary that reaches the changed evidence is read in full, diffed against the change, and repaired, narrowed, removed, contested, or proven not stale.

## Rule block

<evidence_change_propagation>
**A source or claim change closes over the wiki before it is done.** A change is complete when the dependency frontier inside the same wiki is empty, not when the page that was edited is fixed. Every page, quote, `index.md` line, `log.md` entry, and dependent summary that reaches the changed evidence is read in full, diffed against the change, and repaired, narrowed, removed, contested, or proven not stale. `references/propagation.md` is the canonical protocol: the change events, dependency edges, closure algorithm, coverage contract, completion contract, and agent-fleet rules. Seed the frontier mechanically with `python3 "$WIKI_SKILL/scripts/propagation.py" --wiki "$WIKI" --source <path> --fingerprint "<text>"` (or `--page <path>`), which prints each dependent's depth, path, edge, and evidence span; then read every dependent in full and diff it. Never pipe `propagation.py` output through `tail`, `head`, `awk`, or another filter that drops lines or masks its exit code (exit 3 signals a truncated non-empty frontier): run it unfiltered, read every printed dependent in full, re-seed each dependent, expand the frontier to a fixed point, and run the second pass. A truncated or non-empty frontier is reported as an open frontier, not silently narrowed.

Run the closure on every change event:

- A `raw/` sidecar is created, or a re-ingest reports `update`.
- A sidecar body is edited, including a transcript fixed, corrected, or re-captured.
- A declared-root source changes.
- A page claim is corrected, or a page is split, merged, renamed, or archived; record the old path and slug of the page that moved, merged away, or was archived.

`<ingest>`, the ordinary-update path and the split path in `<write_or_update_pages>`, and `<archive>` each run it as their closing step. The run is complete only when `<propagation_report>` in `<output_contract>` reports every closure field — the change event, the closure depth reached, the pages visited and read in full, the pages searched or unreachable, the stale artifacts repaired by class, the artifacts proven `not-stale`, the second-pass result, and any declared gap — produced from an unfiltered read of every printed dependent; a filtered run cannot claim completion. A `searched` or `unreachable` dependent keeps the frontier non-empty and the run incomplete until the page is read in full or the user explicitly narrows the scope, recorded as a declared gap in the report.
</evidence_change_propagation>

## Change events

A run starts on any event below. Record the event, the old and new values that changed, and the wiki-relative path or page slug it touches.

- A `raw/` sidecar is created.
- A re-ingest returns `update`, as the **Re-ingest compares before it writes** rule in `<capture_raw_source>` (`references/ingest.md`) reports.
- A sidecar body is edited, including a transcript fixed, corrected, or re-captured.
- A declared-root source changes, where `SCHEMA.md`'s `## Lint` section declares the root with a `- Declared source root:` bullet.
- A page claim is corrected.
- A page is split, merged, renamed, or archived. Record the old path and slug of the page that moved, merged away, or was archived, because dependents still point at the old one.

## Dependency edges

An edge runs from the changed evidence to a wiki artifact that could still carry the old version. Expand along every edge type:

- A `sources:` frontmatter entry naming the changed sidecar or declared-root source.
- An inline link to the changed source or page.
- A `## Derived from` bullet naming the changed source.
- A verbatim quote of the changed passage, found by a distinctive quote fingerprint.
- A page that summarizes or links to a dependent page, which carries the staleness one hop further.
- An `index.md` line or `log.md` entry that names the changed page or source.

The `log.md` dependent is the work unit's own open entry, which the run folds or repairs under `<appending_to_log>` (`references/operational_discipline.md`). A settled entry is read in full and disposed as `not-stale` with the span that shows it, never rewritten for content. The structural or lint repair carve-out in `<appending_to_log>` stays the one permitted edit to a settled entry.

`scripts/propagation.py` prints the open-entry span for the `log.md` mention edge: it treats the newest `## [` heading absent from the last commit as open (its documented approximation of the work-unit subject match, treating every entry as open when the wiki is outside git or no commit contains `log.md`), searches open entries newest-first, and reports the first matching line in the newest open entry that names the seed. When no open entry names the seed it falls back to the first matching line, so a settled mention is still reported as `not-stale` evidence with the span that shows it. `index.md` keeps the first matching line in file order.

## Closure algorithm

1. Record the change evidence: the old and new quote fingerprints for every changed passage, and for a split, merge, rename, or archive the old path and slug of the affected page.
2. Seed the frontier mechanically by both old and new path, slug, and fingerprint, so a page that still holds the old path or the old wording is found alongside one already updated to the new form. `scripts/propagation.py` computes the depth-1 seed from `--source` or `--page` plus repeated `--fingerprint` values, and expands it through inline links and index/log mentions, printing each dependent's depth, path, edge, and evidence span; the script builds that graph only, and the agent re-seeds each dependent's own distinctive phrases in step 3 and still reads every dependent in full. Never pipe `propagation.py` output through `tail`, `head`, `awk`, or another filter that drops lines or masks its exit code: run it unfiltered and read every printed dependent in full, so no dependent is hidden and the exit-3 signal is observed. The script exits 3 when `--max-depth` truncates a non-empty frontier; the dependents it printed remain valid, and expansion continues by re-seeding — raise `--max-depth` or continue from the printed frontier. A truncated or non-empty frontier is reported as an open frontier, not silently narrowed.
3. Expand to a fixed point. For each dependent, re-seed its own distinctive phrases, so a paraphrase that carries no link to the change still enters the frontier. Repeat until no dependent adds a new artifact.
4. Read every dependent in full and diff it against the change.
5. Dispose each stale artifact as `updated`, `narrowed`, `removed`, `contested`, or `not-stale`, recording the evidence span that decided it.
6. Run a second pass over every page visited. A page repaired in step 5 can still carry the stale version elsewhere on itself, and a page that summarizes a dependent inherits the same risk.

The run reaches an empty frontier when step 3 adds no new artifact. A run that stops before the fixed point reports an open frontier, not completion. Completion is reported through `<propagation_report>`: the change event, closure depth, pages visited, pages read in full, pages searched or unreachable, repaired classes, `not-stale` artifacts, second-pass result, and any declared gap. A run whose `propagation.py` output was filtered cannot claim completion.

## Coverage

- `full`: the page was read end to end, every line, in one read or in chunks that together cover the whole file.
- `searched`: the page was found by a search hit or read in part; record what was searched and why the rest was not read.
- `unreachable`: the page could not be read at all; record why.

`searched` and `unreachable` are surfaced narrowings, never coverage. A dependent in either state keeps the frontier non-empty.

## Completion contract

The run is complete only when the frontier is empty and the report records an answer to each completion question:

1. Which change event started the run, with its old and new quote fingerprints, and its old path and old slug when a page moved, merged, or was archived?
2. Which artifacts did the closure visit, and at what depth?
3. Which did it read in full, and which did it only search or leave unreachable?
4. Which stale artifacts did it repair, and by which class (`updated`, `narrowed`, `removed`, `contested`)?
5. Which did it prove `not-stale`, with the span that shows the old version is absent or still correct?
6. What did the second pass find?
7. Is the frontier empty? If not, which dependent keeps it open, and has the user explicitly narrowed the scope, with that narrowing recorded here as a declared gap?

A `searched` or `unreachable` dependent keeps the frontier non-empty and the run incomplete until the page is read in full or the user explicitly narrows the scope. That narrowing is recorded in the report as a declared gap, and this rule is completion question 7.

## Agent-fleet rules

When several agents run the closure:

- Partition by dependent page, so no two agents write the same page.
- Union the returns before declaring anything done.
- Recompute the closure over the union, because one agent's repair can reveal a dependent no single partition saw.
- Have a verifier re-run the closure from scratch; a verifier that only re-reads the finders' lists is not a second computation.
- Let no finder declare completion. Only the recomputed union with an empty frontier does.

## Scope

The closure covers one wiki and the declared source roots of the repository that holds it. Sibling wikis, other repositories, and sources outside both the wiki and its declared roots are out of scope. No closure step searches outside that boundary.

## Related

- `<evidence_change_propagation>` in this file states the rule and the triggers.
- `<appending_to_log>` in `references/operational_discipline.md` owns the open-entry test and the settled-entry repair carve-out.
- `<capture_raw_source>` in `references/ingest.md` owns re-ingest drift detection.
- `<write_or_update_pages>` in `references/ingest.md` owns fact ownership and the split, merge, rename, and archive actions.
