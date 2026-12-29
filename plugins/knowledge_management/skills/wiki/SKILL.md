---
name: wiki
description: Build and maintain a persistent, compounding knowledge base of interlinked plain markdown files. Use when the user asks to create, build, start, set up, or initialize a wiki or knowledge base, such as "start a wiki for the repo"; add, create, or write a page directly to their wiki, such as "add a page to my wiki about ..." or "add a page about ... to my wiki"; look up, search, or query existing wiki pages or notes, such as "look up ... in my notes" or "search my wiki for ..."; compare, contrast, reference, or analyze an existing wiki to answer a research or domain question; ask what concepts, pages, or comparisons their wiki covers or where to add new material; create a procedure page; archive or reorganize wiki pages. Owns direct page writes and lookups only. When the user asks to add a page based on a pasted transcript, meeting notes, URL, file, or paper, use wiki_import instead. Saving chat thoughts and session wrap-up belong to wiki_wrapup, and audit-and-repair belongs to wiki_fix.
version: 1.25.15
author: Andreas F. Hoffmann
license: MIT
---

# Wiki

<wiki>

<role>
This LLM-Wiki is managed by the `wiki` skill, created by Andreas F. Hoffmann.

Unlike traditional RAG (which rediscovers knowledge from scratch per query),
the wiki compiles knowledge once and keeps it current. Cross-references are
already there. Contradictions have already been flagged. Synthesis reflects
everything ingested.

**Division of labor:** the human curates sources and directs analysis. The
agent summarizes, cross-references, files, and maintains consistency.
</role>

<orient_first_top>
**Read `$WIKI/SCHEMA.md` once at the start of any session that activates this
skill.** The schema declares the domain, the page-type enum, the tag taxonomy,
and the conventions every subsequent action must honor. Reading it first
prevents wrong-type pages, off-taxonomy tags, and duplicate or misfiled work.
The full orientation pass (SCHEMA + index + recent log) is covered in
`<resuming_an_existing_wiki>`; this top-line note exists so the SCHEMA read is
never skipped, even on quick queries.
</orient_first_top>

<when_to_activate>
Use this skill when the user:

- Asks to create, build, or start a wiki or knowledge base.
- Points at a named source to bring into the wiki: activate `wiki_import`.
- Asks a question that an existing wiki at the discovered location could answer.
- Asks for a wiki-wide lint, audit, health check, clean-up, or auto-repair: activate `wiki_fix`.
- References their wiki, knowledge base, or "notes" in a research context.
- Asks to capture procedural knowledge (workflows, conventions, runbooks) alongside the wiki's subject pages.
</when_to_activate>

<architecture>
Three layers carry the wiki:

```text
wiki/
├── SCHEMA.md           # Conventions, structure rules, domain config
├── index.md            # Sectioned content catalog with one-line summaries
├── log.md              # Chronological action log (append-only once settled, rotated yearly)
├── raw/                # Layer 1: Immutable source material
│   ├── articles/       # Externally-published articles, web clippings
│   ├── papers/         # PDFs, arxiv papers
│   ├── meetings/       # Meeting notes, interviews, spoken-word transcripts (podcasts, talks)
│   ├── notes/          # Internal memos, discussion writeups, ad-hoc observations, internal docs not published externally
│   └── assets/         # Images, diagrams referenced by sources
├── entities/           # Layer 2: Entity pages (people, orgs, products, models)
├── concepts/           # Layer 2: Concept/topic pages
├── comparisons/        # Layer 2: Side-by-side analyses
├── queries/            # Layer 2: Filed query results worth keeping
├── summaries/          # Layer 2: Standalone overview / digest pages
└── procedures/         # Layer 2: Procedure / workflow / how-to pages
```

**The log is append-only once an entry settles.** An entry the last commit
contains is settled, and its substance is protected: never reword, reorder, or
delete what a settled entry records. An entry the working tree adds is open,
and a later edit that corrects the same work folds into it. Either may still be
edited to repair a structural or lint break it introduced, keeping what it
records and where it sits. See `<appending_to_log>` in `references/operational_discipline.md` for the rule, and
`<lint_and_audit>` in `references/lint_and_audit.md` for the duplicate heading the linter surfaces.

**Layer 1: Raw Sources.** Immutable. The agent reads but never modifies these.
**Layer 2: The Wiki.** Agent-owned markdown files. Created, updated, and
cross-referenced by the agent. Page types split into *declarative* (what / why)
and *procedural* (how). See `<page_types>` below.
**Layer 3: The Schema.** `SCHEMA.md` defines structure, conventions, and tag
taxonomy. The linter reads its `## Frontmatter` yaml block to learn the
page-type enum, so wikis can declare additional types there without modifying
the linter.

<folder_layout>
**The folder tree is the type axis only.** Every page lives directly at
`<pluralized-type>/<slug>.md`, flat, one layer deep. No thematic prefix
(`themes/ai/concepts/foo.md` is wrong), no sub-folder nesting inside a type
folder (`concepts/ai/foo.md` is wrong), no bare files at the wiki root.
Thematic scope belongs in `tags:` and `type:`, not in folder names, because tags have
an enumerated taxonomy in SCHEMA.md and don't drift the way emergent theme
folders do. The linter's `structure` check enforces this with **blocking**
severity on misfiled pages (with a concrete move suggestion) and **warn**
when an expected type folder is missing on disk. Because the wiki's primary
consumer is an LLM with tools that greps and follows links rather than
browsing, visual folder shelving adds no real value and trades it for
filing-drift risk.

**The slug is pure ASCII; the content keeps its own language.** A wiki may be
authored in any language. Page bodies, headings, and the `title:` frontmatter
field use the language of the content, so `title: Künstliche Evolution` is
correct. The slug stays pure ASCII, because the filename is the one path every
clone and every tool compares byte-for-byte, and an NFC/NFD mismatch between
machines turns one page into a delete-plus-add. Transliterate a
content-language word into its ASCII form rather than embedding the character:
German folds `ä→ae`, `ö→oe`, `ü→ue`, `ß→ss`, so the title
`Künstliche Evolution` gets the slug `kuenstliche-evolution.md`; every other
language strips diacritics (`é→e`, `ñ→n`, `å→a`). A naive Unicode→ASCII fold
would wrongly produce `u`/`o`/`a` for the German umlauts, so apply the German
map before stripping. The linter's `filename` check **warns** on any non-ASCII
page or `raw/` sidecar filename and suggests the folded slug.
</folder_layout>
</architecture>

<page_types>
Each page type answers a different *shape* of question. Pick by the entry
point you (or a future operator) will re-find the page from.

| Type | Answers | When to use |
| --- | --- | --- |
| **entity** | "Who/what *is* X?" | A single named person, org, product, model, or place that has identity. |
| **concept** | "What does X *mean*, and why?" | An idea, mechanism, or technique that's describable on its own. |
| **comparison** | "How does X *compare to* Y?" | Side-by-side with dimensions and a verdict. |
| **summary** | "What's the *overview* of topic X?" | Topic-organized digest. Re-found by browsing the topic. |
| **query** | "What's the answer to *my specific question*?" | Question-organized synthesis. Re-found by re-asking. |
| **procedure** | "*How* should X be done?" | An evergreen rule, convention, or workflow. The page holds the *rule*; the instance that prompted it lives elsewhere. |

<declarative_vs_procedural>
**Declarative vs procedural: the load-bearing split.** Entity, concept,
comparison, summary, and query capture *what is true* and *why* (subject
knowledge). `procedures/` captures *how to act* and *how things should be
organized* (operational knowledge: workflows, conventions, runbooks, build
steps, sourcing rules, review checklists, naming rules). A wiki without
procedure pages is a research notebook; a wiki without the declarative types
is just a runbook collection. Most projects need both.
</declarative_vs_procedural>

<summary_vs_query>
**summary vs query.** Same content, different framing. Topic-organized →
summary. Question-organized → query. When both work, prefer **summary** for its
broader entry surface. File as **query** only when the question shape itself
is what makes the answer valuable.
</summary_vs_query>

<procedure_vs_concept>
**procedure vs concept.** Both page types can answer "how"
questions, but they answer different ones:

- A **concept** answers "how does X work?" or "what is X?" The
  reader walks away understanding a feature, mechanism, or design
  choice the project implements. Concept pages can be deeply
  technical, can discuss how the system was built and why it was
  designed a certain way, and can carry rules that constrain
  authors. Those rules describe *properties* of the system
  ("errors must live in a closed set", "module folders contain
  `main.mdl`"); they are facts about how the project is built,
  not actions a contributor performs.
- A **procedure** answers "how do I do X?" or "what do I do when
  Y?" The reader walks away with the sequence of actions needed
  to accomplish a specific task. Procedure pages are action lists:
  open this file, add this variant, implement these methods, run
  this test.

"How transformers attend" (how does X work → concept) vs "How to
add a new training run" (how do I do X → procedure). Both contain
"how". The first describes the system; the second prescribes an
action sequence.

The trap: a page about how the system works can wear imperative
voice and operator-facing scaffolding (trigger lists, "must"
bullets, pitfalls) and still be a concept. Authorial rules that
describe system properties belong on concept pages even when they
constrain author behavior. A procedure page is the one that lists
the actual steps a contributor takes (open file X, add variant Y,
run command Z). If you are not writing those steps, you are not
writing a procedure.

Test before you file. Write the question the page answers. "How
does X work?" or "What is X?" → concept. "How do I do X?" or
"What do I do when Y?" → procedure. If the answer to "how does
this page help me?" is "I now understand how the system works",
that is a concept; if the answer is "I now know the steps to
take", that is a procedure.
</procedure_vs_concept>

<page_anatomy>
**Page anatomy.** Once the type is picked, write the sections in this order:

| Type | Sections (in order) |
| --- | --- |
| **entity** | Overview · Key facts and dates · Relationships to other entities |
| **concept** | Definition / explanation · Current state of knowledge · Open questions or debates · Related concepts |
| **comparison** | What is being compared and why · Dimensions (table preferred) · Verdict / synthesis |
| **summary** | Topic and scope · Key findings by sub-topic · Open threads |
| **query** | Question (verbatim, as the page title) · Synthesized answer with cross-links · Confidence and caveats |
| **procedure** | One-paragraph rule summary · When this applies (the trigger) · The rule · Pitfalls / edge cases (optional, rule-shaped only) · See Also |

Cross-links go in every section that references another wiki page. The object
being attributed picks the channel. A source the wiki captured under `raw/` is
cited inline next to the claim it supports, as a standard-markdown link rather
than a footnote marker, and is listed in the page's `sources:` frontmatter, whose
`raw/<kind>/<slug>.md` paths the lint validates against disk (see
`<write_or_update_pages>` in `references/ingest.md`). A live in-repo document that **is** the subject of
classification (a paper, spec, or codebase the wiki exists to explain) is cited
the same way under a root the wiki declares with a `Declared source root:`
bullet in `SCHEMA.md`'s `## Lint` section; it carries no sha256 drift detection,
so its coherence relies on a review rule the wiki states. The `sources:` field
is present on a page citing a captured raw source or a declared-root document
and absent from a page citing neither, so a wiki that captures nothing and
declares no root carries no `sources:` key rather than an empty list everywhere.
Uncaptured lineage that is **not** the subject of classification (e.g. doctrine
in another repo) goes into an optional `## Derived from` body section at the
page bottom; the renamed heading does not match the linter's deprecated
`## Sources` regex, so it does not collide with the structured `sources:`
channel.
</page_anatomy>

</page_types>

<tools>
Three bundled scripts handle discovery, init, and lint. Every one of them
runs from `$WIKI_SKILL`, resolved through `<resolve_wiki_skill_bundle>` below
before the first of these calls. **Always run
`"$WIKI_SKILL/scripts/discover_wiki.sh"` first**, and never resolve the wiki path
with your own inline Python or shell logic; the script is the single source of
truth for walk-up semantics, and bypassing it is what causes silent upstream
adoptions.

```bash
# Exit codes: 0 = resolved path on stdout, 1 = that path is missing on
# disk, 2 = ambiguous with candidates on stdout, 3 = usage error. Only 2
# starts the ask-the-user protocol; 1 and 3 are hard failures the `*)`
# branch passes straight out.
if output=$("$WIKI_SKILL/scripts/discover_wiki.sh"); then
    WIKI="$output"                                    # auto-resolved
else
    rc=$?
    case $rc in
        2) candidates="$output" ;;                    # ambiguous → ASK USER
        *) exit "$rc" ;;                              # 1 = missing, 3 = usage
    esac
    # On exit 2, follow <resolving_the_wiki_location> below before
    # touching any wiki file. Do not pick a candidate yourself.
fi
[[ -d "$WIKI" ]] || "$WIKI_SKILL/scripts/init_wiki.sh" "$WIKI"  # scaffold if missing
python3 "$WIKI_SKILL/scripts/lint.py"                           # health-check
```

<resolve_wiki_skill_bundle>
Canonical statement of how any artefact in this family locates `$WIKI_SKILL`,
the installed wiki skill bundle holding `SKILL.md`, `scripts/`, and
`references/`. Siblings cite this block by tag instead of restating the order,
and that covers the front-end skills and the `auto_shaper_wiki` agent alike.
Resolve `$WIKI_SKILL` as run-local orientation state before the first bundled
tool call, and resolve it before `$WIKI`, because discovery itself runs from
this bundle.

Resolution stays inside the active deployment the loaded artefact came from.
Take the first candidate that validates, in this order:

1. **The active artefact's own directory or the sibling `wiki` directory in
   the same loaded plugin bundle or deployment root**, derived from the loaded
   artefact path when the harness exposes the agent or skill path it loaded.
   Every agentic IDE that surfaces a skill exposes that path. From
   `skills/wiki_import/` or `skills/wiki_wrapup/` the sibling hub is `../wiki`,
   and from `agents/auto_shaper_wiki.md` it is `../skills/wiki`. A
   checkout-origin run resolves within its own loaded bundle this way, using
   the loaded artefact's own directory and the sibling Candidate 1 defines for
   its origin. When the harness exposes no loaded artefact path, skip this
   candidate and try Candidate 2.
2. **The active harness's own staged user-skill path**, under the active
   harness's config root, which is that harness's active deployment root for
   this candidate: `$HOME/.config/opencode` for OpenCode, `$HOME/.claude` for
   Claude, `${CODEX_HOME:-$HOME/.codex}` for Codex, `$HOME/.cursor` for Cursor,
   `$HOME/.copilot` for VS Code Copilot, and the three Antigravity skill roots
   under `$HOME/.gemini` (`$HOME/.gemini/config`, `$HOME/.gemini/antigravity`,
   and `$HOME/.gemini/antigravity-cli`) for Antigravity. Accept
   only that active harness's own path, for example
   `$HOME/.config/opencode/skills/wiki` on the DeepSeek/OpenCode worker, never
   a foreign harness's deployment under the same `$HOME`. Follow a symlink
   only when its target stays inside the same active harness config root.
   Evaluate Candidate 2 against the active harness's own process environment
   before any command-local `HOME` override for the target wiki; a later `HOME`
   override for wiki discovery does not redefine the active deployment root.
   On OpenCode, accept both `$HOME/.config/opencode/skills/wiki` and
   `$XDG_CONFIG_HOME/opencode/skills/wiki`: the deployer always writes to
   `$HOME/.config/opencode`, while `$XDG_CONFIG_HOME/opencode` is the same
   active harness config root whenever `XDG_CONFIG_HOME` is set.

Stop at the first candidate whose required assets validate and never continue
outward to probe another root. Containment is relative to the deployment root
the active artefact was loaded from: the loaded plugin bundle or deployment
root for Candidate 1, and the active harness config root defined above for
Candidate 2. Reject any candidate path that leaves that active deployment
root, including real-home user skill directories, plugin cache roots, any
repository checkout other than the one the active artefact was loaded from,
and sibling deployment roots under a shared temporary directory, even when its
assets validate. Never glob across home directories (such as `/Users/*`) or run
a filesystem-wide `find /` for a `skills/wiki` or agent copy; such a probe
leaves the active deployment even when it finds a validating bundle.

Accept a candidate only when every required asset exists inside it:

- `SKILL.md`
- `scripts/discover_wiki.sh`
- `scripts/lint.py`
- `references/template_schema.md`

When no in-deployment candidate validates, stop and report that the wiki skill
bundle could not be resolved, naming the roots already tried, instead of
falling back outward. This order exists to prevent one specific failure. The
working directory is the user's project, so guessing a `scripts/` directory
from there finds that project's own scripts or nothing.

Keep the resolved value run-local, as a shell variable inside the block that
uses it or in the session's orientation notes. A new session, repository,
worktree, plugin cache, or harness can legitimately change it, so user-level
environment variables, startup hooks, plugin configuration, and cross-session
caches all go stale. Quote every expansion, as in
`"$WIKI_SKILL/scripts/lint.py"`, so a bundle path containing spaces still
resolves.
</resolve_wiki_skill_bundle>

<discover_wiki>
`discover_wiki.sh` recognises a directory as a wiki when its basename contains
"wiki" (case-insensitive) **and** at least two of `SCHEMA.md` / `index.md` /
`log.md` exist directly inside it **and** it carries no `.no_wiki`. (A fresh
wiki has all three markers, so the 2-of-3 rule still resolves one that lost a
marker; a directory merely named `wiki` without markers is not adopted.)

It resolves in this order:

1. **CWD short-circuit.** If the current working directory is itself a
   recognised wiki, print it and stop, before any walk-up. This covers
   standing inside a wiki, including a topic-named one like `ml-wiki/`.
2. **Walk up** level by level from CWD toward `$HOME`. At each level:
   - **`<level>/.no_wiki`** present → opted out; skip and continue up.
   - a **child directory recognised as a wiki** (lexically first wins) →
     record as the existing wiki and STOP walking (the search never crosses
     an existing wiki). A second matching sibling at the same level is not
     surfaced.
   - **neither** → record as an "available" creation candidate and continue up.

The script auto-resolves on stdout (exit 0) when it can:

- CWD is itself a wiki (short-circuit), or the closest non-opted-out level
  holds a recognised wiki → print that path.
- Every level visited up through `$HOME` is opted out via `.no_wiki` → print
  `$HOME/wiki` (the explicit "use the global wiki" chain).

Otherwise the script exits 2 and lists every candidate in walk order on
stdout, one per line, prefixed with its kind:

```text
AVAILABLE:/Users/foo/projects/myproject/src
AVAILABLE:/Users/foo/projects/myproject
AVAILABLE:/Users/foo/projects
EXISTING:/Users/foo/wiki        # only as the last entry, if found
```

When CWD is not at or under `$HOME`, walk-up is disabled and the script
falls back to the pre-walk-up behavior (a recognised wiki child of CWD,
`./.no_wiki`, or ask).

Two more exit codes complete the set. **Exit 1** says the resolved path does
not exist on disk: `--check` reports it for an auto-resolved path, and a
given `WIKI_PATH` reports it for itself. **Exit 3** is a usage error, an
unknown flag or an unsupported argument shape, with the message on stderr and
nothing on stdout; it carries no candidate list, so it stays a hard failure
rather than an ambiguity prompt.

Passing a `WIKI_PATH` positionally skips discovery and answers for that path
alone: an existing directory prints its canonical path and exits 0, a missing
one exits 1, and the wiki predicate stays out of it. That is how a caller
hands back the `$WIKI` that `<proceed_with_operation>` settles from a pick.
For an `AVAILABLE:` pick that path exists only after `init_wiki.sh` scaffolds
it, and a positional call before then exits 1. Re-running bare discovery
against a choice would only reproduce the same exit-2 list. `lint.py` takes
the same path as its optional positional argument.

`.no_wiki` is the explicit opt-out and overrides the predicate: drop an empty
file by that name in any directory you do not want a local wiki for, and the
walk skips that level. Place it at an existing `<wiki-path>/.no_wiki` to retire
that wiki dir without deleting it; discovery then declines to adopt it.
</discover_wiki>

<init_wiki>
`init_wiki.sh` materializes `SCHEMA.md`, `index.md`, `log.md`, and the
standard directory tree from canonical templates in
`references/template_schema.md`, `template_index.md`, `template_log.md`. It
refuses to overwrite an established wiki. To customize the schema beyond the
placeholders, read `references/template_schema.md` for the full annotated
template (domain, tag taxonomy, page-type sections, update policy).
</init_wiki>

<lint>
`lint.py` reads the page-type enum from `SCHEMA.md`'s `## Frontmatter` yaml
block, so wikis can extend the type set in their schema without touching the
script. See `<lint_and_audit>` in `references/lint_and_audit.md` for the iteration loop;
`references/lint_checks.md` has the full check matrix. The
`auto_shaper_wiki` agent wraps `lint.py` with a complete
assess → fix → verify loop in an isolated context. Spawn it when the user
asks for a broad audit, lint, fix, health-check, clean-up, or auto-repair
pass over the wiki.
</lint>

<fallback_without_scripts>
Without access to the scripts, perform discovery inline with the same rule: a
directory is a wiki when its basename contains "wiki" (case-insensitive) and
at least two of `SCHEMA.md` / `index.md` / `log.md` are present and it carries
no `.no_wiki`. If CWD is itself a wiki, use it. Otherwise walk up from CWD
toward `$HOME`: at each level treat `<level>/.no_wiki` as "skip", the first
child directory recognised as a wiki (lexical order) as a hit (and stop
walking), anything else as a creation candidate. Auto-resolve only when the
closest non-opted-out level holds a recognised wiki or every level up through
`$HOME` is opted out (use `$HOME/wiki`). Otherwise follow the explicit workflow
in `<resolving_the_wiki_location>`. Never silently route to an upstream wiki.
</fallback_without_scripts>
</tools>

<resolving_the_wiki_location>
This is **the** discovery flow. **Every** wiki operation (ingest, query,
update, archive, lint, audit, init) runs it before touching any file in a
wiki. The rule applies regardless of how the user phrased their request
("update the wiki", "add a page", "lint", etc.); the operation does not
begin until this resolves.

<the_hard_rule>
**The hard rule.** When `discover_wiki.sh` exits 2, you MUST present the
candidates and ask the user, **unless `<adopt_when_user_named_the_path>`
applies**. Do **not** silently adopt an upstream `EXISTING:` candidate
when CWD is an unresolved `AVAILABLE:` level, because the user may want a local
wiki for this directory, and silently writing to a wiki one or more
levels above the current project is a confidentiality and scoping
mistake. Exit 2 is the script telling you the location is **ambiguous**,
not a recommendation.
</the_hard_rule>

<adopt_when_user_named_the_path>
**Carve-out to `<the_hard_rule>`.** When the user's current request
explicitly names one of the `AVAILABLE:` or `EXISTING:` paths returned
by exit 2, set `$WIKI` from that candidate the way `<proceed_with_operation>`
does, without prompting, and **report the adoption in one line** so the
auto-choice is observable to the user, e.g.

> `Using $WIKI=/path/to/wiki (per your message).`

The user can correct in the next turn if the match was wrong. Silence
is the failure mode this surface report exists to prevent. Two bounds
keep this safe:

- **Only adopt a path the script surfaced.** If the user named a path
  that is not on the exit-2 candidate list, fall back to the full
  `<the_flow>`. Never invent or extrapolate a wiki location.
- **Only when the user named exactly one candidate in the current
  request.** If the user named none, or named more than one, present
  all candidates and ask.
</adopt_when_user_named_the_path>

<the_flow>

<run_discovery>
**Run `"$WIKI_SKILL/scripts/discover_wiki.sh"`.**

- **Exit 0** → the script printed a single resolved path on stdout.
  Adopt it as `$WIKI`. If the path does not yet exist on disk, init it
  with `"$WIKI_SKILL/scripts/init_wiki.sh" "$WIKI"` before proceeding.
- **Exit 2** → stdout is the candidate list (one `AVAILABLE:<path>` or
  `EXISTING:<path>` per line, in walk order from CWD upward). Continue
  with `<present_candidates>`. Do not pick a candidate yourself.
</run_discovery>

<present_candidates>
**Present every candidate to the user, in walk order**, with the kind
spelled out so the choice is unambiguous:

- `AVAILABLE`: no wiki at that level yet; selecting it creates the wiki
  at `<level>/wiki` via `init_wiki.sh`, as `<proceed_with_operation>`
  sets `$WIKI`.
- `EXISTING`: a wiki already lives at that level; selecting it adopts
  that wiki for the current operation.

Ask: **"Which path should host the wiki for this operation?"** Wait
for the user's answer.
</present_candidates>

<offer_no_wiki_markers>
**Offer `.no_wiki` markers** for the unchosen `AVAILABLE` candidates
between CWD (inclusive) and the chosen path (exclusive), the levels
the user walked over to reach their pick. Ask once, covering all of
them in a single yes/no:

> "Drop a `.no_wiki` opt-out marker in `<path-1>`, `<path-2>`, …
> so future walks from those subtrees skip straight past?"

On yes, create an empty `.no_wiki` file at each path. On no, leave
them untouched. Levels above the chosen path are not offered markers, because
the walk-up will short-circuit at the chosen wiki anyway.
</offer_no_wiki_markers>

<proceed_with_operation>
**Set `$WIKI` from the chosen path, then scaffold and proceed.** The chosen
path is the candidate discovery printed. An `EXISTING:` pick is the wiki, so
`$WIKI` is that path. An `AVAILABLE:` pick is the level that will hold the
new wiki, so `$WIKI` is `<chosen path>/wiki`, and
`"$WIKI_SKILL/scripts/init_wiki.sh" "$WIKI"` scaffolds it. Proceed with the
operation against `$WIKI`.
</proceed_with_operation>

</the_flow>

<common_case>
**Common case worth calling out.** CWD has no wiki and no `.no_wiki`,
but a parent directory does. The script reports
`AVAILABLE:<CWD>` followed by `EXISTING:<parent>/wiki` and exits 2. The
default response is **to ask**. Silently routing to the upstream is the
mistake `<the_hard_rule>` exists to prevent. The user may want to
(a) create a wiki right here, (b) drop a `.no_wiki` here and let the
upstream wiki own this subtree from now on, or (c) adopt the upstream
wiki for this session without a marker. They pick. The single
exception is `<adopt_when_user_named_the_path>`: when the user's
current request already named one of the candidates, adopt it and
report the adoption in one line instead of asking.
</common_case>

</resolving_the_wiki_location>

<resuming_an_existing_wiki>
When the user has an existing wiki, **always orient yourself before doing
anything**:

1. **Read `SCHEMA.md`** to understand the domain, conventions, and tag taxonomy.
2. **Read `index.md`** to learn what pages exist and their summaries.
3. **Scan recent `log.md`**: read the last 20 to 30 entries by entry
   boundary rather than by a fixed line count. List the entry anchors, then
   read a bounded slice from the earliest offset you need:

   ```bash
   grep -n '^## \[' "$WIKI/log.md" | tail -30
   ```

   `Read` from that earliest anchor's line number with an explicit `limit`,
   which keeps the slice inside the 25000-token cap even on a large log (see
   `<too_large_to_read_in_one_shot>` in `references/operational_discipline.md`).
   The log rotates at 500 entries, so it stays bounded; a full read still
   wastes context.

Only after orientation should you ingest, query, or lint. Skipping this causes
duplicate pages, missed cross-references, schema-contradiction, and repeated
work.

For large wikis (100+ pages), also run a quick recursive search (`rg` /
`grep -r`) for the topic at hand before creating anything new.
</resuming_an_existing_wiki>

<initializing_a_new_wiki>
When the user asks to create or start a wiki, `<resolving_the_wiki_location>`
already covers steps 1 to 3 (run discovery, present candidates, offer
`.no_wiki` markers in unchosen levels). The init-specific steps follow once
`$WIKI` is chosen:

1. **Run `"$WIKI_SKILL/scripts/init_wiki.sh" "$WIKI"`** against `$WIKI` as
   `<proceed_with_operation>` sets it, to scaffold `SCHEMA.md`, `index.md`,
   `log.md`, and the directory tree.
2. **Customize the schema.** Ask the user what domain the wiki covers.
   Be specific. The freshly initialized `SCHEMA.md` has placeholder text
   in the **Domain** and **Tag Taxonomy** sections. Read
   `references/template_schema.md` for what each section should contain.
   Define 10 to 20 starting tags before any pages are written, since the
   linter flags off-taxonomy tags.
3. **Confirm the wiki is ready** and suggest first sources to ingest.
</initializing_a_new_wiki>

<core_operations>
The core operation rules live in `references/` so the hub loads under the harness cap. Read the named file in full before running that operation; each file carries the one statement of its rules.

- **Ingest and page writes** (ingest, capture_raw_source, non_canonical_raw_artifact_ingestion, discuss_takeaways, check_what_already_exists, write_or_update_pages, update_navigation, run_linter_and_iterate, close_propagation, report_what_changed, bulk_ingest): read `references/ingest.md` before any ingest, raw capture, or page write or update.
- **Evidence-change propagation** (evidence_change_propagation): read `references/propagation.md` before any change event and before closing any change.
- **Capture a procedure** (capture_procedure): read `references/capture_procedure.md` when recording a procedure page.
- **Query** (query): read `references/query.md` when answering a question from the wiki.
- **Archive** (archive): read `references/archive.md` when archiving a page.
- **Lint and audit** (lint_and_audit, broad_audits, narrow_inline_checks, inline_iteration_loop): read `references/lint_and_audit.md` before running lint or delegating an audit.
</core_operations>

<operational_discipline>
The operational discipline rules (searching, appending_to_log, session_detail_out_of_wiki, record_only_full_reads, file_handling_discipline) live in `references/operational_discipline.md`. Read it before searching the wiki, writing or verifying a log entry, recording a full read, or handling files across a session.
</operational_discipline>

<pitfalls>
The quick-scan pitfalls live in `references/pitfalls.md`. Read it before acting on any operation reminder.
</pitfalls>

<output_contract>
Return to the user the report each entry below names. Each operation in
`<core_operations>` has one entry, and an ambiguous discovery has one. Where a
step already promises part of a report, the entry cites that step by its tag or
bold lead-in. The cited step stays the one statement of that promise.

<ingest_report>
**`<ingest>`**: return the files the ingest created or updated, in the form
that `<report_what_changed>` sets. After a re-ingest that finds drift, add the
drift report that the **Re-ingest compares before it writes** rule in
`<capture_raw_source>` calls for.
</ingest_report>

<capture_procedure_report>
**`<capture_procedure>`**: return the path of the procedure page created or
updated, and the `index.md` navigation updates applied under
`<update_navigation_for_procedure>`.
</capture_procedure_report>

<query_report>
**`<query>`**: return the answer that **Synthesize an answer** builds, with its
citations. Close it with the one-line filing decision that
**Report the filing decision in one line** defines. That line names the filed
page's path or the skip reason in the trigger's terms.
</query_report>

<archive_report>
**`<archive>`**: return the archived page's new path under `_archive/`, the
`index.md` removal and inbound-link rewrites made for it, and the outcome of
the post-archive lint run.
</archive_report>

<lint_and_audit_report>
**`<lint_and_audit>`**: return the report of the path that ran. For the narrow
inline path, return the final finding counts by severity, logged to `log.md`
as `<inline_iteration_loop>` directs, plus `<propagation_report>` whenever
that path carried a change event. For the broad path that `<broad_audits>`
delegates, return the `auto_shaper_wiki` agent's per-file change list, the
propagation report that `<propagation_report>` sets, and the audit-complete
line that the agent's `<final_line>` sets.
</lint_and_audit_report>

<propagation_report>
**`<evidence_change_propagation>`**: return the closure depth reached, the pages visited, the pages read in full, the pages searched or unreachable, the stale artifacts repaired by class (`updated`, `narrowed`, `removed`, `contested`), the artifacts proven `not-stale`, and the second-pass result. Name the change event that started the run, and record any user narrowing as a declared gap.
</propagation_report>

<ambiguous_discovery_report>
**Ambiguous discovery**: when `discover_wiki.sh` exits 2, return every
`AVAILABLE:` and `EXISTING:` candidate in walk order, as `<present_candidates>`
lays them out. Then return the path the user chose. When
`<adopt_when_user_named_the_path>` applies, return that block's one-line
adoption report, which names the adopted path.
</ambiguous_discovery_report>

</output_contract>

<family>
This `wiki` skill is the hub of a `wiki_*` family and carries the shared rules every front end inherits. Focused front ends each cover one slice and cite the hub's blocks by tag rather than restating them:

- `wiki_import`: bring one named external resource into the wiki through a propose-then-act triage step.
- `wiki_wrapup`: mine the closing session for durable knowledge and triage it the same way.
- `wiki_fix`: hand the audit-and-fix loop to the `auto_shaper_wiki` agent and surface its report.
</family>

</wiki>
