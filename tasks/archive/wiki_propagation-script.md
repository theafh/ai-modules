---
description: "Add scripts/propagation.py that computes an in-wiki reverse-dependency closure from a changed source or page and its fingerprints, with deterministic tests."
scope: plugins/knowledge_management/skills/wiki/scripts
created: 2026-12-03T15:21:01Z
updated: 2026-12-04T02:39:29Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Compute the propagation closure mechanically

## Goal

The wiki skill ships `scripts/propagation.py`, which takes a changed source or page and a set of quote fingerprints and returns the in-wiki dependent pages with their depth, the edge that found them, and the evidence span. The agent runs it instead of relying on recall, so the closure is a recorded command rather than a mental search.

## Context

The protocol is defined by the closure task in `plugins/knowledge_management/skills/wiki/references/propagation.md`. Its dependency edges are `sources:` frontmatter, inline links, `## Derived from` bullets, verbatim quotes found by a fingerprint, page-summarizes-page links, and `index.md`/`log.md` mentions. The script computes the graph; the agent still reads each dependent in full and diffs it, because only the agent can judge whether a span is stale.

The skill bundles helper scripts at `plugins/knowledge_management/skills/wiki/scripts/` and references them by `scripts/<name>` from its `SKILL.md`. The wiki harness lives at `tests/wiki/`, with its deterministic script scenarios registered in `tests/wiki/layer1/run.sh`, which `tests/wiki/run_all.sh` runs as layer 1 and the repo-wide `tests/run_all.sh` reaches through that `run_all.sh` entrypoint.

## Approach

1. Add `plugins/knowledge_management/skills/wiki/scripts/propagation.py` with this interface:
   - `--wiki DIR` (required), `--source PATH` or `--page PATH` (one required), `--fingerprint TEXT` (repeatable), `--max-depth N` (default 6), `--json`.
   - `--max-depth` bounds expansion: a page reached only at a depth greater than `N` is dropped.
   - `--source` and `--page` are wiki-root-relative.
2. Enumerate candidate pages as every `.md` under the wiki except `raw/`, `_archive/`, `.git`, and the script's own tree. Treat `index.md` and `log.md` as candidates too.
3. Seed depth 1:
   - `sources:` frontmatter names the source path (parse both inline `[a, b]` and block-list forms);
   - the body carries an inline link whose target, resolved from the page's directory to a wiki-root-relative path, equals the source path, or whose target's basename without `.md` equals the source's slug (match the link target, never the display text);
   - a `## Derived from` bullet names the source;
   - the body contains any fingerprint verbatim.
   Exclude the `--page` page itself from its own dependents (depth 0). Under `--page`, the page path stands in for the source path, and `index.md` and `log.md` are matched by the mention rule against the seed page rather than by the inline-link rule, so they are depth-1 dependents with edge `mention`. When a page qualifies under more than one seed condition, emit one line for it using the first matching edge in the order `sources`, `derived-from`, `fingerprint`, `link`, together with that edge's evidence.
4. Expand to a fixed point within the `--max-depth` cap: for each dependent at depth `d`, add pages whose body carries an inline link whose target, resolved from that page's directory to a wiki-root-relative path, equals the dependent's path, or whose target's basename without `.md` equals the dependent's slug, plus `index.md` and `log.md` when a line or entry in them names the dependent's path or slug. A canonical index entry is itself a markdown link, so `index.md` and `log.md` are matched only by this mention rule and never by the generic inline-link rule; their edge is `mention`, not `link`. Assign depth `d+1` and stop expanding a page whose depth would exceed `--max-depth`; keep the lowest depth when a page is reached twice and stop on cycles.
5. Emit one line per dependent: `depth<TAB>path<TAB>edge<TAB>evidence`, sorted by depth then path. The `edge` value is `sources` for an inline or block-list `sources:` entry, `fingerprint` for a matched fingerprint, `link` for an inline link, `derived-from` for a `## Derived from` bullet, and `mention` for an `index.md` line or `log.md` entry. `evidence` is the matched artifact as written in the dependent page: the matching `sources:` entry, the matched fingerprint text verbatim, the link target before resolution, or the matching `## Derived from` bullet or `index.md`/`log.md` line; emit it on one line, replacing any internal tab or newline with a single space. `--json` emits `{"seed": ..., "dependents": [{"depth", "path", "edge", "evidence"}]}` with the same order.
6. Reference the script from the hub's `<evidence_change_propagation>` block and the reference by `scripts/propagation.py`, and add deterministic propagation scenarios to `tests/wiki/layer1/run.sh` (each a scenario function plus its `scenario` registration line), which `tests/wiki/run_all.sh` runs as layer 1.
7. Bump the `wiki` skill and `knowledge_management` plugin versions at commit time under the repo versioning rules.

**Ordering:** step 6 edits the hub's `<evidence_change_propagation>` block and `references/propagation.md`, both created by [the closure task](wiki_propagation-closure.md); run this task after that one ships.

**Out of scope:** semantic stale-artifact judgement, which stays with the agent; writing any wiki file, because the script is read-only; cross-wiki and cross-repo traversal.

## Acceptance

1. `python3 plugins/knowledge_management/skills/wiki/scripts/propagation.py --help` exits 0 and documents `--wiki`, `--source`, `--page`, `--fingerprint`, `--max-depth`, and `--json`.
2. On a fixture wiki with a source at `raw/notes/source.md`, an owner page `concepts/owner.md` citing it in inline `sources:`, a page whose `sources:` is a block list naming the source, a page carrying a `## Derived from` bullet naming it, a page quoting a fingerprint without the path, a summary at `concepts/summary.md` whose body links the owner page with the page-relative target `owner.md` (resolving to `concepts/owner.md`, slug `owner`), an `index.md` line that is a markdown link to `concepts/owner.md` and a `log.md` entry naming the owner page's path, and an unrelated page, `--source raw/notes/source.md --fingerprint "<fixture phrase>"` returns the owner page at depth 1 with edge `sources`, the block-list page at depth 1 with edge `sources`, the derived page at depth 1 with edge `derived-from`, the quoting page at depth 1 with edge `fingerprint`, the summary at depth 2 with edge `link`, and `index.md` and `log.md` at depth 2 with edge `mention`, and does not return the unrelated page. The owner page's `evidence` is `raw/notes/source.md` and the quoting page's `evidence` is `<fixture phrase>` verbatim.
3. `--json` returns the same set with `depth`, `path`, `edge`, and `evidence`, in the same order.
4. `--page concepts/owner.md` returns the summary as its dependent and does not return the owner page itself.
5. A cycle between two pages terminates and reports each page once at its lowest depth.
6. `bash tests/wiki/run_all.sh` exits 0 and `tests/wiki/results/layer1.log` records `PASS` for each layer-1 scenario whose function invokes `scripts/propagation.py`.
7. `make lint` passes clean.
8. The hub's `<evidence_change_propagation>` block and `references/propagation.md` each name `scripts/propagation.py`.
9. On a fixture chain of three dependent pages (`a` at depth 1, `b` at depth 2, `c` at depth 3), `--max-depth 2` returns `a` and `b` and omits `c`.
10. On the fixture wiki from item 2, extended with a page `concepts/dual.md` that both lists `raw/notes/source.md` in inline `sources:` and links `../raw/notes/source.md` inline in its body, the run returns `concepts/dual.md` once at depth 1 with edge `sources` and evidence `raw/notes/source.md`.
11. On the item 2 fixture wiki, `--page concepts/owner.md` returns `index.md` and `log.md` at depth 1 with edge `mention`, and neither returns with edge `link`.
