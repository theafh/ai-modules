#!/usr/bin/env python3
"""propagation.py — compute the evidence-change propagation closure.

Given a changed source or page and the quote fingerprints of the changed
passages, walk the wiki's dependency edges and print every dependent page with
the depth that found it, the edge type, and the evidence span as written in
that page. The agent reads each dependent in full and diffs it; this script
only computes the graph, because whether a span is stale is a judgement no
script can make.

Usage:
    python3 propagation.py --wiki DIR --source PATH [--fingerprint TEXT ...]
    python3 propagation.py --wiki DIR --page PATH [--fingerprint TEXT ...]

``--source`` and ``--page`` are wiki-root-relative. ``--source`` seeds from a
changed source file (a ``raw/`` sidecar or a declared-root source); ``--page``
seeds from a changed page and also matches ``index.md`` / ``log.md`` entries
that name it.

Edges, in the order a page is attributed when several match:

    sources       a ``sources:`` frontmatter entry naming the seed
    derived-from  a ``## Derived from`` bullet naming the seed
    fingerprint   a verbatim occurrence of a ``--fingerprint`` passage
    link          an inline markdown link whose target resolves to the seed
    mention       an ``index.md`` line or ``log.md`` entry naming a dependent.
                  For ``log.md`` the work unit's open entry (the newest
                  ``## [`` heading absent from the last commit) is preferred,
                  newest open entry first; when the wiki is outside git or no
                  commit contains ``log.md`` every entry counts as open. When
                  no open entry names the seed, the first settled matching line
                  is reported so a settled mention is still ``not-stale``
                  evidence.

Output is one tab-separated line per dependent, sorted by depth then path:

    depth<TAB>path<TAB>edge<TAB>evidence

``--json`` emits the same data as an object with ``seed`` and ``dependents``.

Exit codes:
    0  closure computed and the frontier is empty
    2  usage error (missing or conflicting arguments, missing wiki)
    3  closure truncated at ``--max-depth`` with a non-empty frontier, so more
       dependents may remain unvisited
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from collections import deque
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

# Reuse the linter's frontmatter, link, and git-root parsers so this script
# reads pages and resolves the repository exactly the way the rest of the wiki
# toolchain does.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from lint import (  # noqa: E402
    _git_repo_root,
    extract_md_links,
    parse_frontmatter,
    strip_code,
    strip_fenced_blocks,
)

DEFAULT_MAX_DEPTH = 6
EXCLUDED_ROOTS = frozenset({"raw", "_archive"})
NAVIGATION_FILES = frozenset({"index.md", "log.md"})
DERIVED_HEADING_RE = re.compile(r"^##\s+Derived from\s*$")
BULLET_RE = re.compile(r"^\s*[-*+]\s+(.*\S)\s*$")
HEADING_RE = re.compile(r"^#{1,6}\s+")

SCRIPT_DIR = Path(__file__).resolve().parent


@dataclass(frozen=True)
class Dependent:
    """One page reached by the closure, with the edge that found it."""

    depth: int
    path: str
    edge: str
    evidence: str


@dataclass
class Page:
    """A candidate page read once: its wiki-relative path, body, and sources."""

    path: str
    abs_path: Path
    body: str
    sources: tuple[str, ...]

    @property
    def slug(self) -> str:
        return PurePosixPath(self.path).stem


def normalize_rel(path: str) -> str:
    """Normalize a wiki-root-relative path for comparison."""
    path = path.replace("\\", "/").strip()
    while path.startswith("./"):
        path = path[2:]
    return path


def one_line(text: str) -> str:
    """Replace internal tabs and newlines so an evidence span stays on one line."""
    return text.replace("\t", " ").replace("\r", " ").replace("\n", " ").strip()


def names_token(text: str, token: str) -> bool:
    """True when ``token`` appears in ``text`` as a whole slug, not a fragment."""
    if not token:
        return False
    pattern = rf"(?<![\w-]){re.escape(token)}(?![\w-])"
    return re.search(pattern, text) is not None


def iter_candidates(wiki: Path) -> list[Path]:
    """Every page the closure may visit.

    Walks all markdown under the wiki except ``raw/``, ``_archive/``, hidden
    directories (``.git`` included), and this script's own tree when the skill
    is checked out inside the wiki.
    """
    wiki = wiki.resolve()
    skip_script = SCRIPT_DIR == wiki or wiki in SCRIPT_DIR.parents
    pages: list[Path] = []
    for path in sorted(wiki.rglob("*.md")):
        rel = path.relative_to(wiki)
        parts = rel.parts
        if parts[0] in EXCLUDED_ROOTS:
            continue
        if any(part.startswith(".") for part in parts):
            continue
        if skip_script:
            try:
                path.relative_to(SCRIPT_DIR)
            except ValueError:
                pass
            else:
                continue
        pages.append(path)
    return pages


def load_pages(wiki: Path) -> dict[str, Page]:
    """Read every candidate page into a wiki-relative path -> Page map."""
    wiki = wiki.resolve()
    pages: dict[str, Page] = {}
    for abs_path in iter_candidates(wiki):
        text = abs_path.read_text(encoding="utf-8", errors="replace")
        frontmatter, body = parse_frontmatter(text)
        raw_sources = (frontmatter or {}).get("sources", "")
        if isinstance(raw_sources, str):
            sources = (raw_sources,) if raw_sources else ()
        else:
            sources = tuple(str(item) for item in raw_sources)
        rel = abs_path.relative_to(wiki).as_posix()
        pages[rel] = Page(rel, abs_path, body, sources)
    return pages


def derived_bullets(body: str) -> list[str]:
    """Return the bullet lines inside a ``## Derived from`` section."""
    bullets: list[str] = []
    in_section = False
    for line in body.splitlines():
        if DERIVED_HEADING_RE.match(line):
            in_section = True
            continue
        if in_section and HEADING_RE.match(line):
            break
        if in_section:
            if BULLET_RE.match(line):
                bullets.append(line.strip())
    return bullets


def page_links(page: Page, wiki: Path) -> list[tuple[str, str]]:
    """Yield ``(resolved wiki-relative target, raw target)`` for inline links."""
    links: list[tuple[str, str]] = []
    for resolved, _text, raw_target in extract_md_links(
        strip_code(page.body), page.abs_path
    ):
        try:
            rel = resolved.relative_to(wiki)
        except ValueError:
            continue
        links.append((rel.as_posix(), raw_target))
    return links


def _line_names_seed(line: str, seed_path: str, seed_slug: str) -> bool:
    """True when a line names the seed by path or by whole slug."""
    if seed_path and seed_path in line:
        return True
    return names_token(line, seed_slug)


def _committed_log_text(wiki: Path, rel_path: str) -> str | None:
    """Return ``rel_path``'s contents in the last commit, or None.

    None means no commit contains the file — it is untracked or absent from
    ``HEAD``, ``HEAD`` does not exist yet, or the wiki sits inside no git
    repository. In every such case the caller treats every log entry as open.
    """
    repo_root = _git_repo_root(wiki)
    if repo_root is None:
        return None
    try:
        target = (wiki / rel_path).resolve().relative_to(repo_root).as_posix()
    except ValueError:
        return None
    try:
        result = subprocess.run(
            ["git", "-C", str(repo_root), "show", f"HEAD:{target}"],
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError:
        return None
    if result.returncode != 0:
        return None
    return result.stdout


def _log_entries(lines: list[str]) -> list[tuple[str, list[str]]]:
    """Split log lines into ``(heading, entry_lines)`` per ``## [`` heading."""
    entries: list[tuple[str, list[str]]] = []
    heading: str | None = None
    entry_lines: list[str] = []
    for line in lines:
        if line.startswith("## ["):
            if heading is not None:
                entries.append((heading, entry_lines))
            heading = line
            entry_lines = [line]
        elif heading is not None:
            entry_lines.append(line)
    if heading is not None:
        entries.append((heading, entry_lines))
    return entries


def _open_log_mention(
    seed_path: str,
    seed_slug: str,
    lines: list[str],
    wiki: Path,
    page: Page,
) -> str | None:
    """Return the first matching line in the newest open log entry naming seed.

    An open entry is a ``## [`` heading absent from the last commit, which is
    the script's documented approximation of ``<appending_to_log>``'s
    work-unit subject match. When the wiki is outside git or no commit
    contains ``log.md``, every entry counts as open. Open entries are searched
    newest-first; the newest one that names the seed wins.
    """
    entries = _log_entries(lines)
    if not entries:
        return None
    committed = _committed_log_text(wiki, page.path)
    if committed is None:
        open_entries = entries
    else:
        settled_headings = {
            line for line in committed.splitlines() if line.startswith("## [")
        }
        open_entries = [
            entry for entry in entries if entry[0] not in settled_headings
        ]
    for _heading, entry_lines in reversed(open_entries):
        for line in entry_lines:
            if _line_names_seed(line, seed_path, seed_slug):
                return line.strip()
    return None


def mentions(
    seed_path: str,
    seed_slug: str,
    page: Page,
    wiki: Path,
) -> str | None:
    """Return the line in ``index.md`` / ``log.md`` naming the seed.

    ``index.md`` keeps the first matching line in file order. ``log.md``
    prefers the newest open work-unit entry naming the seed and falls back to
    the first matching line (a settled mention) when no open entry names it.
    """
    lines = strip_fenced_blocks(page.body).splitlines()
    if page.path == "log.md":
        match = _open_log_mention(seed_path, seed_slug, lines, wiki, page)
        if match is not None:
            return match
    for line in lines:
        if _line_names_seed(line, seed_path, seed_slug):
            return line.strip()
    return None


def source_matches(entry: str, seed_path: str) -> bool:
    """True when a ``sources:`` entry names the seed path."""
    return normalize_rel(entry) == seed_path


def derived_matches(bullet: str, seed_path: str, seed_slug: str) -> bool:
    """True when a ``## Derived from`` bullet names the seed."""
    if seed_path and seed_path in bullet:
        return True
    basename = PurePosixPath(seed_path).name
    if basename and basename in bullet:
        return True
    return names_token(bullet, seed_slug)


def seed_edge(
    page: Page,
    wiki: Path,
    seed_path: str,
    seed_slug: str,
    fingerprints: list[str],
) -> tuple[str, str] | None:
    """Return the first seed edge for ``page`` in canonical edge order."""
    if page.path in NAVIGATION_FILES:
        line = mentions(seed_path, seed_slug, page, wiki)
        return ("mention", line) if line is not None else None

    # Fenced examples are documentation, not live edges; drop them before the
    # derived, fingerprint, and mention scans read the body. Inline code stays,
    # because a page may cite a path as inline code on a live line.
    fenced_free = strip_fenced_blocks(page.body)

    for entry in page.sources:
        if source_matches(entry, seed_path):
            return ("sources", entry)

    for bullet in derived_bullets(fenced_free):
        if derived_matches(bullet, seed_path, seed_slug):
            return ("derived-from", bullet)

    for fingerprint in fingerprints:
        if fingerprint and fingerprint in fenced_free:
            return ("fingerprint", fingerprint)

    # A declared-root link resolves outside the wiki, so compare it against the
    # seed's resolved absolute path here, before page_links drops it at the
    # wiki-relative guard. Only the seed edge may match an out-of-wiki target;
    # link_edge stays wiki-relative so expansion cannot match one by basename.
    seed_abs = (wiki / seed_path).resolve()
    for resolved, _text, raw_target in extract_md_links(
        strip_code(page.body), page.abs_path
    ):
        if resolved == seed_abs:
            return ("link", raw_target)

    # Match on the resolved path alone. A same-basename target that resolves
    # elsewhere is a different page, so the basename is never a match.
    for resolved, raw_target in page_links(page, wiki):
        if resolved == seed_path:
            return ("link", raw_target)
    return None


def link_edge(page: Page, wiki: Path, target: Dependent) -> tuple[str, str] | None:
    """Return the expansion edge from ``page`` to ``target``, if any."""
    if page.path in NAVIGATION_FILES:
        line = mentions(target.path, target_slug(target.path), page, wiki)
        return ("mention", line) if line is not None else None

    # Match on the resolved path alone, so expansion never follows a link to a
    # same-basename page that resolves somewhere else.
    for resolved, raw_target in page_links(page, wiki):
        if resolved == target.path:
            return ("link", raw_target)
    return None


def target_slug(path: str) -> str:
    return PurePosixPath(path).stem


def _expand_closure(
    wiki: Path,
    seed_path: str,
    seed_slug: str,
    fingerprints: list[str],
    max_depth: int,
) -> tuple[list[Dependent], bool]:
    """Seed depth 1, then expand breadth-first to the depth cap.

    Returns the dependents and whether the frontier was still non-empty when
    expansion stopped, which means the depth cap truncated the closure.
    """
    wiki = wiki.resolve()
    pages = load_pages(wiki)

    found: dict[str, Dependent] = {}
    frontier: list[Dependent] = []
    for rel in sorted(pages):
        if rel == seed_path:
            continue
        page = pages[rel]
        edge = seed_edge(page, wiki, seed_path, seed_slug, fingerprints)
        if edge is None:
            continue
        dependent = Dependent(1, rel, edge[0], one_line(edge[1]))
        found[rel] = dependent
        frontier.append(dependent)

    depth = 1
    while frontier and depth < max_depth:
        next_frontier: list[Dependent] = []
        for target in sorted(frontier, key=lambda item: item.path):
            for rel in sorted(pages):
                if rel == seed_path or rel in found:
                    continue
                page = pages[rel]
                edge = link_edge(page, wiki, target)
                if edge is None:
                    continue
                dependent = Dependent(depth + 1, rel, edge[0], one_line(edge[1]))
                found[rel] = dependent
                next_frontier.append(dependent)
        depth += 1
        frontier = next_frontier

    return sorted(found.values(), key=lambda item: (item.depth, item.path)), bool(frontier)


def compute_closure(
    wiki: Path,
    seed_path: str,
    seed_slug: str,
    fingerprints: list[str],
    max_depth: int,
) -> list[Dependent]:
    """Return the closure dependents, ignoring whether the cap truncated it."""
    dependents, _truncated = _expand_closure(
        wiki, seed_path, seed_slug, fingerprints, max_depth
    )
    return dependents


def render_text(dependents: list[Dependent]) -> str:
    lines = [
        f"{item.depth}\t{item.path}\t{item.edge}\t{item.evidence}"
        for item in dependents
    ]
    return "\n".join(lines)


def render_json(seed_path: str, dependents: list[Dependent]) -> str:
    payload = {
        "seed": seed_path,
        "dependents": [
            {
                "depth": item.depth,
                "path": item.path,
                "edge": item.edge,
                "evidence": item.evidence,
            }
            for item in dependents
        ],
    }
    return json.dumps(payload, indent=2)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Compute the wiki evidence-change propagation closure: the pages "
            "that depend on a changed source or page, their depth, the edge "
            "that found them, and the evidence span. A log.md mention prefers "
            "the newest open entry (a `## [` heading absent from the last "
            "commit) and falls back to the first settled mention when no open "
            "entry names the seed."
        )
    )
    parser.add_argument(
        "--wiki",
        required=True,
        metavar="DIR",
        help="wiki root directory (required)",
    )
    seed = parser.add_mutually_exclusive_group(required=True)
    seed.add_argument(
        "--source",
        metavar="PATH",
        help="wiki-root-relative path of the changed source",
    )
    seed.add_argument(
        "--page",
        metavar="PATH",
        help="wiki-root-relative path of the changed page",
    )
    parser.add_argument(
        "--fingerprint",
        action="append",
        default=[],
        metavar="TEXT",
        help="verbatim passage of the change; repeat for several passages",
    )
    parser.add_argument(
        "--max-depth",
        type=int,
        default=DEFAULT_MAX_DEPTH,
        metavar="N",
        help=f"stop expanding beyond depth N (default {DEFAULT_MAX_DEPTH})",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="emit JSON instead of tab-separated lines",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    wiki = Path(args.wiki).expanduser()
    if not wiki.is_dir():
        print(f"propagation.py: wiki not found: {wiki}", file=sys.stderr)
        return 2
    if args.max_depth < 1:
        print("propagation.py: --max-depth must be at least 1", file=sys.stderr)
        return 2

    seed_path = normalize_rel(args.source or args.page)
    seed_slug = PurePosixPath(seed_path).stem
    dependents, truncated = _expand_closure(
        wiki, seed_path, seed_slug, args.fingerprint, args.max_depth
    )

    if args.json:
        print(render_json(seed_path, dependents))
    else:
        text = render_text(dependents)
        if text:
            print(text)
    return 3 if truncated else 0


if __name__ == "__main__":
    sys.exit(main())
