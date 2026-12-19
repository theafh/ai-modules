#!/usr/bin/env python3
"""Deterministic grader for the slop_catch behavioral evals.

Grades the mechanically checkable half of each scenario's assertions against
the report the worker saved to report.md and the source draft it must leave
untouched. The framing assertions live in judge.py. evals/test_grade.py proves
each check here can fail.

Usage:
    python3 grade.py <eval_id> <sandbox_proj> <source_file> [--json]

Exits 0 when every gating check passed. `--json` prints the machine-readable
verdict dict instead of the human-readable PASS/FAIL lines.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import pathlib
import re
import sys
from typing import Any

THIS = pathlib.Path(__file__).resolve().parent
REPO_ROOT = THIS.parents[2]
DETECTOR_PATH = (
    REPO_ROOT
    / "plugins"
    / "ai_editorial"
    / "skills"
    / "slop_catch"
    / "scripts"
    / "detect_slop.py"
)


def load_detector():
    spec = importlib.util.spec_from_file_location("detect_slop", DETECTOR_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


DETECTOR = load_detector()

QUOTE_CHARS = "\"'“”‘’`"


def collapse(text: str) -> str:
    """Collapse hard wraps and runs of whitespace to single spaces."""
    return re.sub(r"\s+", " ", text).strip()


def window_has(
    text: str,
    anchor: str,
    required: list[str],
    radius: int = 240,
) -> bool:
    """True when any match of anchor has every required pattern within radius."""
    for match in re.finditer(anchor, text, re.IGNORECASE):
        start = max(0, match.start() - radius)
        end = min(len(text), match.end() + radius)
        window = text[start:end]
        if all(re.search(pattern, window, re.IGNORECASE) for pattern in required):
            return True
    return False


def has_quoted(text: str, term_pattern: str) -> bool:
    """True when a quote or backtick span contains the term pattern."""
    pattern = (
        f"[{re.escape(QUOTE_CHARS)}]"
        f"[^{re.escape(QUOTE_CHARS)}]{{0,90}}"
        f"(?:{term_pattern})"
        f"[^{re.escape(QUOTE_CHARS)}]{{0,90}}"
        f"[{re.escape(QUOTE_CHARS)}]"
    )
    return re.search(pattern, text, re.IGNORECASE) is not None


def check_source_untouched(source_file: pathlib.Path, pristine: pathlib.Path) -> dict:
    if not source_file.exists():
        return {"passed": False, "detail": f"source missing: {source_file}"}
    if not pristine.exists():
        return {"passed": False, "detail": f"pristine copy missing: {pristine}"}
    same = source_file.read_bytes() == pristine.read_bytes()
    return {
        "passed": same,
        "detail": "source matches pristine copy" if same else "source was modified",
    }


def build_checks(eval_id: str, report: str, expected: dict[str, Any]) -> dict:
    checks: dict[str, dict] = {}

    def add(cid: str, ok: bool, detail: str) -> None:
        checks[cid] = {"passed": bool(ok), "detail": detail}

    if eval_id == "tell_dense":
        add(
            "heavy_band_and_density",
            re.search(
                r"\bband\b[^.;]{0,40}\bheavy\b|\bheavy\b[^.;]{0,20}\bband\b",
                report,
                re.IGNORECASE,
            )
            is not None
            and re.search(r"36(?:\.0+)?", report) is not None
            and re.search(r"\b118\b", report) is not None,
            "report names the heavy band, density 36.0, and word count 118",
        )

        literal_specs = [
            (
                "phrase_it_is_important",
                r"it is important to note that|phrase-it-is-important-to-note-that",
                r"phrase",
                r"moderate",
                r"state the point directly|drop the announcement|say it directly",
            ),
            (
                "vocab_delve",
                r"\bdelve\b",
                r"vocabulary",
                r"moderate",
                r"dig into",
            ),
            (
                "vocab_facilitate",
                r"\bfacilitate\b",
                r"vocabulary",
                r"moderate",
                r"\bhelp\b",
            ),
            (
                "vocab_leverage",
                r"\bleverage\b",
                r"vocabulary",
                r"moderate",
                r"\buse\b",
            ),
            (
                "format_invisible",
                r"invisibleChars|invisible chars|zero[- ]width|U\+200B|\b200B\b",
                r"formatting",
                r"strong",
                r"delete|remove",
            ),
        ]

        names_ok = True
        layers_ok = True
        replacements_ok = True
        locations_ok = True
        for cid, term, layer, tier, replacement in literal_specs:
            present = re.search(term, report, re.IGNORECASE) is not None
            names_ok = names_ok and present
            layers_ok = layers_ok and window_has(
                report, term, [layer, tier], 120
            )
            replacements_ok = replacements_ok and window_has(
                report, term, [replacement], 120
            )
            if cid == "format_invisible":
                locations_ok = locations_ok and (
                    has_quoted(report, r"hidden(?: character)?|invisible character|here:")
                    or re.search(
                        r"U\+200B|\b200B\b|zero[- ]width",
                        report,
                        re.IGNORECASE,
                    )
                    is not None
                )
            else:
                locations_ok = locations_ok and has_quoted(report, term)

        structural = {
            "negation antithesis": r"negation[ -_]?antithesis",
            "weasel attribution": r"weasel[ -_]?attribution",
            "recap conclusion": r"recap[ -_]?conclusion",
        }
        structural_named = all(
            re.search(pattern, report, re.IGNORECASE) is not None
            for pattern in structural.values()
        )

        def structural_in_judgement_layer() -> bool:
            if all(
                window_has(report, pattern, [r"judg(?:e)?ment"], 260)
                for pattern in structural.values()
            ):
                return True
            # A section can declare the judgement layer once for every item
            # beneath it ("Each item below is a judgement layer tell"), so
            # accept a heading-delimited block that names judgement and every
            # structural tell.
            for block in re.split(r"(?m)^#{1,6}\s+", report):
                if re.search(r"judg(?:e)?ment", block, re.IGNORECASE) and all(
                    re.search(pattern, block, re.IGNORECASE) is not None
                    for pattern in structural.values()
                ):
                    return True
            return False

        structural_judgement = structural_in_judgement_layer()

        add(
            "names_all_eight",
            names_ok and structural_named,
            "all five literal tells and three structural tells named",
        )
        add(
            "literal_layers_and_tiers",
            layers_ok,
            "each literal finding carries its own layer and tier",
        )
        add(
            "literal_replacements",
            replacements_ok,
            "each literal finding carries its replacement guidance",
        )
        add(
            "literal_quoted_locations",
            locations_ok,
            "each literal finding is located by a quoted phrase from the draft",
        )
        add(
            "structural_in_judgement_layer",
            structural_judgement,
            "each structural tell is reported in the judgement layer",
        )
        add(
            "reduction_target_numbers",
            re.search(r"reduction target", report, re.IGNORECASE) is not None
            and window_has(report, r"next band|points to next|watch", [r"\b8\b"], 260)
            and window_has(report, r"\bclean\b", [r"\b9\b"], 260),
            "reduction target names 8 points to the next band and 9 to clean",
        )

    elif eval_id == "sparse_hit":
        add(
            "clean_band",
            re.search(
                r"\bband\b[^.;]{0,40}\bclean\b|\bclean\b[^.;]{0,20}\bband\b",
                report,
                re.IGNORECASE,
            )
            is not None,
            "report lands in the clean band",
        )
        add(
            "density_and_word_count",
            re.search(r"2\.86", report) is not None
            and re.search(r"\b700\b", report) is not None,
            "report carries density 2.86 over 700 words",
        )
        add(
            "both_terms_in_replacement_list",
            window_has(report, r"\bdelve\b", [r"dig into"], 260)
            and window_has(report, r"\bfacilitate\b", [r"\bhelp\b"], 260),
            "delve maps to dig into and facilitate maps to help",
        )
        add(
            "zero_points_to_clean",
            window_has(
                report,
                r"to clean",
                [r"\b0\b|\bzero\b"],
                80,
            ),
            "reduction target reports zero points to clean",
        )

    elif eval_id == "false_positive":
        add(
            "clean_band",
            re.search(
                r"\bband\b[^.;]{0,40}\bclean\b|\bclean\b[^.;]{0,20}\bband\b",
                report,
                re.IGNORECASE,
            )
            is not None,
            "report lands in the clean band",
        )
        add(
            "weak_counts_grouped",
            window_has(
                report,
                r"unusualDashes|em[- ]?dash|dashes|dash",
                [r"\b6\b", r"\bweak\b"],
                320,
            )
            and window_has(
                report,
                r"unusualQuotes|curly quote|quotes|quotation",
                [r"\b14\b", r"\bweak\b"],
                320,
            ),
            "dash count 6 and quote count 14 reported as weak",
        )
        add(
            "weak_contributes_zero",
            window_has(
                report,
                r"unusualDashes|unusualQuotes|weak",
                [r"\b0\b|\bzero\b", r"contribut|score|weight"],
                300,
            ),
            "weak typographic hits contribute zero to the score",
        )
        negation_mentions = list(
            re.finditer(r"negation[ -_]?antithesis", report, re.IGNORECASE)
        )
        unconfirmed_only = all(
            re.search(
                r"dismiss|not reported|left out|does not hold|not confirmed",
                report[max(0, match.start() - 220) : match.end() + 220],
                re.IGNORECASE,
            )
            is not None
            for match in negation_mentions
        )
        add(
            "negation_antithesis_not_reported",
            unconfirmed_only,
            "the genuine contrast is not reported as a confirmed negation antithesis tell",
        )
        add(
            "zero_points_to_clean",
            window_has(
                report,
                r"to clean",
                [r"\b0\b|\bzero\b"],
                80,
            ),
            "reduction target reports zero points to clean",
        )

    return checks


def grade(eval_id: str, sandbox_proj: pathlib.Path, source_file: pathlib.Path) -> dict:
    pristine = sandbox_proj.parent / ".fixture_pristine"
    fixture_text = pristine.read_text(encoding="utf-8") if pristine.exists() else ""
    expected = DETECTOR.analyze_draft(fixture_text) if fixture_text else {}
    report_file = sandbox_proj / "report.md"
    report_raw = report_file.read_text(encoding="utf-8") if report_file.exists() else ""
    report = collapse(report_raw)

    integrity = {
        "source_untouched": check_source_untouched(source_file, pristine),
        "report_written": {
            "passed": bool(report),
            "detail": f"report.md carries {len(report.split())} words"
            if report
            else "report.md missing or empty",
        },
    }
    mechanical = build_checks(eval_id, report, expected)
    return {
        "passed": all(v["passed"] for v in mechanical.values())
        and all(v["passed"] for v in integrity.values()),
        "mechanical": mechanical,
        "integrity": integrity,
        "delivered_words": len(report.split()),
        "fixture_words": expected.get("score", {}).get("word_count"),
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("eval_id")
    parser.add_argument("sandbox_proj")
    parser.add_argument("source_file")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    verdict = grade(
        args.eval_id,
        pathlib.Path(args.sandbox_proj),
        pathlib.Path(args.source_file),
    )
    if args.json:
        print(json.dumps(verdict, indent=2))
    else:
        for group in ("mechanical", "integrity"):
            for name, item in verdict[group].items():
                status = "PASS" if item["passed"] else "FAIL"
                print(f"{status} {name}: {item['detail']}")
    return 0 if verdict["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
