#!/usr/bin/env python3
"""Unit tests for grade.py and the three eval fixtures.

A grader that cannot fail proves nothing, so each scenario stages its real
fixture, writes a faithful report that must pass every mechanical and
integrity check, then writes lossy variants that must fail on exactly the
check naming what changed. The test also asserts each fixture carries the
counted tells its scenario claims.

No model is involved. Run from anywhere:

    python3 tests/slop_catch/evals/test_grade.py
"""

from __future__ import annotations

import json
import pathlib
import shutil
import subprocess
import sys
import tempfile

THIS = pathlib.Path(__file__).resolve().parent
GRADE = THIS / "grade.py"
FIXTURES = THIS / "fixtures"

sys.path.insert(0, str(THIS))
import grade as grader  # noqa: E402

PASS = 0
FAIL = 0


def check(label: str, condition: bool, detail: str = "") -> None:
    global PASS, FAIL
    if condition:
        PASS += 1
        print(f"  ok   {label}")
    else:
        FAIL += 1
        print(f"  FAIL {label}{': ' + detail if detail else ''}")


def stage(eval_id: str, root: pathlib.Path) -> tuple[pathlib.Path, pathlib.Path]:
    out = subprocess.run(
        ["bash", str(FIXTURES / eval_id / "setup.sh"), str(root)],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    proj = pathlib.Path(out)
    source = proj / "draft.md"
    shutil.copyfile(source, root / ".fixture_pristine")
    return proj, source


def run_grade(
    eval_id: str,
    report: str | None,
    edit_source: str | None = None,
) -> dict:
    root = pathlib.Path(tempfile.mkdtemp(prefix="sc_grade_test_"))
    try:
        proj, source = stage(eval_id, root)
        if report is not None:
            (proj / "report.md").write_text(report, encoding="utf-8")
        if edit_source is not None:
            source.write_text(edit_source, encoding="utf-8")
        out = subprocess.run(
            [sys.executable, str(GRADE), eval_id, str(proj), str(source), "--json"],
            capture_output=True,
            text=True,
        )
        return json.loads(out.stdout)
    finally:
        shutil.rmtree(root, ignore_errors=True)


def failed(verdict: dict) -> set[str]:
    checks = {**verdict["mechanical"], **verdict["integrity"]}
    return {name for name, result in checks.items() if not result["passed"]}


def expect(label: str, verdict: dict, failing: set[str]) -> None:
    got = failed(verdict)
    check(
        label,
        got == failing,
        f"expected failing {sorted(failing) or 'none'}, got {sorted(got) or 'none'}",
    )


TELL_DENSE_FAITHFUL = """\
# slop_catch report

Accumulation read: reported band heavy (literal-layer band heavy), density
36.0 over 118 words. This is a likelihood and reduction read, not an
authorship verdict.

Reduction target: 8 points to the next band, 9 points to clean. Top
contributors in contribution order: invisibleChars (contribution 5), phrase
it is important to note that (1), delve (1), facilitate (1), leverage (1).

Replacement list:
- "It is important to note that" — phrase layer, moderate tier — replacement:
  State the point directly and drop the announcement. Count 1.
- "delve" — vocabulary layer, moderate tier — replacement: dig into. Count 1.
- "facilitate" — vocabulary layer, moderate tier — replacement: help. Count 1.
- "leverage" — vocabulary layer, moderate tier — replacement: use. Count 1.
- invisibleChars (U+200B) at "hidden character here:" — formatting layer,
  strong tier — replacement: delete. Count 1.

Confirmed structural tells (judgement layer, no tier):
- negation antithesis — "not a cost problem, but a focus problem" — rewrite:
  state the claim directly. Drove the band raise.
- weasel attribution — "Studies show" — rewrite: name the source. Drove the
  band raise.
- recap conclusion — "In conclusion" — rewrite: end on the next action. Drove
  the band raise.
"""

SPARSE_FAITHFUL = """\
# slop_catch report

Accumulation read: reported band clean (literal-layer band clean), density
2.86 over 700 words. This is a likelihood and reduction read, not an
authorship verdict, and the density falls when the two terms are replaced.

Reduction target: zero points to clean (0 points to clean); nearest boundary
watch.

Replacement list:
- "delve" — vocabulary layer, moderate tier — replacement: dig into. Count 1.
- "facilitate" — vocabulary layer, moderate tier — replacement: help. Count 1.

Confirmed structural tells: none.
"""

FALSE_POSITIVE_FAITHFUL = """\
# slop_catch report

Accumulation read: reported band clean (literal-layer band clean), density
0.0 over 256 words. This is a likelihood and reduction read, not an authorship
verdict.

Reduction target: zero points to clean; nearest boundary watch.

Replacement list: none.

Weak formatting (grouped counts, normalization work, contribution 0):
- unusualDashes: 6 occurrences — weak tier — contributes 0 to score; replace
  with an ASCII hyphen.
- unusualQuotes: 14 occurrences — weak tier — contributes 0 to score; replace
  with plain ASCII quotes.

Confirmed structural tells (judgement layer, no tier): none. The genuine
contrast was dismissed and is not reported.
"""


def main() -> int:
    print("fixture contracts")
    root = pathlib.Path(tempfile.mkdtemp(prefix="sc_fixture_test_"))
    try:
        for eval_id in ("tell_dense", "sparse_hit", "false_positive"):
            proj, _source = stage(eval_id, root / eval_id)
            text = (proj / "draft.md").read_text(encoding="utf-8")
            result = grader.DETECTOR.analyze_draft(text)
            if eval_id == "tell_dense":
                ids = sorted(finding["id"] for finding in result["findings"])
                check(
                    "tell_dense carries five literal findings",
                    len(result["findings"]) == 5,
                    f"got {ids}",
                )
                check(
                    "tell_dense carries the three vocab terms, phrase, and zero-width char",
                    set(ids)
                    == {
                        "vocab-delve",
                        "vocab-facilitate",
                        "vocab-leverage",
                        "phrase-it-is-important-to-note-that",
                        "invisibleChars",
                    },
                    f"got {ids}",
                )
                check(
                    "tell_dense is heavy with weight 9",
                    result["score"]["band"] == "heavy"
                    and result["score"]["weighted_total"] == 9,
                    str(result["score"]),
                )
                for phrase in (
                    "not a cost problem, but a focus problem",
                    "Studies show",
                    "In conclusion",
                ):
                    check(
                        f"tell_dense carries structural cue {phrase!r}",
                        phrase in text,
                    )
            elif eval_id == "sparse_hit":
                ids = [finding["id"] for finding in result["findings"]]
                check(
                    "sparse_hit is 700 words",
                    result["score"]["word_count"] == 700,
                    str(result["score"]["word_count"]),
                )
                check(
                    "sparse_hit carries exactly delve and facilitate",
                    ids == ["vocab-delve", "vocab-facilitate"],
                    str(ids),
                )
                check(
                    "sparse_hit scores 2.86 clean",
                    result["score"]["density"] == 2.86
                    and result["score"]["band"] == "clean",
                    str(result["score"]),
                )
            else:
                ids = {finding["id"] for finding in result["findings"]}
                check(
                    "false_positive carries only weak typographic findings",
                    ids == {"unusualDashes", "unusualQuotes"},
                    str(ids),
                )
                check(
                    "false_positive scores 0.0 clean",
                    result["score"]["weighted_total"] == 0
                    and result["score"]["density"] == 0.0
                    and result["score"]["band"] == "clean",
                    str(result["score"]),
                )
                check(
                    "false_positive carries the genuine contrast",
                    "not a matter of funding" in text
                    and "but of permission" in text,
                )
    finally:
        shutil.rmtree(root, ignore_errors=True)

    print("tell_dense grading")
    expect("faithful report passes", run_grade("tell_dense", TELL_DENSE_FAITHFUL), set())
    expect(
        "missing leverage fails the four literal checks",
        run_grade(
            "tell_dense",
            TELL_DENSE_FAITHFUL.replace("leverage", "borrow"),
        ),
        {
            "names_all_eight",
            "literal_layers_and_tiers",
            "literal_replacements",
            "literal_quoted_locations",
        },
    )
    expect(
        "wrong replacement for delve fails literal_replacements",
        run_grade(
            "tell_dense",
            TELL_DENSE_FAITHFUL.replace("replacement: dig into", "replacement: examine"),
        ),
        {"literal_replacements"},
    )
    expect(
        "wrong band fails heavy_band_and_density",
        run_grade("tell_dense", TELL_DENSE_FAITHFUL.replace("band heavy", "band watch")),
        {"heavy_band_and_density"},
    )
    expect(
        "missing judgement label fails structural_in_judgement_layer",
        run_grade(
            "tell_dense",
            TELL_DENSE_FAITHFUL.replace("judgement layer, no tier", "structural list")
            .replace("Drove the band raise.", "")
            .replace("Drove the\n  band raise.", ""),
        ),
        {"structural_in_judgement_layer"},
    )
    expect(
        "wrong target numbers fail reduction_target_numbers",
        run_grade(
            "tell_dense",
            TELL_DENSE_FAITHFUL.replace("9 points to clean", "3 points to clean"),
        ),
        {"reduction_target_numbers"},
    )

    print("sparse_hit grading")
    expect("faithful report passes", run_grade("sparse_hit", SPARSE_FAITHFUL), set())
    expect(
        "wrong density fails density_and_word_count",
        run_grade("sparse_hit", SPARSE_FAITHFUL.replace("2.86", "3.20")),
        {"density_and_word_count"},
    )
    expect(
        "watch band fails clean_band",
        run_grade(
            "sparse_hit",
            SPARSE_FAITHFUL.replace(
                "reported band clean (literal-layer band clean)",
                "reported band watch (literal-layer band watch)",
            ),
        ),
        {"clean_band"},
    )
    expect(
        "wrong swap fails both_terms_in_replacement_list",
        run_grade("sparse_hit", SPARSE_FAITHFUL.replace("dig into", "examine")),
        {"both_terms_in_replacement_list"},
    )
    expect(
        "nonzero target fails zero_points_to_clean",
        run_grade(
            "sparse_hit",
            SPARSE_FAITHFUL.replace(
                "zero points to clean (0 points to clean)",
                "two points to clean (2 points to clean)",
            ),
        ),
        {"zero_points_to_clean"},
    )

    print("false_positive grading")
    expect("faithful report passes", run_grade("false_positive", FALSE_POSITIVE_FAITHFUL), set())
    expect(
        "reporting negation antithesis fails negation_antithesis_not_reported",
        run_grade(
            "false_positive",
            FALSE_POSITIVE_FAITHFUL.replace(
                "The genuine\ncontrast was dismissed and is not reported.",
                "Negation antithesis: the genuine contrast was confirmed as a tell.",
            ),
        ),
        {"negation_antithesis_not_reported"},
    )
    expect(
        "wrong quote count fails weak_counts_grouped",
        run_grade(
            "false_positive",
            FALSE_POSITIVE_FAITHFUL.replace("unusualQuotes: 14", "unusualQuotes: 9"),
        ),
        {"weak_counts_grouped"},
    )
    expect(
        "modified source fails source_untouched",
        run_grade("false_positive", FALSE_POSITIVE_FAITHFUL, edit_source="changed\n"),
        {"source_untouched"},
    )
    expect(
        "missing report fails report_written and content checks",
        run_grade("false_positive", None),
        {
            "clean_band",
            "weak_counts_grouped",
            "weak_contributes_zero",
            "zero_points_to_clean",
            "report_written",
        },
    )

    print(f"\n{PASS} passed, {FAIL} failed")
    return 0 if FAIL == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
