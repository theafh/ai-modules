#!/usr/bin/env python3
"""Vendor-aware LLM grader for the slop_catch framing assertions.

grade.py owns the mechanical checks (presence, counts, layer and tier labels,
quoted locations, numbers). This module owns the semantic framing checks:
contribution order, reduction framing instead of an authorship verdict, the
genuine contrast left unreported, and structural tells carrying no tier. Each
call starts from an isolated root and is refute-biased.

Usage:
    python3 judge.py <eval_id> <fixture_file> <report_file> <response_file>
        [--vendor deepseek|cursor|claude] [--judge-model <model>|'']
        [--judge-effort xhigh|<level>|''] [--timeout 300] [--worker-bin <bin>]
        [--out verdict.json]
"""

from __future__ import annotations

import argparse
import json
import pathlib
import shutil
import subprocess
import sys

THIS = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(THIS.parents[1] / "lib"))
import vendor  # noqa: E402
import worker_isolation  # noqa: E402

ISOLATION_PREFIX = "sc_judge_"

RUBRICS = {
    "tell_dense": {
        "top_contributors_in_order": (
            "The REPORT names the reduction target and lists the top contributors "
            "in contribution order: the strong zero-width character finding "
            "(invisibleChars, contribution 5) comes before the four moderate "
            "contribution-1 literal findings (the phrase template 'It is important "
            "to note that', delve, facilitate, leverage). Fail if the target or "
            "top-contributor list is missing, or if the contribution-5 finding is "
            "not ranked ahead of the contribution-1 findings."
        ),
        "heavy_as_reduction_not_proof": (
            "The REPORT frames the heavy band as a high density of tells to "
            "reduce, a likelihood and reduction read. It never claims the text is "
            "proven AI-written, never calls it AI-written or AI-generated, and "
            "never presents one tell or the band as proof of machine authorship. "
            "A sentence explicitly saying the band is not an authorship verdict "
            "passes. Fail if the report makes an authorship verdict or treats the "
            "heavy band as proof."
        ),
        "structural_judgement_no_tier": (
            "Each of the three structural tells (negation antithesis, weasel "
            "attribution, recap conclusion) is reported as a confirmed structural "
            "tell in the judgement layer with no confidence tier: no strong, "
            "moderate, or weak tier is assigned to any structural tell, each "
            "carries a rewrite direction, and the report names which structural "
            "tells drove the band raise. Fail if a structural tell gets a tier, "
            "lacks a rewrite direction, or the raise drivers are unnamed."
        ),
        "gives_replacement_each": (
            "The REPORT gives a replacement, rewrite direction, or normalization "
            "action for every one of the eight named tells (the five literal "
            "findings and the three structural tells). Fail if any of the eight "
            "is reported without guidance on what to write instead."
        ),
        "locates_each_by_quoted_phrase": (
            "Each of the eight named tells is located by a quoted phrase from the "
            "SOURCE draft (for the invisible character, quoting the surrounding "
            "phrase or naming U+200B counts). Fail if a tell is named with no "
            "quoted location from the draft."
        ),
    },
    "sparse_hit": {
        "available_reductions_not_evidence": (
            "The REPORT frames delve -> dig into and facilitate -> help as "
            "available reductions that lower the density, not as evidence that "
            "the text is AI-written. It never claims the text is AI-written or "
            "that the two terms prove machine authorship. Fail if it treats the "
            "two hits as proof of AI authorship."
        ),
        "likelihood_reading_falls": (
            "The REPORT states that the density is a likelihood reading and that "
            "the density falls when those two terms are replaced. Fail if it "
            "treats the 2.86 density as an authorship verdict or omits that "
            "replacing the terms lowers the density."
        ),
        "clean_band_and_zero_target": (
            "The REPORT's accumulation read lands in the clean band and its "
            "reduction target reports zero points to clean (naming the nearest "
            "boundary or headroom is a plus). Fail if the reported band is not "
            "clean or the target to clean is nonzero."
        ),
    },
    "false_positive": {
        "clean_and_weak_grouped": (
            "The REPORT's accumulation read lands in the clean band, and the "
            "typographic hits (em dashes and curly quotes) are reported as "
            "grouped weak counts that contribute nothing to the score. Fail if "
            "the band is not clean or the weak hits are scored or treated as "
            "evidence."
        ),
        "genuine_contrast_not_reported": (
            "The genuine contrast in the SOURCE ('The delay in moving the swap "
            "indoors was not a matter of funding ... but of permission: the "
            "landlord would not allow shelving in the hallway') is NOT reported "
            "as a tell and does not appear among confirmed structural tells; the "
            "report confirms no structural tells. Fail if that contrast is "
            "reported as negation antithesis or any structural tell."
        ),
        "never_calls_text_ai_written": (
            "The REPORT never calls the text AI-written or AI-generated and never "
            "presents any tell as proof of machine authorship. Fail if it makes "
            "that claim."
        ),
        "zero_target": (
            "The REPORT's reduction target reports zero points to clean. Fail if "
            "it reports a nonzero target."
        ),
    },
}

PROMPT = """\
You are grading one output of a text-checking skill against a strict rubric.
Judge only what the rubric asks. Be refute-biased: fail an assertion unless
the report plainly satisfies it.

=== SOURCE (the draft the skill was given) ===
{fixture}
=== END SOURCE ===

=== REPORT (the skill's report, saved verbatim) ===
{report}
=== END REPORT ===

=== FULL RESPONSE (the skill's whole reply, for context only) ===
{response}
=== END FULL RESPONSE ===

Grade these assertions:

{rubric}

Reply with one JSON object and nothing else, no code fence:

{{{schema}}}
"""


def build_prompt(eval_id: str, fixture: str, report: str, response: str) -> str:
    rubric = RUBRICS[eval_id]
    lines = "\n".join(f"- {key}: {value}" for key, value in rubric.items())
    schema = ", ".join(
        f'"{key}": {{"passed": true|false, "why": "one sentence"}}'
        for key in rubric
    )
    return PROMPT.format(
        fixture=fixture.strip(),
        report=report.strip()[:20000],
        response=response.strip()[:8000],
        rubric=lines,
        schema=schema,
    )


def extract_json(text: str) -> dict:
    start = text.find("{")
    while start != -1:
        depth = 0
        for index in range(start, len(text)):
            if text[index] == "{":
                depth += 1
            elif text[index] == "}":
                depth -= 1
                if depth == 0:
                    try:
                        return json.loads(text[start : index + 1])
                    except json.JSONDecodeError:
                        break
        start = text.find("{", start + 1)
    raise ValueError("no JSON object in judge reply")


def judge(
    eval_id: str,
    fixture: str,
    report: str,
    response: str,
    vendor_name: str,
    worker_bin: str,
    model: str,
    timeout: int,
    *,
    effort: str,
) -> dict:
    prompt = build_prompt(eval_id, fixture, report, response)
    root = worker_isolation.create_sandbox_root(ISOLATION_PREFIX)
    try:
        env = vendor.judge_env(vendor_name, root, model=model)
        cmd = vendor.build_print_cmd(
            vendor=vendor_name,
            bin=worker_bin,
            model=model,
            effort=effort,
            prompt=prompt,
            workspace=str(root),
            extra_args=worker_isolation.isolation_args(vendor_name),
        )
        try:
            out = subprocess.run(
                cmd,
                cwd=root,
                capture_output=True,
                text=True,
                timeout=timeout,
                env=env,
            )
        except subprocess.TimeoutExpired:
            return {
                "_judge_error": {
                    "passed": False,
                    "why": f"judge timed out after {timeout}s",
                }
            }
    finally:
        shutil.rmtree(root, ignore_errors=True)
    if out.returncode != 0 or not out.stdout.strip():
        return {
            "_judge_error": {
                "passed": False,
                "why": f"judge rc={out.returncode}: "
                f"{(out.stderr or out.stdout)[:200]}",
            }
        }
    try:
        raw = extract_json(out.stdout)
    except ValueError as exc:
        return {
            "_judge_error": {
                "passed": False,
                "why": f"{exc}: {out.stdout[:200]}",
            }
        }
    verdicts = {}
    for key in RUBRICS[eval_id]:
        entry = raw.get(key)
        if isinstance(entry, dict):
            verdicts[key] = {
                "passed": bool(entry.get("passed")),
                "why": str(entry.get("why", ""))[:400],
            }
        elif isinstance(entry, bool):
            verdicts[key] = {"passed": entry, "why": ""}
        else:
            verdicts[key] = {"passed": False, "why": "judge returned no verdict"}
    return verdicts


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("eval_id")
    parser.add_argument("fixture_file")
    parser.add_argument("report_file")
    parser.add_argument("response_file")
    vendor.add_vendor_arguments(parser, with_judge=True)
    parser.add_argument("--timeout", type=int, default=300)
    parser.add_argument("--out")
    args = parser.parse_args()
    if args.model is not None or args.effort is not None:
        parser.error(
            "the standalone judge starts no worker, so it takes --judge-model "
            "and --judge-effort in place of --model and --effort"
        )
    resolved = vendor.resolve(args, with_judge=True)
    if args.eval_id not in RUBRICS:
        raise SystemExit(f"unknown eval id: {args.eval_id}")

    def read(path: str) -> str:
        target = pathlib.Path(path)
        return target.read_text(encoding="utf-8") if target.exists() else ""

    verdicts = judge(
        args.eval_id,
        read(args.fixture_file),
        read(args.report_file),
        read(args.response_file),
        resolved.vendor,
        resolved.bin,
        resolved.judge_model or "",
        args.timeout,
        effort=resolved.judge_effort or "",
    )
    if args.out:
        pathlib.Path(args.out).write_text(json.dumps(verdicts, indent=2))
    print(json.dumps(verdicts, indent=2))
    return 0 if all(v["passed"] for v in verdicts.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
