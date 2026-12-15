#!/usr/bin/env python3
"""Unit tests for the slop_catch literal detector."""

from __future__ import annotations

import importlib.util
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]
SCRIPT = (
    REPO_ROOT
    / "plugins"
    / "ai_editorial"
    / "skills"
    / "slop_catch"
    / "scripts"
    / "detect_slop.py"
)


def load_detector():
    spec = importlib.util.spec_from_file_location("detect_slop", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


DETECTOR = load_detector()

VOCAB_SAMPLES = {
    "vocab-crucial": "crucial",
    "vocab-consequently": "consequently",
    "vocab-cadence": "cadence",
    "vocab-delve": "delve",
    "vocab-elucidate": "elucidate",
    "vocab-elevate": "elevate",
    "vocab-embrace": "embrace",
    "vocab-scaffold": "scaffolding",
    "vocab-intricate": "intricate",
    "vocab-indispensable": "indispensable",
    "vocab-seamless": "seamless",
    "vocab-holistic": "holistic",
    "vocab-myriad": "myriad",
    "vocab-foster": "foster",
    "vocab-facilitate": "facilitate",
    "vocab-plethora": "plethora",
    "vocab-realm": "realm",
    "vocab-revolutionize": "revolutionize",
    "vocab-embark": "embark",
    "vocab-epistemic": "epistemic",
    "vocab-tapestry": "tapestry",
    "vocab-pivot": "pivot",
    "vocab-streamline": "streamline",
    "vocab-subsequently": "subsequently",
    "vocab-unwavering": "unwavering",
    "vocab-unleash": "unleash",
    "vocab-ephemeral": "ephemeral",
    "vocab-forefront": "forefront",
    "vocab-harness": "harness",
    "vocab-leverage": "leverage",
    "vocab-nuanced": "nuanced",
    "vocab-supercharge": "supercharged",
    "vocab-underpinning": "underpinning",
    "vocab-unlock": "unlock",
    "vocab-unprecedented": "unprecedently",
}

PHRASE_SAMPLES = {
    "phrase-it-is-important-to-note-that": "it is important to note that",
    "phrase-faces-numerous-challenges": "faces numerous challenges",
    "phrase-serves-as-a-powerful": "serves as a powerful",
    "phrase-providing-valuable-insights-into": "providing valuable insights into",
    "phrase-one-might-argue-that": "one might argue that",
    "phrase-it-should-be-mentioned-that": "it should be mentioned that",
    "phrase-in-todays-fast-paced-world": "in today's fast-paced world",
    "phrase-as-an-ai-language-model": "as an ai language model",
    "phrase-i-do-not-have-personal-data": "i do not have personal data",
    "phrase-unfortunately-i-do-not-have-enough": (
        "unfortunately, i do not have enough"
    ),
    "phrase-im-sorry-but-im-not-able-to": "i'm sorry, but i'm not able to",
    "phrase-it-might-be-the-case": "it might be the case",
    "phrase-one-could-argue": "one could argue",
    "phrase-plays-a-crucial-role": "plays a crucial role",
    "phrase-navigate-the-landscape": "navigate the landscape",
    "phrase-navigating-the-challenges": "navigating the challenges",
    "phrase-it-is-worth-noting": "it is worth noting",
    "phrase-plays-a-significant-role": "plays a significant role",
    "phrase-serves-a-critical-role": "serves a critical role",
    "phrase-some-might-argue": "some might argue",
    "phrase-stands-as-a-testament": "stands as a testament",
    "phrase-in-todays-rapidly-evolving-world": (
        "in today's rapidly evolving world"
    ),
    "phrase-in-a-fast-paced-world": "in a fast-paced world",
    "phrase-delivering-actionable-insights": "delivering actionable insights",
    "phrase-pave-the-way-for": "pave the way for",
    "phrase-lay-the-foundation-for": "lay the foundation for",
    "phrase-ever-evolving": "ever-evolving",
    "phrase-navigate-the-complexities": "navigate the complexities",
    "phrase-in-todays-competitive-business-environment": (
        "in today's competitive business environment"
    ),
    "phrase-as-the-digital-landscape-continues-to-evolve": (
        "as the digital landscape continues to evolve"
    ),
    "phrase-with-the-rise-of-ai": "with the rise of artificial intelligence",
    "phrase-i-hope-this-message-finds-you-well": (
        "i hope this message finds you well"
    ),
}

FORMAT_SAMPLES = {
    "unusualDashes": "\u2014",
    "unusualQuotes": "\u201c",
    "unusualSpaces": "\u2002",
    "specialDashes": "\u2011",
    "invisibleChars": "\u200b",
    "suspiciousBackticks": "`this is long enough text`",
    "exoticBackticks": "\u2032",
    "exoticPunctuation": "\u2026",
}

STRONG_PHRASE_IDS = {
    "phrase-as-an-ai-language-model",
    "phrase-i-do-not-have-personal-data",
    "phrase-unfortunately-i-do-not-have-enough",
    "phrase-im-sorry-but-im-not-able-to",
    "phrase-i-hope-this-message-finds-you-well",
}


def ids_in(result):
    return [finding["id"] for finding in result["findings"]]


def word_draft(total_words, terms):
    """Build a draft of exactly total_words words carrying the given terms."""
    terms_list = list(terms)
    filler_count = max(0, total_words - len(terms_list))
    filler = ["plain"] * filler_count
    return " ".join(terms_list + filler)


class InventoryTests(unittest.TestCase):
    def test_counts(self):
        by_layer = {"vocabulary": 0, "phrase": 0, "formatting": 0}
        for entry in DETECTOR.SLOP_PATTERNS:
            by_layer[entry["layer"]] += 1
        self.assertEqual(by_layer["vocabulary"], 35)
        self.assertEqual(by_layer["phrase"], 32)
        self.assertEqual(by_layer["formatting"], 8)
        self.assertEqual(len(DETECTOR.SLOP_PATTERNS), 75)

    def test_formatting_classes_are_exactly_the_eight(self):
        formatting = {
            entry["id"]
            for entry in DETECTOR.SLOP_PATTERNS
            if entry["layer"] == "formatting"
        }
        self.assertEqual(formatting, set(FORMAT_SAMPLES))

    def test_no_negation_antithesis_pattern(self):
        draft = "It is not a cost problem, but a focus problem."
        self.assertEqual(DETECTOR.analyze_draft(draft)["findings"], [])
        for entry in DETECTOR.SLOP_PATTERNS:
            lowered = entry["source_pattern"].lower()
            self.assertNotIn("isn't just", lowered)
            self.assertNotIn("is not", lowered)

    def test_every_table_entry_has_replacement_data(self):
        for entry in DETECTOR.SLOP_PATTERNS:
            self.assertIsInstance(entry["replacement"], str)
            self.assertTrue(entry["replacement"].strip())
            self.assertIsInstance(entry["id"], str)
            self.assertTrue(entry["id"])
        for class_name, data in DETECTOR.CHARACTER_DATA.items():
            self.assertIn(class_name, FORMAT_SAMPLES)
            self.assertTrue(data)
            for codepoint, (name, action, replacement) in data.items():
                self.assertTrue(name)
                self.assertTrue(action)
                self.assertTrue(replacement)

    def test_stable_ids_are_unique(self):
        ids = [entry["id"] for entry in DETECTOR.SLOP_PATTERNS]
        self.assertEqual(len(ids), len(set(ids)))

    def test_tier_assignment(self):
        tiers = {entry["id"]: entry["tier"] for entry in DETECTOR.SLOP_PATTERNS}
        for entry in DETECTOR.SLOP_PATTERNS:
            if entry["layer"] == "vocabulary":
                self.assertEqual(entry["tier"], "moderate")
        strong_phrases = {
            pattern_id
            for pattern_id, tier in tiers.items()
            if pattern_id.startswith("phrase-") and tier == "strong"
        }
        self.assertEqual(strong_phrases, STRONG_PHRASE_IDS)
        for pattern_id, tier in tiers.items():
            if pattern_id.startswith("phrase-") and pattern_id not in STRONG_PHRASE_IDS:
                self.assertEqual(tier, "moderate")
        self.assertEqual(tiers["invisibleChars"], "strong")
        for class_name in FORMAT_SAMPLES:
            if class_name != "invisibleChars":
                self.assertEqual(tiers[class_name], "weak")
        self.assertEqual(set(tiers.values()), {"strong", "moderate", "weak"})

    def test_no_phrase_entry_carries_two_tiers(self):
        # Each phrase id appears once in the table, so no id can carry two
        # tier assignments.
        phrase_entries = [
            entry for entry in DETECTOR.SLOP_PATTERNS if entry["layer"] == "phrase"
        ]
        phrase_ids = [entry["id"] for entry in phrase_entries]
        self.assertEqual(len(phrase_ids), len(set(phrase_ids)))

    def test_every_vocabulary_and_phrase_id_fires(self):
        for pattern_id, sample in VOCAB_SAMPLES.items():
            with self.subTest(pattern_id=pattern_id):
                self.assertIn(pattern_id, ids_in(DETECTOR.analyze_draft(sample)))
        for pattern_id, sample in PHRASE_SAMPLES.items():
            with self.subTest(pattern_id=pattern_id):
                self.assertIn(pattern_id, ids_in(DETECTOR.analyze_draft(sample)))

    def test_every_formatting_class_fires(self):
        for pattern_id, sample in FORMAT_SAMPLES.items():
            with self.subTest(pattern_id=pattern_id):
                result = DETECTOR.analyze_draft(sample)
                self.assertIn(pattern_id, ids_in(result))


class TranslationParityTests(unittest.TestCase):
    def test_js_whitespace_inside_phrase(self):
        for separator in ("\u00a0", "\ufeff"):
            draft = f"it{separator}is important to note that"
            with self.subTest(separator=hex(ord(separator))):
                self.assertIn(
                    "phrase-it-is-important-to-note-that",
                    ids_in(DETECTOR.analyze_draft(draft)),
                )

    def test_ascii_boundary_accepts_cyrillic_before_delve(self):
        self.assertIn(
            "vocab-delve", ids_in(DETECTOR.analyze_draft("мысльdelve"))
        )
        self.assertNotIn(
            "vocab-delve", ids_in(DETECTOR.analyze_draft("xdelve"))
        )

    def test_dash_and_apostrophe_variants(self):
        for draft in (
            "In today's fastpaced world",
            "In today's fast\u2014paced world",
            "In todays fast-paced world",
            "In today\u2019s fast-paced world",
            "in a fast -- paced world",
        ):
            with self.subTest(draft=draft):
                self.assertIn(
                    "phrase-in-todays-fast-paced-world"
                    if "today" in draft
                    else "phrase-in-a-fast-paced-world",
                    ids_in(DETECTOR.analyze_draft(draft)),
                )

    def test_unprecedently_matches(self):
        result = DETECTOR.analyze_draft("unprecedently")
        self.assertIn("vocab-unprecedented", ids_in(result))

    def test_elevate_without_elevated(self):
        self.assertIn("vocab-elevate", ids_in(DETECTOR.analyze_draft("elevate")))
        self.assertNotIn(
            "vocab-elevate", ids_in(DETECTOR.analyze_draft("elevated"))
        )

    def test_source_quirks_preserved(self):
        by_id = DETECTOR.PATTERNS_BY_ID
        self.assertIn(r"[''\u2019\u2018]", by_id["phrase-in-todays-fast-paced-world"]["source_pattern"])
        self.assertIn("\\u002D", by_id["phrase-in-todays-fast-paced-world"]["source_pattern"])
        self.assertIn("\\u002D", by_id["phrase-ever-evolving"]["source_pattern"])
        self.assertNotIn("elevated", by_id["vocab-elevate"]["source_pattern"])
        self.assertIn("unprecedently", by_id["vocab-unprecedented"]["source_pattern"])
        self.assertIn("scaffold(?:ed|s|ing)?", by_id["vocab-scaffold"]["source_pattern"])
        self.assertIn("supercharg(?:e|ed|ing|es)", by_id["vocab-supercharge"]["source_pattern"])
        self.assertIn("unfortunately[\\s,;]*i", by_id["phrase-unfortunately-i-do-not-have-enough"]["source_pattern"])
        self.assertIn("it\\s+is\\s+important", by_id["phrase-it-is-important-to-note-that"]["source_pattern"])
        self.assertIn(
            "(?:(?:artificial[\\s,;]+intelligence)|AI)",
            by_id["phrase-with-the-rise-of-ai"]["source_pattern"],
        )

    def test_scaffold_and_supercharge_forms(self):
        for form in ("scaffold", "scaffolded", "scaffolds", "scaffolding"):
            self.assertIn("vocab-scaffold", ids_in(DETECTOR.analyze_draft(form)))
        for form in ("supercharge", "supercharged", "supercharging", "supercharges"):
            self.assertIn("vocab-supercharge", ids_in(DETECTOR.analyze_draft(form)))

    def test_star_separator_allows_zero_characters(self):
        self.assertIn(
            "phrase-unfortunately-i-do-not-have-enough",
            ids_in(
                DETECTOR.analyze_draft("unfortunatelyi do not have enough")
            ),
        )
        self.assertNotIn(
            "phrase-it-is-important-to-note-that",
            ids_in(DETECTOR.analyze_draft("itis important to note that")),
        )

    def test_rise_of_ai_nested_alternation(self):
        for draft in (
            "With the rise of artificial intelligence",
            "With the rise of AI",
        ):
            with self.subTest(draft=draft):
                self.assertIn(
                    "phrase-with-the-rise-of-ai",
                    ids_in(DETECTOR.analyze_draft(draft)),
                )

    def test_offsets_are_code_points(self):
        result = DETECTOR.analyze_draft("\U0001f600 delve")
        finding = result["findings"][0]
        self.assertEqual(finding["id"], "vocab-delve")
        self.assertEqual(finding["line"], 1)
        self.assertEqual(finding["column"], 3)


class ProseOnlyTests(unittest.TestCase):
    def test_frontmatter_skipped(self):
        draft = "---\ntitle: delve and facilitate\n---\nPlain text.\n"
        self.assertEqual(DETECTOR.analyze_draft(draft)["findings"], [])

    def test_fenced_code_block_skipped(self):
        draft = "Intro.\n```\ndelve \u2014 \u200b `this is long enough`\n```\nOutro.\n"
        result = DETECTOR.analyze_draft(draft)
        self.assertEqual(result["findings"], [])
        self.assertEqual(result["score"]["weighted_total"], 0)

    def test_inline_code_span_stays_and_suspicious_backticks_fires(self):
        draft = "Use `this is long enough text` here."
        result = DETECTOR.analyze_draft(draft)
        self.assertIn("suspiciousBackticks", ids_in(result))
        self.assertGreaterEqual(len("this is long enough text"), 15)
        self.assertNotIn(
            "suspiciousBackticks",
            ids_in(DETECTOR.analyze_draft("Use `short` here.")),
        )

    def test_urls_autolinks_and_link_targets_skipped(self):
        draft = (
            "See https://example.com/delve and <https://example.com/facilitate> "
            "and [read more](https://example.com/leverage) plus "
            "<a title=\"delve\" href=\"x\">plain text</a>."
        )
        result = DETECTOR.analyze_draft(draft)
        self.assertEqual(result["findings"], [])

    def test_html_tag_attributes_skipped(self):
        draft = '<span data-slop="delve">plain</span>'
        self.assertEqual(DETECTOR.analyze_draft(draft)["findings"], [])


class OverlapAndLocationTests(unittest.TestCase):
    def test_overlap_resolution_keeps_phrase_not_inner_vocab(self):
        result = DETECTOR.analyze_draft("plays a crucial role")
        self.assertEqual(ids_in(result), ["phrase-plays-a-crucial-role"])

    def test_multiline_match_reports_start_and_full_text(self):
        result = DETECTOR.analyze_draft("Intro\nit is\nimportant to note that\n")
        finding = result["findings"][0]
        self.assertEqual(finding["id"], "phrase-it-is-important-to-note-that")
        self.assertEqual(finding["line"], 2)
        self.assertEqual(finding["column"], 1)
        self.assertEqual(finding["text"], "it is\nimportant to note that")


class ReplacementDataTests(unittest.TestCase):
    def test_pinned_swaps_in_table_findings_and_replacements(self):
        expected = {
            "vocab-delve": "dig into",
            "vocab-facilitate": "help",
            "vocab-leverage": "use",
        }
        for pattern_id, swap in expected.items():
            self.assertEqual(
                DETECTOR.PATTERNS_BY_ID[pattern_id]["replacement"], swap
            )
        result = DETECTOR.analyze_draft("delve facilitate leverage")
        finding_map = {item["id"]: item["replacement"] for item in result["findings"]}
        replacement_map = {
            item["id"]: item["replacement"] for item in result["replacements"]
        }
        for pattern_id, swap in expected.items():
            self.assertEqual(finding_map[pattern_id], swap)
            self.assertEqual(replacement_map[pattern_id], swap)

    def test_advisory_note_for_u2003_and_absence_from_replacements(self):
        result = DETECTOR.analyze_draft("Hello\u2003world")
        self.assertEqual(
            result["score"]["advisory_notes"],
            ["advisory: Em space (U+2003) left as is, no replacement"],
        )
        self.assertNotIn("unusualSpaces", [r["id"] for r in result["replacements"]])
        self.assertNotIn("\u2003", json.dumps(result["replacements"]))
        finding = result["findings"][0]
        self.assertEqual(finding["id"], "unusualSpaces")
        self.assertEqual(finding["replacement"], "keep as is")

    def test_advisory_for_all_keep_codepoints(self):
        result = DETECTOR.analyze_draft("a\u2007b\u3000c")
        self.assertEqual(
            result["score"]["advisory_notes"],
            [
                "advisory: Figure space (U+2007) left as is, no replacement",
                "advisory: Ideographic space (U+3000) left as is, no replacement",
            ],
        )
        self.assertEqual(result["replacements"], [])

    def test_small_space_substitutes_normal_space(self):
        result = DETECTOR.analyze_draft("a\u2002b")
        self.assertEqual(result["findings"][0]["replacement"], " ")
        self.assertEqual(result["replacements"][0]["id"], "unusualSpaces")
        self.assertEqual(result["replacements"][0]["replacement"], " ")
        self.assertEqual(result["score"]["advisory_notes"], [])

    def test_mixed_space_occurrences_filter_keep_from_replacements(self):
        result = DETECTOR.analyze_draft("a\u2002b\u2003c")
        replacement = result["replacements"][0]
        self.assertEqual(replacement["id"], "unusualSpaces")
        self.assertEqual(replacement["count"], 1)
        self.assertEqual(replacement["occurrences"][0]["text"], "\u2002")
        self.assertEqual(len(result["score"]["advisory_notes"]), 1)

    def test_typographic_replacements(self):
        cases = {
            "\u2014": ("unusualDashes", "-"),
            "\u201c": ("unusualQuotes", '"'),
            "\u2011": ("specialDashes", "-"),
            "\u200b": ("invisibleChars", "delete"),
            "\u2032": ("exoticBackticks", "`"),
            "\u2026": ("exoticPunctuation", "..."),
            "`this is long enough text`": (
                "suspiciousBackticks",
                "strip the two plain backticks and keep the enclosed text",
            ),
        }
        for sample, (pattern_id, replacement) in cases.items():
            with self.subTest(sample=sample):
                result = DETECTOR.analyze_draft(sample)
                self.assertEqual(result["findings"][0]["id"], pattern_id)
                self.assertEqual(result["findings"][0]["replacement"], replacement)


class ScoreTests(unittest.TestCase):
    def test_json_shape(self):
        result = DETECTOR.analyze_draft("We delve into the details.")
        self.assertEqual(set(result), {"findings", "replacements", "score"})
        finding = result["findings"][0]
        self.assertEqual(
            set(finding),
            {"id", "layer", "tier", "line", "column", "text", "replacement"},
        )
        replacement = result["replacements"][0]
        self.assertEqual(
            set(replacement),
            {"id", "layer", "tier", "replacement", "count", "occurrences"},
        )
        score = result["score"]
        self.assertEqual(
            set(score),
            {
                "band",
                "density",
                "weighted_total",
                "word_count",
                "reduction_target",
                "advisory_notes",
            },
        )
        target = score["reduction_target"]
        self.assertEqual(
            set(target),
            {
                "current_band",
                "next_band_down",
                "points_to_next_band",
                "points_to_clean",
                "nearest_boundary",
                "top_targets",
            },
        )
        json.dumps(result)

    def test_floor_250_and_band_boundaries(self):
        clean = DETECTOR.analyze_draft("plain words only")
        self.assertEqual(clean["score"]["band"], "clean")
        self.assertEqual(clean["score"]["density"], 0.0)

        one = DETECTOR.analyze_draft("delve plain")
        self.assertEqual(one["score"]["word_count"], 2)
        self.assertEqual(one["score"]["density"], 4.0)
        self.assertEqual(one["score"]["band"], "watch")

        two = DETECTOR.analyze_draft("delve facilitate")
        self.assertEqual(two["score"]["density"], 8.0)
        self.assertEqual(two["score"]["band"], "watch")

        three = DETECTOR.analyze_draft("delve facilitate leverage")
        self.assertEqual(three["score"]["density"], 12.0)
        self.assertEqual(three["score"]["band"], "heavy")

        strong = DETECTOR.analyze_draft("as an ai language model")
        self.assertEqual(strong["score"]["weighted_total"], 5)
        self.assertEqual(strong["score"]["density"], 20.0)
        self.assertEqual(strong["score"]["band"], "heavy")

    def test_1000_word_boundaries(self):
        cases = [
            (2, "clean", 2.0),
            (3, "watch", 3.0),
            (8, "watch", 8.0),
            (9, "heavy", 9.0),
        ]
        terms = ["delve", "facilitate", "leverage", "crucial", "seamless",
                 "holistic", "myriad", "foster", "realm", "pivot"]
        for count, band, density in cases:
            draft = word_draft(1000, terms[:count])
            result = DETECTOR.analyze_draft(draft)
            with self.subTest(count=count):
                self.assertEqual(result["score"]["word_count"], 1000)
                self.assertEqual(result["score"]["density"], density)
                self.assertEqual(result["score"]["band"], band)

    def test_reduction_target_heavy(self):
        terms = ["delve", "facilitate", "leverage", "crucial", "seamless",
                 "holistic", "myriad", "foster", "realm", "pivot",
                 "cadence", "streamline"]
        draft = word_draft(999, terms) + " \u2014"
        result = DETECTOR.analyze_draft(draft)
        score = result["score"]
        self.assertEqual(score["word_count"], 1000)
        self.assertEqual(score["band"], "heavy")
        target = score["reduction_target"]
        self.assertEqual(target["current_band"], "heavy")
        self.assertEqual(target["next_band_down"], "watch")
        self.assertEqual(target["points_to_next_band"], 5)
        self.assertEqual(target["points_to_clean"], 10)
        self.assertIsNone(target["nearest_boundary"])
        contributions = [item["contribution"] for item in target["top_targets"]]
        self.assertEqual(contributions, sorted(contributions, reverse=True))
        weak = [item for item in target["top_targets"] if item["tier"] == "weak"]
        self.assertEqual(len(weak), 1)
        self.assertEqual(weak[0]["id"], "unusualDashes")
        self.assertEqual(weak[0]["contribution"], 0)
        self.assertEqual(weak[0]["count"], 1)

    def test_reduction_target_watch_and_clean(self):
        terms = ["delve", "facilitate", "leverage", "crucial", "seamless"]
        watch = DETECTOR.analyze_draft(word_draft(1000, terms))["score"]
        self.assertEqual(watch["band"], "watch")
        self.assertEqual(watch["reduction_target"]["next_band_down"], "clean")
        self.assertEqual(watch["reduction_target"]["points_to_next_band"], 3)
        self.assertEqual(watch["reduction_target"]["points_to_clean"], 3)

        clean = DETECTOR.analyze_draft("plain text with nothing flagged")["score"]
        target = clean["reduction_target"]
        self.assertEqual(target["current_band"], "clean")
        self.assertIsNone(target["next_band_down"])
        self.assertEqual(target["points_to_next_band"], 0)
        self.assertEqual(target["points_to_clean"], 0)
        self.assertEqual(target["nearest_boundary"]["band"], "watch")
        self.assertEqual(target["nearest_boundary"]["threshold"], 3.0)

    def test_strong_hit_reduction_target_on_short_draft(self):
        target = DETECTOR.analyze_draft("as an ai language model")["score"][
            "reduction_target"
        ]
        self.assertEqual(target["points_to_next_band"], 4)
        self.assertEqual(target["points_to_clean"], 5)

    def test_top_targets_order_with_repeated_term(self):
        result = DETECTOR.analyze_draft("delve delve facilitate \u2014")
        targets = result["score"]["reduction_target"]["top_targets"]
        self.assertEqual(targets[0]["id"], "vocab-delve")
        self.assertEqual(targets[0]["contribution"], 2)
        self.assertEqual(targets[0]["count"], 2)
        self.assertEqual(targets[1]["contribution"], 1)


class CliTests(unittest.TestCase):
    def run_cli(self, args, stdin=""):
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            input=stdin,
            capture_output=True,
            text=True,
        )

    def test_stdin_default_exit_zero_with_findings(self):
        result = self.run_cli([], stdin="We delve into it.")
        self.assertEqual(result.returncode, 0)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["findings"][0]["id"], "vocab-delve")

    def test_stdin_default_exit_zero_without_findings(self):
        result = self.run_cli([], stdin="Plain prose only.")
        self.assertEqual(result.returncode, 0)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["findings"], [])

    def test_path_argument(self):
        with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False) as handle:
            handle.write("We facilitate change.")
            path = handle.name
        try:
            result = self.run_cli([path])
        finally:
            pathlib.Path(path).unlink()
        self.assertEqual(result.returncode, 0)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["findings"][0]["id"], "vocab-facilitate")

    def test_io_error_nonzero_stderr(self):
        result = self.run_cli(["/no/such/draft-file.md"])
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue(result.stderr.strip())

    def test_gate_pass_and_fail(self):
        clean_text = "Plain prose only."
        heavy_text = "as an ai language model"
        self.assertEqual(self.run_cli(["--gate", "clean"], clean_text).returncode, 0)
        self.assertEqual(self.run_cli(["--gate", "heavy"], heavy_text).returncode, 0)
        failed = self.run_cli(["--gate", "clean"], heavy_text)
        self.assertEqual(failed.returncode, 1)
        self.assertIn("band: heavy", failed.stderr)
        self.assertIn("density:", failed.stderr)
        self.assertIn("reduction_target:", failed.stderr)
        watch_text = "We delve into it."
        self.assertEqual(self.run_cli(["--gate", "clean"], watch_text).returncode, 1)
        self.assertEqual(self.run_cli(["--gate", "watch"], watch_text).returncode, 0)
        self.assertEqual(
            self.run_cli(["--gate", "watch"], heavy_text).returncode, 1
        )

    def test_unknown_gate_is_usage_error(self):
        result = self.run_cli(["--gate", "bogus"], "Plain text.")
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue(result.stderr.strip())


if __name__ == "__main__":
    unittest.main(verbosity=2)
