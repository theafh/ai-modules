#!/usr/bin/env python3
"""Detect literal AI writing tells in a Markdown draft.

The literal layer ports the term and format-pattern tables from the
ai_slop_detector extension's content.js at commit df0332d. Each pattern keeps
the source regex and applies the documented JavaScript-to-Python translations
at compile time. The script scans prose only, resolves overlaps the way the
source does, scores weighted density over the prose, and emits the JSON
findings, replacement list, and score block the slop_catch skill reports.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

# Explicit JavaScript \s whitespace members. Python's \s omits U+FEFF and
# differs on Unicode whitespace, while re.ASCII would drop the Unicode spaces
# the source accepts. The same members are used inside source character classes.
JS_WHITESPACE_MEMBERS = (
    r" \t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
)

BOUNDARY_LEFT = r"(?<![A-Za-z0-9_])"
BOUNDARY_RIGHT = r"(?![A-Za-z0-9_])"
BOUNDARY_MIDDLE = r"(?<![A-Za-z0-9_])(?![A-Za-z0-9_])"

COMPILE_FLAGS = re.IGNORECASE | re.ASCII

TIER_WEIGHTS = {"strong": 5, "moderate": 1, "weak": 0}
BAND_RANKS = {"clean": 0, "watch": 1, "heavy": 2}
WATCH_BOUNDARY = 3.0
HEAVY_BOUNDARY = 8.0
WORD_FLOOR = 250
SENTINEL = "\x00"


def translate_js_regex(source: str) -> str:
    """Translate one JavaScript regex source into its Python equivalent."""
    translated: list[str] = []
    in_class = False
    index = 0
    length = len(source)
    while index < length:
        char = source[index]
        if char == "\\" and index + 1 < length:
            nxt = source[index + 1]
            if nxt == "s":
                if in_class:
                    translated.append(JS_WHITESPACE_MEMBERS)
                else:
                    translated.append(f"[{JS_WHITESPACE_MEMBERS}]")
                index += 2
                continue
            if nxt == "b":
                if index == 0:
                    translated.append(BOUNDARY_LEFT)
                elif index + 2 == length:
                    translated.append(BOUNDARY_RIGHT)
                else:
                    translated.append(BOUNDARY_MIDDLE)
                index += 2
                continue
            if nxt == "u":
                translated.append(source[index : index + 6])
                index += 6
                continue
            translated.append(source[index : index + 2])
            index += 2
            continue
        if char == "[":
            in_class = True
        elif char == "]" and in_class:
            in_class = False
        translated.append(char)
        index += 1
    return "".join(translated)


VOCABULARY_DATA: list[tuple[str, str, str, str]] = [
    ("vocab-crucial", r"\b(?:crucial|crucially)\b", "important", "crucial"),
    (
        "vocab-consequently",
        r"\b(?:consequently|consequential|consequentially)\b",
        "so",
        "consequently",
    ),
    ("vocab-cadence", r"\bcadence\b", "rhythm", "cadence"),
    ("vocab-delve", r"\b(?:delve|delves|delving)\b", "dig into", "delve"),
    (
        "vocab-elucidate",
        r"\b(?:elucidate|elucidates|elucidated|elucidating|elucidation)\b",
        "explain",
        "elucidate",
    ),
    (
        "vocab-elevate",
        r"\b(?:elevate|elevates|elevating)\b",
        "raise",
        "elevate",
    ),
    (
        "vocab-embrace",
        r"\b(?:embrace|embraces|embraced|embracing)\b",
        "adopt",
        "embrace",
    ),
    ("vocab-scaffold", r"\bscaffold(?:ed|s|ing)?\b", "support", "scaffold"),
    (
        "vocab-intricate",
        r"\b(?:intricate|intricately|intricacies)\b",
        "detailed",
        "intricate",
    ),
    (
        "vocab-indispensable",
        r"\b(?:indispensable|indispensably)\b",
        "essential",
        "indispensable",
    ),
    (
        "vocab-seamless",
        r"\b(?:seamless|seamlessly|seamlessness)\b",
        "smooth",
        "seamless",
    ),
    (
        "vocab-holistic",
        r"\b(?:holistic|holistically)\b",
        "complete",
        "holistic",
    ),
    ("vocab-myriad", r"\b(?:myriad|myriads)\b", "many", "myriad"),
    (
        "vocab-foster",
        r"\b(?:foster|fostering|fosters|fostered)\b",
        "encourage",
        "foster",
    ),
    (
        "vocab-facilitate",
        r"\b(?:facilitate|facilitates|facilitated|facilitating|facilitation)\b",
        "help",
        "facilitate",
    ),
    ("vocab-plethora", r"\bplethora\b", "many", "plethora"),
    ("vocab-realm", r"\brealm\b", "area", "realm"),
    (
        "vocab-revolutionize",
        r"\b(?:revolutionize|revolutionizes|revolutionized|revolutionizing)\b",
        "transform",
        "revolutionize",
    ),
    (
        "vocab-embark",
        r"\b(?:embark|embarks|embarked|embarking)\b",
        "start",
        "embark",
    ),
    (
        "vocab-epistemic",
        r"\b(?:epistemic|epistemically|epistemological|epistemology|"
        r"epistemologists|epistemologist)\b",
        "about knowledge",
        "epistemic",
    ),
    (
        "vocab-tapestry",
        r"\b(?:tapestry|tapestries)\b",
        "mix",
        "tapestry",
    ),
    (
        "vocab-pivot",
        r"\b(?:pivot|pivots|pivoted|pivoting|pivotal|pivotally)\b",
        "shift",
        "pivot",
    ),
    (
        "vocab-streamline",
        r"\b(?:streamline|streamlines|streamlined|streamlining)\b",
        "simplify",
        "streamline",
    ),
    ("vocab-subsequently", r"\bsubsequently\b", "later", "subsequently"),
    (
        "vocab-unwavering",
        r"\b(?:unwavering|unwaveringly)\b",
        "steady",
        "unwavering",
    ),
    (
        "vocab-unleash",
        r"\b(?:unleash|unleashes|unleashed|unleashing)\b",
        "release",
        "unleash",
    ),
    (
        "vocab-ephemeral",
        r"\b(?:ephemeral|ephemerally|ephemerality)\b",
        "short-lived",
        "ephemeral",
    ),
    ("vocab-forefront", r"\bforefront\b", "front", "forefront"),
    (
        "vocab-harness",
        r"\b(?:harness|harnessed|harnessing|harnesses)\b",
        "use",
        "harness",
    ),
    (
        "vocab-leverage",
        r"\b(?:leverage|leveraged|leveraging|leverages)\b",
        "use",
        "leverage",
    ),
    ("vocab-nuanced", r"\bnuanced\b", "subtle", "nuanced"),
    (
        "vocab-supercharge",
        r"\bsupercharg(?:e|ed|ing|es)\b",
        "boost",
        "supercharge",
    ),
    (
        "vocab-underpinning",
        r"\b(?:underpinning|underpin|underpins|underpinned)\b",
        "basis",
        "underpinning",
    ),
    (
        "vocab-unlock",
        r"\b(?:unlock|unlocks|unlocked|unlocking)\b",
        "enable",
        "unlock",
    ),
    (
        "vocab-unprecedented",
        r"\b(?:unprecedented|unprecedently|unprecedentedly)\b",
        "new",
        "unprecedented",
    ),
]

PHRASE_DATA: list[tuple[str, str, str, str]] = [
    (
        "phrase-it-is-important-to-note-that",
        r"\bit\s+is\s+important\s+to\s+note\s+that\b",
        "State the point directly and drop the announcement.",
        "moderate",
    ),
    (
        "phrase-faces-numerous-challenges",
        r"\bfaces\s+numerous\s+challenges\b",
        "Name the specific challenges and who faces them.",
        "moderate",
    ),
    (
        "phrase-serves-as-a-powerful",
        r"\bserves\s+as\s+a\s+powerful\b",
        "Say what the thing does and why it is strong, with the specific.",
        "moderate",
    ),
    (
        "phrase-providing-valuable-insights-into",
        r"\bproviding\s+valuable\s+insights\s+into\b",
        "Name the insight and what it reveals.",
        "moderate",
    ),
    (
        "phrase-one-might-argue-that",
        r"\bone\s+might\s+argue\s+that\b",
        "Make the argument in your own voice and attribute the view if it matters.",
        "moderate",
    ),
    (
        "phrase-it-should-be-mentioned-that",
        r"\bit\s+should\s+be\s+mentioned\s+that\b",
        "Say the thing directly without the preamble.",
        "moderate",
    ),
    (
        "phrase-in-todays-fast-paced-world",
        r"\bin\s+today[''\u2019\u2018]?s\s+fast"
        r"[\s\u002D\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFE63\uFF0D]*"
        r"paced\s+world\b",
        "State the current condition specifically instead of the stock setting.",
        "moderate",
    ),
    (
        "phrase-as-an-ai-language-model",
        r"\bas\s+an\s+ai\s+language\s+model\b",
        "Remove the boilerplate disclaimer and answer as the writer.",
        "strong",
    ),
    (
        "phrase-i-do-not-have-personal-data",
        r"\bi\s+do\s+not\s+have\s+personal\s+data\b",
        "State what the draft can and cannot cover without the refusal.",
        "strong",
    ),
    (
        "phrase-unfortunately-i-do-not-have-enough",
        r"\bunfortunately[\s,;]*i\s+do\s+not\s+have\s+enough\b",
        "Say what is missing and what would supply it.",
        "strong",
    ),
    (
        "phrase-im-sorry-but-im-not-able-to",
        r"\bi[''\u2019\u2018]?m\s+sorry[\s,;]*but\s+"
        r"i[''\u2019\u2018]?m\s+not\s+able\s+to\b",
        "State the limit plainly and offer what is possible.",
        "strong",
    ),
    (
        "phrase-it-might-be-the-case",
        r"\bit\s+might\s+be\s+the\s+case\b",
        "Commit to the claim or mark the real uncertainty once.",
        "moderate",
    ),
    (
        "phrase-one-could-argue",
        r"\bone\s+could\s+argue\b",
        "Make the argument directly and name who argues it if relevant.",
        "moderate",
    ),
    (
        "phrase-plays-a-crucial-role",
        r"\bplays\s+a\s+crucial\s+role\b",
        "Say what the thing does and why it matters, with the specific.",
        "moderate",
    ),
    (
        "phrase-navigate-the-landscape",
        r"\bnavigate\s+the\s+landscape\b",
        "Name the concrete situation and the move through it.",
        "moderate",
    ),
    (
        "phrase-navigating-the-challenges",
        r"\bnavigating\s+the\s+challenges\b",
        "Name the challenges and the response.",
        "moderate",
    ),
    (
        "phrase-it-is-worth-noting",
        r"\bit\s+is\s+worth\s+noting\b",
        "State the point directly without the signpost.",
        "moderate",
    ),
    (
        "phrase-plays-a-significant-role",
        r"\bplays\s+a\s+significant\s+role\b",
        "Say what the thing does and how much, with the specific.",
        "moderate",
    ),
    (
        "phrase-serves-a-critical-role",
        r"\bserves\s+a\s+critical\s+role\b",
        "Say what the thing does and why it is critical, with the specific.",
        "moderate",
    ),
    (
        "phrase-some-might-argue",
        r"\bsome\s+might\s+argue\b",
        "State the argument and attribute it if it matters.",
        "moderate",
    ),
    (
        "phrase-stands-as-a-testament",
        r"\bstands\s+as\s+a\s+testament\b",
        "Describe what the thing shows, plainly.",
        "moderate",
    ),
    (
        "phrase-in-todays-rapidly-evolving-world",
        r"\bin\s+today[''\u2019\u2018]?s\s+rapidly\s+evolving\s+world\b",
        "Name what is changing and for whom instead of the stock setting.",
        "moderate",
    ),
    (
        "phrase-in-a-fast-paced-world",
        r"\bin\s+a\s+fast"
        r"[\s\u002D\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFE63\uFF0D]*"
        r"paced\s+world\b",
        "State the current condition specifically instead of the stock setting.",
        "moderate",
    ),
    (
        "phrase-delivering-actionable-insights",
        r"\bdelivering\s+actionable\s+insights\b",
        "Name the insight and the action it supports.",
        "moderate",
    ),
    (
        "phrase-pave-the-way-for",
        r"\bpave\s+the\s+way\s+for\b",
        "Say what enables what.",
        "moderate",
    ),
    (
        "phrase-lay-the-foundation-for",
        r"\blay\s+the\s+foundation\s+for\b",
        "Say what the first step makes possible.",
        "moderate",
    ),
    (
        "phrase-ever-evolving",
        r"\bever"
        r"[\s\u002D\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFE63\uFF0D]*"
        r"evolving\b",
        "Describe what changes and how.",
        "moderate",
    ),
    (
        "phrase-navigate-the-complexities",
        r"\bnavigate\s+the\s+complexities\b",
        "Name the complications and the response.",
        "moderate",
    ),
    (
        "phrase-in-todays-competitive-business-environment",
        r"\bin[\s,;]+today[''\u2019\u2018]?s[\s,;]+competitive[\s,;]+"
        r"business[\s,;]+environment\b",
        "Name the market condition and who it affects.",
        "moderate",
    ),
    (
        "phrase-as-the-digital-landscape-continues-to-evolve",
        r"\bas[\s,;]+the[\s,;]+digital[\s,;]+landscape[\s,;]+continues"
        r"[\s,;]+to[\s,;]+evolve\b",
        "Name the specific change and its consequence.",
        "moderate",
    ),
    (
        "phrase-with-the-rise-of-ai",
        r"\bwith[\s,;]+the[\s,;]+rise[\s,;]+of[\s,;]+"
        r"(?:(?:artificial[\s,;]+intelligence)|AI)\b",
        "Name the technology and the change it brings directly.",
        "moderate",
    ),
    (
        "phrase-i-hope-this-message-finds-you-well",
        r"\bi[\s,;]+hope[\s,;]+this[\s,;]+message[\s,;]+finds[\s,;]+"
        r"you[\s,;]+well\b",
        "Open with the actual message or request.",
        "strong",
    ),
]

FORMAT_SOURCE_PATTERNS: list[tuple[str, str, str, str]] = [
    (
        "unusualDashes",
        r"[\u2013\u2014\u2053\u301C]",
        "weak",
        "replace with an ASCII hyphen",
    ),
    (
        "unusualQuotes",
        r"[\u2018\u2019\u201C\u201D]",
        "weak",
        "replace with a plain ASCII quote",
    ),
    (
        "unusualSpaces",
        r"[\u2000-\u200A\u202F\u205F\u3000]",
        "weak",
        "substitute a normal space; keep U+2003, U+2007, and U+3000",
    ),
    (
        "specialDashes",
        r"[\u2010\u2011\u2012\u2015]",
        "weak",
        "replace with an ASCII hyphen",
    ),
    (
        "invisibleChars",
        r"[\u200B-\u200D\uFEFF]",
        "strong",
        "delete",
    ),
    (
        "suspiciousBackticks",
        r"`[^`\n]{15,}`",
        "weak",
        "strip the two plain backticks and keep the enclosed text",
    ),
    (
        "exoticBackticks",
        r"[\u02CB\u02C8\u2035\u2032\u2033\u2034]",
        "weak",
        "replace with a plain ASCII backtick",
    ),
    (
        "exoticPunctuation",
        r"[\u2026\u2022\u2023\u2043\u204C\u204D]",
        "weak",
        "replace with plain ASCII punctuation (... or -)",
    ),
]

# Per-codepoint names, normalization actions, and replacement guidance from the
# inventory's Character names and normalization actions table.
CHARACTER_DATA: dict[str, dict[int, tuple[str, str, str]]] = {
    "invisibleChars": {
        0x200B: ("Zero-width space", "delete", "delete"),
        0x200C: ("Zero-width non-joiner", "delete", "delete"),
        0x200D: ("Zero-width joiner", "delete", "delete"),
        0xFEFF: ("Byte order mark", "delete", "delete"),
    },
    "unusualSpaces": {
        0x2000: ("En quad", "substitute a normal space", " "),
        0x2001: ("Em quad", "substitute a normal space", " "),
        0x2002: ("En space", "substitute a normal space", " "),
        0x2003: ("Em space", "keep", "keep as is"),
        0x2004: ("Three-per-em space", "substitute a normal space", " "),
        0x2005: ("Four-per-em space", "substitute a normal space", " "),
        0x2006: ("Six-per-em space", "substitute a normal space", " "),
        0x2007: ("Figure space", "keep", "keep as is"),
        0x2008: ("Punctuation space", "substitute a normal space", " "),
        0x2009: ("Thin space", "substitute a normal space", " "),
        0x200A: ("Hair space", "substitute a normal space", " "),
        0x202F: ("Narrow no-break space", "substitute a normal space", " "),
        0x205F: ("Medium mathematical space", "substitute a normal space", " "),
        0x3000: ("Ideographic space", "keep", "keep as is"),
    },
    "unusualQuotes": {
        0x2018: ("Left single quotation mark", "substitute plain ASCII", "'"),
        0x2019: ("Right single quotation mark", "substitute plain ASCII", "'"),
        0x201C: ("Left double quotation mark", "substitute plain ASCII", '"'),
        0x201D: ("Right double quotation mark", "substitute plain ASCII", '"'),
    },
    "unusualDashes": {
        0x2013: ("En dash", "substitute plain ASCII hyphen", "-"),
        0x2014: ("Em dash", "substitute plain ASCII hyphen", "-"),
        0x2053: ("Swung dash", "substitute plain ASCII hyphen", "-"),
        0x301C: ("Wave dash", "substitute plain ASCII hyphen", "-"),
    },
    "specialDashes": {
        0x2010: ("Hyphen", "substitute plain ASCII hyphen", "-"),
        0x2011: ("Non-breaking hyphen", "substitute plain ASCII hyphen", "-"),
        0x2012: ("Figure dash", "substitute plain ASCII hyphen", "-"),
        0x2015: ("Horizontal bar", "substitute plain ASCII hyphen", "-"),
    },
    "exoticBackticks": {
        0x02CB: ("Modifier letter grave accent", "substitute plain ASCII", "`"),
        0x02C8: ("Modifier letter vertical line", "substitute plain ASCII", "`"),
        0x2035: ("Reversed prime", "substitute plain ASCII", "`"),
        0x2032: ("Prime", "substitute plain ASCII", "`"),
        0x2033: ("Double prime", "substitute plain ASCII", "`"),
        0x2034: ("Triple prime", "substitute plain ASCII", "`"),
    },
    "exoticPunctuation": {
        0x2026: ("Horizontal ellipsis", "substitute three dots", "..."),
        0x2022: ("Bullet", "substitute plain ASCII hyphen", "-"),
        0x2023: ("Triangular bullet", "substitute plain ASCII hyphen", "-"),
        0x2043: ("Hyphen bullet", "substitute plain ASCII hyphen", "-"),
        0x204C: ("Black leftwards bullet", "substitute plain ASCII hyphen", "-"),
        0x204D: ("Black rightwards bullet", "substitute plain ASCII hyphen", "-"),
    },
}

KEEP_CODEPOINTS = {0x2003, 0x2007, 0x3000}


def _build_pattern_table() -> list[dict[str, Any]]:
    """Assemble the module-level ported table from the source data."""
    entries: list[dict[str, Any]] = []
    for pattern_id, source, replacement, _term in VOCABULARY_DATA:
        translated = translate_js_regex(source)
        entries.append(
            {
                "id": pattern_id,
                "layer": "vocabulary",
                "tier": "moderate",
                "source_pattern": source,
                "pattern": translated,
                "compiled": re.compile(translated, COMPILE_FLAGS),
                "replacement": replacement,
            }
        )
    for pattern_id, source, replacement, tier in PHRASE_DATA:
        translated = translate_js_regex(source)
        entries.append(
            {
                "id": pattern_id,
                "layer": "phrase",
                "tier": tier,
                "source_pattern": source,
                "pattern": translated,
                "compiled": re.compile(translated, COMPILE_FLAGS),
                "replacement": replacement,
            }
        )
    for pattern_id, source, tier, replacement in FORMAT_SOURCE_PATTERNS:
        translated = translate_js_regex(source)
        entries.append(
            {
                "id": pattern_id,
                "layer": "formatting",
                "tier": tier,
                "source_pattern": source,
                "pattern": translated,
                "compiled": re.compile(translated, COMPILE_FLAGS),
                "replacement": replacement,
            }
        )
    return entries


SLOP_PATTERNS: list[dict[str, Any]] = _build_pattern_table()
PATTERNS_BY_ID: dict[str, dict[str, Any]] = {
    entry["id"]: entry for entry in SLOP_PATTERNS
}


def _mask_range(chars: list[str], start: int, end: int) -> None:
    """Replace a skipped span with the non-matching sentinel."""
    for index in range(start, end):
        chars[index] = SENTINEL


def _mask_fenced_code(text: str, chars: list[str]) -> None:
    """Mask fenced code blocks, preserving their character offsets."""
    offset = 0
    fence_char = ""
    fence_length = 0
    for line in text.splitlines(keepends=True):
        line_end = offset + len(line)
        opening = re.match(r"^[ \t]{0,3}(`{3,}|~{3,})", line)
        if fence_char:
            _mask_range(chars, offset, line_end)
            closing_pattern = (
                r"^[ \t]{0,3}"
                + re.escape(fence_char)
                + "{"
                + str(fence_length)
                + r",}[ \t]*\r?\n?$"
            )
            closing = re.match(closing_pattern, line)
            if closing:
                fence_char = ""
                fence_length = 0
        elif opening:
            fence_char = opening.group(1)[0]
            fence_length = len(opening.group(1))
            _mask_range(chars, offset, line_end)
        offset = line_end


def _mask_frontmatter(text: str, chars: list[str]) -> None:
    """Mask leading YAML frontmatter."""
    match = re.match(r"\A---[ \t]*\r?\n.*?\r?\n---[ \t]*(?:\r?\n|\Z)", text, re.DOTALL)
    if match:
        _mask_range(chars, 0, match.end())


def _mask_pattern_matches(
    pattern: re.Pattern[str], text: str, chars: list[str], group: int = 0
) -> None:
    """Mask every match of a compiled pattern (or one capture group)."""
    for match in pattern.finditer(text):
        start, end = match.span(group)
        if start >= 0 and end > start:
            _mask_range(chars, start, end)


def mask_prose(text: str) -> str:
    """Return a same-length scan copy with non-prose spans sentinel-masked.

    Skipped: YAML frontmatter, fenced code blocks, HTML tags and attributes,
    Markdown link targets, URLs, and autolinks. Inline code spans stay in the
    scan copy so suspiciousBackticks can fire on them.
    """
    chars = list(text)
    _mask_frontmatter(text, chars)
    _mask_fenced_code(text, chars)

    # Scan the already-masked copy for the remaining spans so a URL inside a
    # fenced block or frontmatter is never re-examined.
    current = "".join(chars)
    tag_pattern = re.compile(r"<!--.*?-->|</?[A-Za-z][^>]*>", re.DOTALL)
    link_pattern = re.compile(r"(!?\[[^\]]*\]\()([^)\n]*)(\))")
    reference_pattern = re.compile(
        r"^[ \t]{0,3}\[[^\]]+\]:[ \t]*(\S+)(?:[ \t]+.*)?$", re.MULTILINE
    )
    url_pattern = re.compile(r"\b(?:https?|ftp)://[^\s<>()\[\]{}]+")
    www_pattern = re.compile(r"\bwww\.[^\s<>()\[\]{}]+")

    _mask_pattern_matches(tag_pattern, current, chars)
    current = "".join(chars)
    _mask_pattern_matches(link_pattern, current, chars, group=2)
    current = "".join(chars)
    _mask_pattern_matches(reference_pattern, current, chars, group=1)
    current = "".join(chars)
    _mask_pattern_matches(url_pattern, current, chars)
    current = "".join(chars)
    _mask_pattern_matches(www_pattern, current, chars)
    return "".join(chars)


def _line_column(text: str, offset: int) -> tuple[int, int]:
    """Return the 1-based line and column for a code-point offset."""
    line = text.count("\n", 0, offset) + 1
    last_newline = text.rfind("\n", 0, offset)
    column = offset + 1 if last_newline == -1 else offset - last_newline
    return line, column


def _format_replacement(entry_id: str, matched: str) -> tuple[str, str | None]:
    """Return (replacement guidance, advisory note or None) for one match."""
    if entry_id == "suspiciousBackticks":
        return "strip the two plain backticks and keep the enclosed text", None
    character = matched[0]
    codepoint = ord(character)
    data = CHARACTER_DATA.get(entry_id, {}).get(codepoint)
    if data is None:
        return "replace with plain ASCII", None
    name, action, replacement = data
    if action == "keep":
        note = (
            f"advisory: {name} (U+{codepoint:04X}) left as is, no replacement"
        )
        return replacement, note
    return replacement, None


def _raw_matches(
    scan_text: str, original_text: str
) -> list[dict[str, Any]]:
    """Collect every pattern match with its source order for overlap resolution."""
    raw: list[dict[str, Any]] = []
    for order, entry in enumerate(SLOP_PATTERNS):
        compiled = entry["compiled"]
        for match in compiled.finditer(scan_text):
            matched = match.group(0)
            if not matched:
                continue
            start, end = match.span()
            line, column = _line_column(original_text, start)
            replacement = entry["replacement"]
            advisory: str | None = None
            if entry["layer"] == "formatting":
                replacement, advisory = _format_replacement(entry["id"], matched)
            raw.append(
                {
                    "order": order,
                    "start": start,
                    "end": end,
                    "finding": {
                        "id": entry["id"],
                        "layer": entry["layer"],
                        "tier": entry["tier"],
                        "line": line,
                        "column": column,
                        "text": original_text[start:end],
                        "replacement": replacement,
                    },
                    "advisory": advisory,
                }
            )
    return raw


def _resolve_overlaps(raw: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Keep matches sorted by start, dropping any that overlap the previous one."""
    ordered = sorted(raw, key=lambda item: (item["start"], item["order"]))
    kept: list[dict[str, Any]] = []
    previous_end = -1
    for item in ordered:
        if item["start"] >= previous_end:
            kept.append(item)
            previous_end = item["end"]
    return kept


def _word_count(scan_text: str) -> int:
    """Count whitespace-separated words of the prose-only scan copy."""
    return len(scan_text.replace(SENTINEL, " ").split())


def _band_for(density: float) -> str:
    """Return the band a density figure falls into."""
    if density < WATCH_BOUNDARY:
        return "clean"
    if density <= HEAVY_BOUNDARY:
        return "watch"
    return "heavy"


def _points_to_below(weighted_total: int, denominator: int, boundary: int) -> int:
    """Smallest integer weighted points to remove to fall below a boundary."""
    max_remaining = (boundary * denominator - 1) // 1000
    if max_remaining < 0:
        max_remaining = 0
    return max(0, weighted_total - max_remaining)


def _build_score(
    kept: list[dict[str, Any]], scan_text: str
) -> tuple[dict[str, Any], list[dict[str, Any]], list[str]]:
    """Build the score block, replacement list, and advisory notes."""
    findings = [item["finding"] for item in kept]
    words = _word_count(scan_text)
    denominator = max(words, WORD_FLOOR)
    weighted_total = sum(TIER_WEIGHTS[finding["tier"]] for finding in findings)
    density = round(weighted_total * 1000 / denominator, 2)
    band = _band_for(weighted_total * 1000 / denominator)

    if band == "heavy":
        next_band_down: str | None = "watch"
        points_to_next = _points_to_below(
            weighted_total, denominator, int(HEAVY_BOUNDARY)
        )
    elif band == "watch":
        next_band_down = "clean"
        points_to_next = _points_to_below(
            weighted_total, denominator, int(WATCH_BOUNDARY)
        )
    else:
        next_band_down = None
        points_to_next = 0

    if band == "clean":
        points_to_clean = 0
        nearest_boundary: dict[str, Any] | None = {
            "band": "watch",
            "threshold": WATCH_BOUNDARY,
            "headroom": round(max(0.0, WATCH_BOUNDARY - density), 2),
        }
    else:
        points_to_clean = _points_to_below(
            weighted_total, denominator, int(WATCH_BOUNDARY)
        )
        nearest_boundary = None

    grouped: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    advisories: list[str] = []
    for item in kept:
        finding = item["finding"]
        pattern_id = finding["id"]
        if pattern_id not in grouped:
            entry = PATTERNS_BY_ID[pattern_id]
            grouped[pattern_id] = {
                "id": pattern_id,
                "layer": finding["layer"],
                "tier": finding["tier"],
                "replacement": entry["replacement"],
                "count": 0,
                "contribution": 0,
                "occurrences": [],
                "first_index": len(order),
            }
            order.append(pattern_id)
        group = grouped[pattern_id]
        group["count"] += 1
        group["contribution"] += TIER_WEIGHTS[finding["tier"]]
        group["occurrences"].append(
            {
                "line": finding["line"],
                "column": finding["column"],
                "text": finding["text"],
            }
        )
        if item["advisory"] is not None:
            advisories.append(item["advisory"])

    top_targets: list[dict[str, Any]] = []
    for pattern_id in order:
        group = grouped[pattern_id]
        entry = PATTERNS_BY_ID[pattern_id]
        top_targets.append(
            {
                "id": pattern_id,
                "count": group["count"],
                "tier": group["tier"],
                "contribution": group["contribution"],
                "replacement": entry["replacement"],
            }
        )
    top_targets.sort(key=lambda item: (-item["contribution"], item["id"]))

    replacements: list[dict[str, Any]] = []
    for pattern_id in order:
        group = grouped[pattern_id]
        occurrences = group["occurrences"]
        if group["layer"] == "formatting":
            # Keep-codepoint occurrences report through advisory_notes and never
            # enter the replacement list.
            occurrences = [
                occurrence
                for occurrence in occurrences
                if not (
                    len(occurrence["text"]) == 1
                    and ord(occurrence["text"]) in KEEP_CODEPOINTS
                )
            ]
        if not occurrences:
            continue
        replacement_guidance = group["replacement"]
        if group["layer"] == "formatting" and pattern_id != "suspiciousBackticks":
            for occurrence in occurrences:
                text = occurrence["text"]
                if text and ord(text[0]) not in KEEP_CODEPOINTS:
                    replacement_guidance = CHARACTER_DATA[pattern_id][
                        ord(text[0])
                    ][2]
                    break
        replacements.append(
            {
                "id": pattern_id,
                "layer": group["layer"],
                "tier": group["tier"],
                "replacement": replacement_guidance,
                "count": len(occurrences),
                "occurrences": occurrences,
            }
        )

    score: dict[str, Any] = {
        "band": band,
        "density": density,
        "weighted_total": weighted_total,
        "word_count": words,
        "reduction_target": {
            "current_band": band,
            "next_band_down": next_band_down,
            "points_to_next_band": points_to_next,
            "points_to_clean": points_to_clean,
            "nearest_boundary": nearest_boundary,
            "top_targets": top_targets,
        },
        "advisory_notes": advisories,
    }
    return score, replacements, advisories


def analyze_draft(text: str) -> dict[str, Any]:
    """Scan a draft and return findings, replacement list, and score block."""
    scan_text = mask_prose(text)
    raw = _raw_matches(scan_text, text)
    kept = _resolve_overlaps(raw)
    score, replacements, _advisories = _build_score(kept, scan_text)
    findings = [item["finding"] for item in kept]
    return {
        "findings": findings,
        "replacements": replacements,
        "score": score,
    }


def _gate_fails(actual_band: str, gate_band: str) -> bool:
    """Return whether the scan band is worse than the gate band."""
    return BAND_RANKS[actual_band] > BAND_RANKS[gate_band]


def _read_draft(path: str | None) -> str:
    """Read the draft from a path argument or standard input."""
    if path is None:
        return sys.stdin.read()
    with Path(path).open(encoding="utf-8") as handle:
        return handle.read()


def main(argv: list[str] | None = None) -> int:
    """Run the detector CLI and return the process exit status."""
    parser = argparse.ArgumentParser(
        description="Detect literal AI writing tells in a Markdown draft."
    )
    parser.add_argument("path", nargs="?", help="draft file; omit to read stdin")
    parser.add_argument(
        "--gate",
        choices=("clean", "watch", "heavy"),
        help="exit 1 when the literal band is worse than this band",
    )
    args = parser.parse_args(argv)
    try:
        text = _read_draft(args.path)
    except (OSError, UnicodeDecodeError) as exc:
        sys.stderr.write(f"error: could not read draft: {exc}\n")
        return 1

    result = analyze_draft(text)
    sys.stdout.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")

    if args.gate is not None:
        score = result["score"]
        target = score["reduction_target"]
        sys.stderr.write(f"band: {score['band']}\n")
        sys.stderr.write(f"density: {score['density']}\n")
        sys.stderr.write(
            "reduction_target: "
            + json.dumps(target, ensure_ascii=False)
            + "\n"
        )
        if _gate_fails(score["band"], args.gate):
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
