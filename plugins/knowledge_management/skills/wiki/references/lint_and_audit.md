# Lint and Audit

Reference for the `<lint_and_audit>` operation, moved here from the hub, including broad audits, narrow inline checks, and the inline iteration loop. Read it before running lint or delegating an audit.

<lint_and_audit>
Two paths, picked by scope.

<broad_audits>
**Broad audits: spawn the `auto_shaper_wiki` agent.** When the user asks
to lint, audit, fix, health-check, clean up, or auto-repair the wiki, or
the wiki has accumulated drift across many pages, delegate to the
`auto_shaper_wiki` agent. The agent runs a complete
assess → fix → verify loop in an isolated context: runs `lint.py`,
audits the prose for issues the linter cannot see (topic mixing,
type/anatomy mismatch, procedure-page instance leakage, content violations
of the page-type anatomy), fixes every blocking and warn finding, splits
or relocates pages where the schema demands it, re-lints until the wiki is
clean, appends the audit entry to `log.md`, and reports back a per-file
change list. Keep that work in the agent rather than running the iteration
loop inline, because the fix loop on a real wiki touches dozens of files and
displaces conversation context.
</broad_audits>

<narrow_inline_checks>
**Narrow inline checks: run `"$WIKI_SKILL/scripts/lint.py"` directly.**
After a single ingest, a single archive, a schema edit, or a small batch
update, run the linter in-flow and fix what it surfaces:

```bash
python3 "$WIKI_SKILL/scripts/lint.py"              # auto-discover ./wiki (or ~/wiki when ./.no_wiki present)
python3 "$WIKI_SKILL/scripts/lint.py" /custom/path # explicit override
python3 "$WIKI_SKILL/scripts/lint.py" --quiet      # blocking + warn only
```

Findings come in three buckets:

- **blocking**: broken links, missing/malformed frontmatter, missing
  `index.md`, missing or unparseable `SCHEMA.md` (no extractable type enum),
  a `log.md` over 1000 entries. Exits 1; must fix.
- **warn**: orphans, contested pages, source drift, off-taxonomy tags,
  invalid enum/date values, pages missing from the index, a `log.md` over 500
  entries (rotate it to `log-YYYY.md`), a non-ASCII page or `raw/` sidecar
  filename (`filename`, whose message names the ASCII-folded slug to rename
  to), and locked-slot
  boilerplate mismatches that delete or replace canonical content (the
  log.md preamble under the classify-as-extension contract). Insert-only
  locked-slot additions are acknowledged-channel extensions, not live warns.
- **info**: markdown style nits, oversized pages, metadata in headings and
  bold labels (`heading-label`: an H2-or-deeper heading or bold-label
  structural text past 60 characters, and a parenthesised ISO-date suffix on a
  heading at any level or a bold label; H1 is exempt from the length rule),
  low-confidence
  single-source pages, unused taxonomy tags, duplicate
  `log.md` entry headings (`log-heading`), `log.md` entry bullets whose
  subject is a path outside the wiki (`log-scope`), `index.md`'s
  `Total pages:` header disagreeing with the page walk or missing entirely
  (`index-count`), and synthesis-page
  citation inconsistency (`citation`): declared-but-never-cited (a `sources:`
  entry with no inline link), cited-but-undeclared (an inline link under `raw/`
  or a declared source root absent from `sources:`), and zero-inline-links (a synthesis page with no
  local `.md` inline links). The two log-entry checks
  are surfaced for review because rewriting a settled entry is an
  operator-requested move rather than a routine sweep, while an open entry is
  folded or repaired in place under `<appending_to_log>`. The citation check
  verifies presence and channel consistency, not grounding: cite where the
  claim is grounded rather than adding a citation to clear the check.

Lint is not completion for a change event. When this inline update carried a
change event that `<evidence_change_propagation>` names — a created or edited
`raw/` sidecar, a changed declared-root source, or a corrected, split, merged,
renamed, or archived page claim — run the propagation closure seeded with
`python3 "$WIKI_SKILL/scripts/propagation.py" --wiki "$WIKI" --source <path> --fingerprint "<text>"` (or `--page <path>`), read every dependent it prints in full, and report the closure through `<propagation_report>` before the operation is complete. A typo, link repair, or formatting fix runs no closure.

Full check matrix: `references/lint_checks.md`.
</narrow_inline_checks>

<inline_iteration_loop>
**Inline iteration loop.** When the lint scope is narrow (one ingest, one
archive), run, fix the highest-severity findings, re-run. Repeat until the
script exits 0. A `contested: true` page keeps its warn by design. That
dispute signal is for a human to resolve, so it stays in the report. When the
run changed files, record its outcome in the work unit's open entry, appending
one only when none is open; a clean run writes no entry, and the audit run
stays the one zero-change exception `log.md`'s `Entries:` group states:

```text
## [YYYY-MM-DD HH:MM] lint | N blocking, N warn, N info
```

Lint is not the completion bar for a change event. When this run made a change
event that `<evidence_change_propagation>` names, run the propagation closure
seeded by `propagation.py` with `--wiki "$WIKI" --source <path> --fingerprint "<text>"` or `--page <path>`, read every dependent it prints in full, and
report it through `<propagation_report>` before declaring the operation
complete. A typo, link repair, or formatting fix runs no closure.

Four non-overlapping structural routes settle a finding without editing the
script, and each covers only its own finding class:

- `- Accepted finding: …` in `SCHEMA.md`'s `## Lint` section for intentional
  info-level findings only (grammar that section documents), except a
  length-only `heading-label` finding, which stays live as acceptable info
  without a bullet unless the owner asks to accept it. The next run drops an
  accepted finding from the live report and the live counts and lists it
  under `ACKNOWLEDGED`.
- An acknowledged insert-only locked-slot extension (no SCHEMA bullet; the
  boilerplate check classifies it and reports it on the acknowledged
  channel).
- `- Declared boilerplate: …` in that same `## Lint` section for an
  intentional locked-slot remove-or-rewrite divergence.
- `- Declared source root: …` in that same `## Lint` section for a live
  in-repo source root that widens `sources:` beyond `raw/`; a valid
  declaration is reported on the acknowledged channel with a `(declared)`
  marker.

These are not alternatives for one another: the acceptance store never
suppresses a warn, a declaration never accepts an info finding, and
`Page-check exclusions:` only drops whole trees from the page walk. Write a
decision in SCHEMA.md when that route owns it, never as rationale prose in
the page body, and never as a fresh log paragraph each run. Leave the script
alone: it surfaces, it doesn't enforce.
</inline_iteration_loop>

</lint_and_audit>
