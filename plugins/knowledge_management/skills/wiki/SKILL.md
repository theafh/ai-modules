---
name: wiki
description: Build and maintain a persistent, compounding knowledge base of interlinked plain markdown files. Use when the user asks to create, build, start, set up, or initialize a wiki or knowledge base, such as "start a wiki for the repo"; add, create, or write a page directly to their wiki, such as "add a page to my wiki about ..." or "add a page about ... to my wiki"; look up, search, or query existing wiki pages or notes, such as "look up ... in my notes" or "search my wiki for ..."; compare, contrast, reference, or analyze an existing wiki to answer a research or domain question; ask what concepts, pages, or comparisons their wiki covers or where to add new material; create a procedure page; archive or reorganize wiki pages. Owns direct page writes and lookups only. When the user asks to add a page based on a pasted transcript, meeting notes, URL, file, or paper, use wiki_import instead. Saving chat thoughts and session wrap-up belong to wiki_wrapup, and audit-and-repair belongs to wiki_fix.
version: 1.25.11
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
records and where it sits. See `<appending_to_log>` for the rule, and
`<lint_and_audit>` for the duplicate heading the linter surfaces.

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
`<write_or_update_pages>`). A live in-repo document that **is** the subject of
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
script. See `<lint_and_audit>` below for the iteration loop;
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
   `<too_large_to_read_in_one_shot>`). The log rotates at 500 entries, so it
   stays bounded; a full read still wastes context.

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

<evidence_change_propagation>
**A source or claim change closes over the wiki before it is done.** A change is complete when the dependency frontier inside the same wiki is empty, not when the page that was edited is fixed. Every page, quote, `index.md` line, `log.md` entry, and dependent summary that reaches the changed evidence is read in full, diffed against the change, and repaired, narrowed, removed, contested, or proven not stale. `references/propagation.md` is the canonical protocol: the change events, dependency edges, closure algorithm, coverage contract, completion contract, and agent-fleet rules. Seed the frontier mechanically with `python3 "$WIKI_SKILL/scripts/propagation.py" --wiki "$WIKI" --source <path> --fingerprint "<text>"` (or `--page <path>`), which prints each dependent's depth, path, edge, and evidence span; then read every dependent in full and diff it. Never pipe `propagation.py` output through `tail`, `head`, `awk`, or another filter that drops lines or masks its exit code (exit 3 signals a truncated non-empty frontier): run it unfiltered, read every printed dependent in full, re-seed each dependent, expand the frontier to a fixed point, and run the second pass. A truncated or non-empty frontier is reported as an open frontier, not silently narrowed.

Run the closure on every change event:

- A `raw/` sidecar is created, or a re-ingest reports `update`.
- A sidecar body is edited, including a transcript fixed, corrected, or re-captured.
- A declared-root source changes.
- A page claim is corrected, or a page is split, merged, renamed, or archived; record the old path and slug of the page that moved, merged away, or was archived.

`<ingest>`, the ordinary-update path and the split path in `<write_or_update_pages>`, and `<archive>` each run it as their closing step. The run is complete only when `<propagation_report>` in `<output_contract>` reports every closure field — the change event, the closure depth reached, the pages visited and read in full, the pages searched or unreachable, the stale artifacts repaired by class, the artifacts proven `not-stale`, the second-pass result, and any declared gap — produced from an unfiltered read of every printed dependent; a filtered run cannot claim completion. A `searched` or `unreachable` dependent keeps the frontier non-empty and the run incomplete until the page is read in full or the user explicitly narrows the scope, recorded as a declared gap in the report.
</evidence_change_propagation>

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
`auto_shaper_wiki` agent instead. See `<lint_and_audit>` below.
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

<capture_procedure>
When the user asks to record a workflow rule, convention, or runbook, or you
notice an operational pattern worth keeping, file it as a **procedure page**.
The page holds the *evergreen rule*; the worked example that prompted it
lives elsewhere. The default failure mode here is over-indexing on the current
example: a procedure page should still read as a rule six months from now on a
different task, with none of today's specifics in it.

<protocol>
Run every step in order:

<name_the_rule>
**Name the rule.** State the policy in 1 to 3 sentences using the form
"When [trigger], do [action], because [reason]." Keep the trigger and
action operator-neutral; "after every ingest that touches 5+ entities" is a
trigger, "the user just asked X" is not. Confirm the page reads as steps
for an operator to follow. Pages that read as facts about how a
mechanism works belong in `concepts/`, even when worded as "rules".
</name_the_rule>

<strip_the_instance>
**Strip the instance.** Replace every proper noun, file path, person's
name, date, error message, command output, and task-specific value with a
category placeholder, or delete it. Read the page back. If it still reads
as a rule, the rule is the carrier; if the page collapses without the
stripped specifics, the example was the carrier and the rule still needs
to be written.
</strip_the_instance>

<hoist_non_rule_content>
**Hoist non-rule content to its proper home:**

- Source-specific anecdote → sidecar in `raw/<kind>/<slug>.md`.
- Mechanism explanation ("why this works") → the relevant `concepts/`
  page.
- Generic war-story without a reusable rule → discard. Not every
  experience earns a page.
</hoist_non_rule_content>

<bound_the_page>
**Bound the page.** Keep atomic procedure pages 30 to 80 lines. Hub pages
that chain atomics stay 30 to 60 lines and link out rather than restating
the underlying rules. Past the bound, hoist worked content per
`<hoist_non_rule_content>` or split into two atomic pages.
</bound_the_page>

</protocol>

<generality_tests>
A procedure page that survives all three tests is a keeper:

- **Strip-the-name test.** Replace every proper noun, path, and date with
  `X`. Read the page back. The rule still reads as a rule.
- **Future-operator test.** A different operator, six months from now, on
  a different task in the same domain, recognizes this trigger and applies
  this action.
- **Reusability test.** The trigger fires more than once. One-off
  circumstances belong on the source sidecar where they happened, not in
  `procedures/`.
</generality_tests>

<update_navigation_for_procedure>
**Update navigation:** add the new procedure page to `index.md` under the
procedures section, alphabetically. Update "Total pages" + "Last updated".
</update_navigation_for_procedure>

<reference>
**Reference:** `references/template_schema.md` carries the page anatomy
(sections, atomic vs. hub split, hoist destinations).
</reference>

</capture_procedure>

<query>
When the user asks a question about the wiki's domain:

1. **Read `index.md`** to identify relevant pages.
2. **For wikis with 100+ pages**, also run a recursive search across all
   `.md` files for key terms, because the index alone may miss relevant content.
3. **Read the relevant pages.**
4. **Synthesize an answer** with citations:
   `Based on [page-a](concepts/page-a.md) and [page-b](entities/page-b.md)…`
5. **File the answer back on the three-page-or-novel-reasoning trigger.**
   Filing is the default action for an answer that draws on three or more
   wiki pages, or that carries cross-page reasoning present on no single
   page. Those are the answers painful to re-derive. An answer restating one
   or two pages is a direct lookup, so it stays in chat. Pick the type by
   entry point: `comparisons/` for X-vs-Y, `summaries/` for topic-organized
   digests, `queries/` for question-organized answers (see `<page_types>`).
   Two provisions keep the trigger deterministic:
   - **File the first synthesis while validation is pending.** An answer the
     user has not yet reacted to gets filed on the same trigger, and its
     page carries `confidence: medium`, a field every page type takes.
     Write `medium` for a first synthesis however many pages it draws on:
     what stays pending is the user's validation, while the `high` that the
     `**Confidence**` bullet in `<write_or_update_pages>` reserves for
     multi-source support speaks to the evidence behind the claims, so the
     two signals answer different questions. A page filed as `query`
     states that same pending status in its "Confidence and caveats"
     section. A later user correction is an ordinary page update on the
     `<write_or_update_pages>` path.
   - **State a concrete reason whenever you skip a trigger-worthy answer.**
     Name that reason in the one-line decision report below.
6. **Record a `query` entry when the query changed files.** A query that
   filed a page or updated existing pages records one entry listing exactly
   those files, folding into the work unit's open entry when one exists. A
   query that answered from what was already there changed nothing, so it
   writes nothing and the in-chat answer is its only trace (see
   `<appending_to_log>`).
7. **Report the filing decision in one line.** Close every query answer with
   one line covering whichever branch happened: filed → name the created
   page's path (for example, `Filed: queries/widget-default-color.md.`);
   skipped → state the trigger's own condition the answer failed to meet:
   that it drew on fewer than three pages and carries no cross-page
   reasoning or synthesis, not just that it was a single-page lookup. A
   worked skip line reads `Not filed: the answer drew on fewer than three
   pages and carries no cross-page reasoning, so it stays in chat.` This
   line stands in place of asking permission before filing: decide on the
   trigger, report the call, and let the user correct it in the next turn,
   the same surface-the-auto-choice shape
   `<adopt_when_user_named_the_path>` uses.
</query>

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

</core_operations>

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
