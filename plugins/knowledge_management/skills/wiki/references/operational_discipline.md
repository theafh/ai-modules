# Operational Discipline

Reference for the operational discipline rules moved here from the hub: searching, appending to the log, keeping session detail out of the wiki, recording only full reads, and file handling. Read it before searching the wiki, writing or verifying a log entry, recording a full read, or handling files across a session.

<operational_discipline>

<searching>
```bash
rg "transformer" "$WIKI" -g "*.md"            # by content
fd -e md . "$WIKI"                            # by filename
rg "tags:.*alignment" "$WIKI" -g "*.md"       # by tag
```

For recent log entries, use the entry-anchor recipe in
`<resuming_an_existing_wiki>` rather than a fixed line count.
</searching>

<appending_to_log>
**An entry records a net change.** Record the work in `log.md` when the
operation created or updated wiki files, and write nothing when it changed
none: a question answered from existing pages, an inspection that found nothing
to fix, a proposal the user declined. Work that no commit ships, such as a
block deleted and then restored, leaves no entry. A lint run is logged only
when it changed files, and the audit run is the one zero-change exception,
which `log.md`'s own `Entries:` group states with its baseline reason.

**An entry settles at commit, so establish which entries are open before
writing.** An entry the last commit already contains is settled, and append-only
protects it. An entry the working tree adds is open. Two paths follow: fold into
this work unit's open entry, or append a new entry when none is open. Folding is
the default for a later edit that corrects or refines work the same uncommitted
span already logged.

In a git-backed wiki, `git status --porcelain -- log.md` says only that
`log.md` carries uncommitted content, because it reports a `log.md` the last
commit does not contain as `??` while untracked and `A` once staged, and a
committed `log.md` with changes as `M`. Empty output means no entry is open, so
the work unit appends a new entry. Output means the uncommitted content must be
read — `git diff HEAD -- log.md` when `HEAD` exists and the file is tracked, and
the whole file when the file is untracked or when `git rev-parse --verify HEAD`
fails, because then no commit contains any of it — and the work unit's open
entry is the `## [` heading there whose subject matches that unit. Output
carrying no heading for this unit means the unit appends a new entry and folds
into nothing: that covers an unrelated work unit's still-uncommitted entry and a
Repair-carve-out fix to a settled entry, which is never a fold target. In a wiki
outside version control, every entry written in the current session stays open
until that session ends.

**An entry is about the wiki, and only the wiki.** The subject of every bullet
is a file under the wiki and what changed on it. A change elsewhere in the
repository that holds the wiki (its source tree, tooling, tests, or version
metadata) belongs to that change's own commit message, and a finding worth
keeping goes onto the wiki page that owns it, after which the bullet names that
page instead of restating what it says. Citing an outside path *mid-bullet* as
the source a claim came from stays legitimate provenance; what stays out is
that path standing as what the bullet is about. Two failures this prevents: an
entry that reads as a commit message with one wiki bullet attached, and an
entry used as a parking lot for findings no page carries. `log.md`'s own
preamble carries this rule at the point of use as its `Scope:` group, and the
linter surfaces a violation as an info `log-scope` finding. Leave the session
that produced the change out of the entry, as `<session_detail_out_of_wiki>`
requires.

**Every new heading carries a timestamp.** Write
`## [YYYY-MM-DD HH:MM] action | subject` in local 24-hour time, reading the
timestamp from `date '+%Y-%m-%d %H:%M'` where the heading is written instead
of guessing it. The time
component is what keeps two same-day entries with the same action and subject
from colliding, which markdownlint MD024 reports as a duplicate heading. A
legacy date-only heading stays valid exactly as written and is never
rewritten to add a time it never recorded.

**"Append-only" means newest at the *bottom* of the file, and it binds a
settled entry's substance.** Never reword, reorder, or delete what a settled
entry records. An open entry takes folds and repairs; a settled entry may still
be edited to repair a structural or lint break it introduced, such as a heading
that collides with an earlier one or malformed markdown, provided the repair
keeps what the entry records and where it sits. Repair the breakage; leave the
substance alone. This is the one permission to touch a settled entry.

The Edit tool's `old_string` matching makes it easy to anchor on a header and
insert *before* it, producing inverted order. Avoid that:

- **Anchor on the previous entry's last body line**, never on a
  `## [YYYY-MM-DD HH:MM]` header. New content (blank line + new header + body)
  goes *after* the anchor.
- **One work unit is one entry.** A cluster is only several unrelated
  work-unit entries written in the same uncommitted span, ordered
  earliest-first, the same direction as the whole-file rule. One work unit — an
  ingest together with its sidecar update and its cite — folds into its open
  entry and never becomes a multi-entry cluster. Resist reverse-chronological
  "outcome first" narrative ordering.
- **Verify after every log edit:**

  ```bash
  grep -n '^## \[' "$WIKI/log.md" | tail -5
  ```

  The new entry's line number must be the largest. If not, fix before
  continuing.
</appending_to_log>

<session_detail_out_of_wiki>
**Session detail stays out of the wiki.** Pages, raw sidecars, and log entries
record what the wiki holds and what changed in it; the session that produced a
change stays out. That covers who asked for what, drafts that were replaced,
and corrections made before the work was committed. A clarification given in
the same session lands in the text it clarifies, because knowledge a session
produced is content. A position that changed between dated sources stays on
record, as the update policy already requires.

**Redaction leaves no trace in the log.** Removing or anonymizing content, as
an owner does before publishing, writes no log entry and appears in no entry,
whether the redacted work is open or settled. When the owner has edited a raw
sidecar's body in place, as a redaction does, the agent refreshes its recorded
hash with the write mode of `compute_sha256.py`, writes no entry, and reports
the refresh to the user only.
</session_detail_out_of_wiki>

<record_only_full_reads>
**Both records move only over pages read in full.** Two records claim what an
audit checked: the `Audit baseline:` an audit writes to `log.md`, and a page's
`checked:` date. Each moves forward only over the pages the same pass read in
full. A page is read in full only when the pass read every line of it, in one
read or in several reads in chunks that together cover the whole file; the
`<too_large_to_read_in_one_shot>` locate-then-`Read` path reads a range, not
the page. A claim on the page counts as checked only when the pass read the
source that claim cites, as the page's `sources:` frontmatter lists it and its
inline claim links cite it, so those source reads are the record. A source
counts as checkable when it lies inside the wiki or under a `Declared source
root:` the wiki declares, because the **Provenance** bullet in
`<write_or_update_pages>` resolves a `sources:` value from the wiki root and
lets a declared-root value point at a sibling of the wiki in the same
repository; a claim whose source lies outside both locations, or that the pass
read no source for, stays unchecked. A search hit, a context excerpt, and a
partial line range read neither the page nor its claims. The stamp refreshes a
`checked` date the page already carries and adds the field to no page, keeping
`checked` the optional signal `references/template_schema.md` defines and
matching the no-add rule in `<fix_frontmatter_missing_or_malformed>`.
</record_only_full_reads>

<file_handling_discipline>
Four rules keep tool use stable on long wiki sessions. Each addresses a
failure mode observed in real session traces.

<read_to_stage_edit>
**When the active `Edit` tool enforces a read-before-edit precondition, use
`Read` to locate the span you intend to change.** `Read` both shows the content
and stages the file for `Edit`; reserve Bash `grep`/`cat`/`tail` for counting,
log-offset or entry-anchor retrieval, the `<too_large_to_read_in_one_shot>`
locate-then-`Read` path, and `<appending_to_log>` post-edit verification,
because Bash output alone does not satisfy `Edit`'s precondition.
</read_to_stage_edit>

<re_read_after_mutation>
**Re-Read each file you plan to Edit or Write after any operation that may
have modified wiki files.** Mutations that invalidate the harness's
"file-has-been-read" state include `git mv`, `mv`, `sed -i`, the linter when
run in auto-fix mode, helper scripts under `skills/wiki/scripts/`
(`compute_sha256.py`, `init_wiki.sh`, `merge_log_preamble.py`, `lint.py`
with side effects), a
subagent that performed edits during this session, and any external command
that touches the working tree. A stale Read causes the next `Edit` or
`Write` to fail with `<tool_use_error>File has not been read yet. Read it
first before writing to it.</tool_use_error>` and burns 3 to 5 turns per
occurrence on retries.

The pattern that triggers this most often: rename a page with `git mv`, then
update inbound links across other pages. The inbound-link Edits fail on
stale Reads. Re-Read each file you are about to update *after* the `git mv`,
before the first Edit.
</re_read_after_mutation>

<too_large_to_read_in_one_shot>
**When `Read` fails with `File content (N tokens) exceeds maximum allowed
tokens (25000)`, do not retry the same call.** The file is too large for a
single read and the same call will fail the same way. Switch strategy
instead:

- `Bash wc -l <path>` to size the file, then `Read` with `offset` and
  `limit` to walk it in chunks.
- `Bash grep -n <pattern> <path>` to locate the section you need, then
  `Read` only that range.

This applies in particular to Confluence-page tool-result tempfiles under
`.../tool-results/mcp-claude_ai_Atlassian-getConfluencePage-*.txt` and to
large raw sources (long transcripts, dense PDFs converted to markdown). The
failure mode to avoid is the same-call retry loop the model defaults to 3 to 5
times on this error.
</too_large_to_read_in_one_shot>

<list_before_manipulating_unfamiliar_paths>
**Before manipulating a wiki path you have not recently confirmed (rename,
move, Read of a new location, Write of a new file), list the parent
directory once.** A single `ls <parent>` or
`fd -e md . <parent> -d 1` is enough. This catches stale path
assumptions (a slug the model remembers from earlier that was already
renamed, a directory it expects to exist that does not, a `raw/<kind>/`
bucket that was retired) before they turn into `No such file or directory`,
`fatal: bad source`, or a Write that lands in the wrong place.
</list_before_manipulating_unfamiliar_paths>

</file_handling_discipline>

</operational_discipline>
