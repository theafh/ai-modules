---
description: "Add scripts/propagation.py that computes an in-wiki reverse-dependency closure from a changed source or page and its fingerprints, with deterministic tests."
scope: plugins/knowledge_management/skills/wiki/scripts
created: 2026-12-03T15:21:01Z
updated: 2026-12-03T15:21:01Z
status: open
reported-by: Andreas Hoffmann
---

# Compute the propagation closure mechanically

## Goal

The wiki skill ships `scripts/propagation.py`, which takes a changed source or page and a set of quote fingerprints and returns the in-wiki dependent pages with their depth, the edge that found them, and the evidence span. The agent runs it instead of relying on recall, so the closure is a recorded command rather than a mental search.

## Context

The protocol is defined by [the closure task](wiki_propagation-closure.md) in `plugins/knowledge_management/skills/wiki/references/propagation.md`. Its dependency edges are `sources:` frontmatter, inline links, `## Derived from` bullets, verbatim quotes found by a fingerprint, page-summarizes-page links, and `index.md`/`log.md` mentions. The script computes the graph; the agent still reads each dependent in full and diffs it, because only the agent can judge whether a span is stale.

The skill bundles helper scripts at `plugins/knowledge_management/skills/wiki/scripts/` and references them by `scripts/<name>` from its `SKILL.md`. The wiki harness lives at `tests/wiki/`, with script tests in `tests/wiki/script_tests/`.

## Approach

1. Add `plugins/knowledge_management/skills/wiki/scripts/propagation.py` with this interface:
   - `--wiki DIR` (required), `--source PATH` or `--page PATH` (one required), `--fingerprint TEXT` (repeatable), `--max-depth N` (default 6), `--json`.
   - `--source` and `--page` are wiki-root-relative.
2. Enumerate candidate pages as every `.md` under the wiki except `raw/`, `_archive/`, `.git`, and the script's own tree. Treat `index.md` and `log.md` as candidates too.
3. Seed depth 1:
   - `sources:` frontmatter names the source path (parse both inline `[a, b]` and block-list forms);
   - the body carries an inline link to the source path or its slug;
   - a `## Derived from` bullet names the source;
   - the body contains any fingerprint verbatim.
   Exclude the `--page` page itself from its own dependents (depth 0).
4. Expand to a fixed point: for each dependent at depth `d`, add pages whose body links to that dependent's wiki-root-relative path or slug, plus `index.md` and `log.md` when they name it. Assign depth `d+1`; keep the lowest depth when a page is reached twice and stop on cycles.
5. Emit one line per dependent: `depth<TAB>path<TAB>edge<TAB>evidence`, sorted by depth then path. `--json` emits `{"seed": ..., "dependents": [{"depth", "path", "edge", "evidence"}]}` with the same order.
6. Reference the script from the hub's `<evidence_change_propagation>` block and the reference by `scripts/propagation.py`, and add a deterministic test at `tests/wiki/script_tests/test_propagation.py` that registers in the wiki harness's run entrypoint.
7. Bump the `wiki` skill and `knowledge_management` plugin versions at commit time under the repo versioning rules.

**Out of scope:** semantic stale-artifact judgement, which stays with the agent; writing any wiki file, because the script is read-only; cross-wiki and cross-repo traversal.

## Acceptance

1. `python3 plugins/knowledge_management/skills/wiki/scripts/propagation.py --help` exits 0 and documents `--wiki`, `--source`, `--page`, `--fingerprint`, `--max-depth`, and `--json`.
2. On a fixture wiki with a source at `raw/notes/source.md`, an owner page citing it in `sources:`, a page quoting a fingerprint without the path, a summary linking the owner page, and an unrelated page, `--source raw/notes/source.md --fingerprint "<fixture phrase>"` returns the owner page at depth 1 with edge `sources`, the quoting page at depth 1 with edge `fingerprint`, and the summary at depth 2 with edge `link`, and does not return the unrelated page.
3. `--json` returns the same set with `depth`, `path`, `edge`, and `evidence`, in the same order.
4. `--page concepts/owner.md` returns the summary as its dependent and does not return the owner page itself.
5. A cycle between two pages terminates and reports each page once at its lowest depth.
6. The test at `tests/wiki/script_tests/test_propagation.py` passes in the wiki harness's run entrypoint.
7. `make lint` passes clean.
