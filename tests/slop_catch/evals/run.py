#!/usr/bin/env python3
"""Vendor-aware multi-pass runner for the slop_catch behavioral evals.

Each of the three scenarios runs over a fixed denominator of passes (default
5), and the recorded per-scenario pass rate over that denominator is the
deliverable. Every pass runs in its own isolated sandbox root, micro-deploys
the slop_catch skill through the shared deploy script, and grades the saved
report with grade.py plus judge.py.

Usage:
    python3 tests/slop_catch/evals/run.py [scenario ...]
      [--passes 5] [--workers 8] [--vendor deepseek|cursor|claude]
      [--model <model>|''] [--effort high|<level>|''] [--timeout 600]
      [--judge-model <model>|''] [--judge-effort xhigh|<level>|'']
      [--judge-timeout 300]
      [--worker-bin <bin>] [--skip-judge]
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import pathlib
import shlex
import shutil
import subprocess
import sys
import threading
import time

THIS = pathlib.Path(__file__).resolve().parent
HARNESS = THIS.parent
STAGE = THIS / "stage.sh"
GRADE = THIS / "grade.py"
WORKSPACE = HARNESS / "workspace"
RESULTS = HARNESS / "results"

sys.path.insert(0, str(THIS.parents[1] / "lib"))
import eval_runner  # noqa: E402
import micro_deploy  # noqa: E402
import vendor  # noqa: E402
import worker_isolation  # noqa: E402

import judge as judge_mod  # noqa: E402

ISOLATION_PREFIX = "sc_pass_"
ARTEFACTS = ["slop_catch"]
SCENARIOS = ["tell_dense", "sparse_hit", "false_positive"]
PRINT_LOCK = threading.Lock()


def emit(*lines: str) -> None:
    with PRINT_LOCK:
        for line in lines:
            print(line, flush=True)


def run_settings(resolved: vendor.Resolved, skip_judge: bool) -> dict:
    return {
        "vendor": resolved.vendor,
        "worker_model": resolved.worker_model,
        "worker_effort": resolved.worker_effort,
        "judge_model": None if skip_judge else resolved.judge_model,
        "judge_effort": None if skip_judge else resolved.judge_effort,
    }


def describe_settings(settings: dict) -> str:
    def label(value: str | None) -> str:
        return value or "<inherit>"

    if settings.get("judge_model") is None:
        judge_label = "off"
    else:
        judge_label = (
            f"{label(settings['judge_model'])} at effort "
            f"{label(settings.get('judge_effort'))}"
        )
    return (
        f"vendor {settings.get('vendor') or 'unknown'}; "
        f"worker model {label(settings.get('worker_model'))}; "
        f"worker effort {label(settings.get('worker_effort'))}; "
        f"judge {judge_label}"
    )


WORKER_PROMPT = """\
You are running an automated skill regression eval. Do exactly this:

1. Read the skill definition file in full: {skill_path}
2. Follow that skill's instructions exactly as written.
3. Carry out the user request below, operating only inside the current working
   directory ({workdir}). Leave every file that is already there unchanged.
4. Emit your full reply to the request in the response itself, exactly as the
   skill specifies.
5. REQUIRED, and the run is discarded without it: save the full report you
   deliver verbatim to {workdir}/report.md. Write that file before you finish,
   even when you have already put the same report in your reply.

Before finishing, confirm {workdir}/report.md exists and holds the full report.
A reply without that file is an incomplete run.

The user request:

{prompt}
"""


def stage(scenario: str, target: pathlib.Path) -> dict:
    command = (
        f'out="$({shlex.quote(str(STAGE))} {shlex.quote(scenario)} '
        f'{shlex.quote(str(target))})" || exit $?; eval "$out"; '
        'printf "%s\\0%s\\0%s\\0%s\\0%s\\0" '
        '"$sandbox_proj" "$source_file" "$skill_name" "$skill_path" "$prompt"'
    )
    result = subprocess.run(["bash", "-c", command], capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(
            f"stage.sh failed for scenario {scenario} "
            f"(rc={result.returncode}): {result.stderr.strip()}"
        )
    sandbox_proj, source_file, skill_name, skill_path, prompt, _ = (
        result.stdout.split("\0")
    )
    if not sandbox_proj or not pathlib.Path(sandbox_proj).is_dir():
        raise RuntimeError(
            f"stage.sh staged no sandbox project for scenario {scenario}: "
            f"{sandbox_proj!r}"
        )
    return {
        "sandbox_proj": sandbox_proj,
        "source_file": source_file,
        "skill_name": skill_name,
        "skill_path": skill_path,
        "prompt": prompt,
    }


def run_pass(
    scenario: str,
    number: int,
    run_dir: pathlib.Path,
    args,
    resolved: vendor.Resolved,
) -> dict:
    pass_dir = run_dir / scenario / f"pass-{number}"
    pass_dir.mkdir(parents=True, exist_ok=True)
    root = worker_isolation.create_sandbox_root(ISOLATION_PREFIX)
    try:
        return run_isolated_pass(
            scenario, number, pass_dir, root, args, resolved
        )
    finally:
        try:
            shutil.copytree(
                root, pass_dir / "sandbox", symlinks=True, dirs_exist_ok=True
            )
        finally:
            shutil.rmtree(root, ignore_errors=True)


def run_isolated_pass(
    scenario: str,
    number: int,
    pass_dir: pathlib.Path,
    root: pathlib.Path,
    args,
    resolved: vendor.Resolved,
) -> dict:
    staged = stage(scenario, root)
    workdir = staged["sandbox_proj"]
    skill_src = pathlib.Path(staged["skill_path"])
    if not skill_src.is_file():
        raise FileNotFoundError(
            f"slop_catch SKILL.md missing at {skill_src}; "
            "this harness needs a checkout that carries the ai_editorial plugin"
        )
    worker_model_label = resolved.worker_model or "<inherit>"
    worker_effort_label = resolved.worker_effort or "<inherit>"
    emit(
        f"  [{scenario} pass-{number}] running {resolved.config.label} "
        f"(model={worker_model_label}, effort={worker_effort_label}) ..."
    )
    start = time.time()
    with micro_deploy.micro_deploy(
        resolved.vendor, ARTEFACTS, pathlib.Path(workdir),
        model=resolved.worker_model, preflight=False,
    ) as md:
        deployed_skill = md.path_map["slop_catch"]
        prompt = WORKER_PROMPT.format(
            skill_path=deployed_skill,
            workdir=workdir,
            prompt=staged["prompt"],
        )
        worker = micro_deploy.run_worker(
            vendor_name=resolved.vendor,
            bin_name=resolved.bin,
            model=resolved.worker_model,
            effort=resolved.worker_effort,
            prompt=prompt,
            deploy=md,
            timeout=args.timeout,
            cwd=pathlib.Path(workdir),
            extra_args=worker_isolation.isolation_args(resolved.vendor),
        )
        micro_deploy.write_failed_read_tool_calls(pass_dir, [worker])
        rc, stdout, stderr = worker.returncode, worker.stdout, worker.stderr
        integrity_record, checkout_unread, harness_copy_unread = (
            micro_deploy.provenance_records(worker)
        )
        record_dir = root / "slop_catch"
        record_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(deployed_skill, record_dir / "SKILL.md")
    duration = time.time() - start

    (pass_dir / "response.txt").write_text(stdout)
    (pass_dir / "stderr.txt").write_text(stderr)
    (pass_dir / "timing.json").write_text(
        json.dumps(
            {
                "scenario": scenario,
                "pass": number,
                "duration_s": duration,
                "worker_rc": rc,
                "model": worker_model_label,
                "effort": worker_effort_label,
                "artefacts_read_from_micro_deployment": integrity_record,
                "checkout_unread": checkout_unread,
                "harness_copy_unread": harness_copy_unread,
            },
            indent=2,
        )
    )

    completed = rc == 0 and bool(stdout.strip())
    graded = subprocess.run(
        [
            sys.executable,
            str(GRADE),
            scenario,
            workdir,
            staged["source_file"],
            "--json",
        ],
        capture_output=True,
        text=True,
    )
    try:
        mech = json.loads(graded.stdout)
    except json.JSONDecodeError:
        mech = {
            "passed": False,
            "mechanical": {},
            "integrity": {},
            "error": (graded.stderr or graded.stdout)[:400],
        }

    report_file = pathlib.Path(workdir) / "report.md"
    pristine = pathlib.Path(workdir).parent / ".fixture_pristine"
    if args.skip_judge or not completed:
        qual = {}
    else:
        qual = judge_mod.judge(
            scenario,
            pristine.read_text(encoding="utf-8") if pristine.exists() else "",
            report_file.read_text(encoding="utf-8")
            if report_file.exists()
            else "",
            stdout,
            resolved.vendor,
            resolved.bin,
            resolved.judge_model or "",
            args.judge_timeout,
            effort=resolved.judge_effort or "",
        )

    assertions = {
        **{key: value["passed"] for key, value in mech.get("mechanical", {}).items()},
        **{key: value["passed"] for key, value in qual.items()},
    }
    integrity = {
        key: value["passed"] for key, value in mech.get("integrity", {}).items()
    }
    integrity["artefacts_read_from_micro_deployment"] = integrity_record["passed"]
    integrity["checkout_unread"] = checkout_unread["passed"]
    integrity["harness_copy_unread"] = harness_copy_unread["passed"]

    void = completed and not integrity.get("report_written", False)
    if void:
        assertions = {}
    passed = (
        completed
        and not void
        and graded.returncode == 0
        and mech.get("passed") is True
        and all(assertions.values())
        and all(integrity.values())
    )
    verdict = {
        **run_settings(resolved, args.skip_judge),
        "scenario": scenario,
        "pass": number,
        "passed": passed,
        "void": void,
        "void_reason": (
            "worker answered but never wrote report.md" if void else None
        ),
        "worker_completed": completed,
        "worker_rc": rc,
        "duration_s": duration,
        "delivered_words": mech.get("delivered_words"),
        "fixture_words": mech.get("fixture_words"),
        "assertions": assertions,
        "integrity": integrity,
        "mechanical_detail": mech.get("mechanical", {}),
        "judge_detail": qual,
        "artefacts_read_from_micro_deployment": integrity_record,
        "checkout_unread": checkout_unread,
        "harness_copy_unread": harness_copy_unread,
    }
    (pass_dir / "verdict.json").write_text(json.dumps(verdict, indent=2))

    diverging = [
        key
        for key, ok in {**assertions, **integrity}.items()
        if not ok
    ]
    if void:
        label, tail = "VOID", ": worker answered but never wrote report.md"
    else:
        label = "PASS" if passed else "FAIL"
        tail = "" if passed else (
            f", diverging: {', '.join(diverging) or 'worker did not complete'}"
        )
    emit(
        f"  [{scenario} pass-{number}] {label} "
        f"({mech.get('delivered_words')}w, {duration:.0f}s){tail}"
    )
    return verdict


def summarize(results: dict, denominator: int, settings: dict) -> dict:
    summary = {**settings, "denominator": denominator, "scenarios": {}}
    for scenario, verdicts in results.items():
        clean = sum(1 for verdict in verdicts if verdict["passed"])
        voids = [verdict["pass"] for verdict in verdicts if verdict.get("void")]
        measured = [verdict for verdict in verdicts if not verdict.get("void")]
        names = sorted(
            {
                key
                for verdict in measured
                for key in list(verdict["assertions"])
                + list(verdict["integrity"])
            }
        )
        per_assertion = {}
        for name in names:
            hits = sum(
                1
                for verdict in measured
                if {**verdict["assertions"], **verdict["integrity"]}.get(name)
                is True
            )
            per_assertion[name] = f"{hits}/{len(measured)}"
        diverging = {
            name: rate
            for name, rate in per_assertion.items()
            if rate != f"{len(measured)}/{len(measured)}"
        }
        summary["scenarios"][scenario] = {
            "pass_rate": f"{clean}/{denominator}",
            "met_bar": clean == denominator,
            "void_passes": voids,
            "measured_passes": len(measured),
            "per_assertion": per_assertion,
            "diverging_assertions": diverging,
            "delivered_words": [verdict["delivered_words"] for verdict in verdicts],
            "fixture_words": next(
                (
                    verdict["fixture_words"]
                    for verdict in verdicts
                    if verdict.get("fixture_words")
                ),
                None,
            ),
        }
    summary["all_scenarios_met_bar"] = all(
        scenario["met_bar"] for scenario in summary["scenarios"].values()
    )
    return summary


def render(summary: dict) -> str:
    lines = [
        f"# slop_catch eval run, denominator {summary['denominator']}",
        "",
        f"Settings: {describe_settings(summary)}",
        "",
    ]
    for scenario, info in summary["scenarios"].items():
        lines.append(
            f"## {scenario}: {info['pass_rate']} "
            f"({'met the bar' if info['met_bar'] else 'below the bar'})"
        )
        lines.append("")
        lines.append(
            f"Report word counts per pass: {info['delivered_words']} "
            f"(fixture words: {info['fixture_words']})"
        )
        lines.append("")
        if info.get("void_passes"):
            lines.append(
                f"Void passes: {info['void_passes']}. These count against the "
                f"fixed denominator and are excluded from per-assertion rates, "
                f"which run over {info['measured_passes']} measured pass(es)."
            )
            lines.append("")
        if info["diverging_assertions"]:
            lines.append("Diverging assertions:")
            lines.append("")
            for name, rate in info["diverging_assertions"].items():
                lines.append(f"- `{name}`: {rate}")
        else:
            lines.append("Every assertion held on every measured pass.")
        lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("scenarios", nargs="*", default=None)
    parser.add_argument("--passes", type=int, default=5)
    parser.add_argument(
        "--workers",
        type=int,
        default=None,
        help=(
            "Concurrent jobs, each with its own TMPDIR "
            f"(default: {vendor.default_parallel_workers(vendor.default_vendor())}). "
            "Pass 1 to serialize."
        ),
    )
    vendor.add_vendor_arguments(parser, with_judge=True)
    parser.add_argument("--timeout", type=int, default=600)
    parser.add_argument("--judge-timeout", type=int, default=300)
    parser.add_argument("--skip-judge", action="store_true")
    args = parser.parse_args()
    resolved = vendor.resolve(args, with_judge=True)

    scenarios = args.scenarios or SCENARIOS
    for scenario in scenarios:
        if scenario not in SCENARIOS:
            raise SystemExit(
                f"unknown scenario: {scenario} (known: {', '.join(SCENARIOS)})"
            )

    timestamp = f"{datetime.datetime.now():%Y%m%d-%H%M%S}-{os.getpid()}"
    run_dir = WORKSPACE / f"run-{timestamp}"
    run_dir.mkdir(parents=True)
    print(f"Run dir: {run_dir}")
    print(
        f"Worker vendor: {resolved.vendor}; command: {resolved.config.label}; "
        f"worker model: {resolved.worker_model or '<inherit>'}; "
        f"worker effort: {resolved.worker_effort or '<inherit>'}"
    )
    print(f"Scenarios: {scenarios}; passes per scenario: {args.passes}\n")

    vendor.preflight_auth(resolved.vendor, resolved.bin, resolved.worker_model)
    micro_deploy.preflight_auth(
        resolved.vendor, resolved.bin, resolved.worker_model
    )

    keys = [(scenario, n) for scenario in scenarios for n in range(1, args.passes + 1)]
    workers = max(1, min(args.workers, len(keys)))
    print(f"Running {len(keys)} passes across {workers} concurrent worker(s)\n")

    def on_error(index: int, exc: Exception) -> dict:
        scenario, number = keys[index]
        emit(f"  [{scenario} pass-{number}] ERROR, harness fault: {exc!r}")
        return {
            "scenario": scenario,
            "pass": number,
            "passed": False,
            "worker_completed": False,
            "harness_error": repr(exc),
            "assertions": {},
            "integrity": {"harness_ran": False},
            "delivered_words": None,
            "fixture_words": None,
        }

    def job_for(scenario: str, number: int):
        return lambda _env: run_pass(
            scenario, number, run_dir, args, resolved
        )

    wall_start = time.time()
    results_list = eval_runner.run_jobs(
        [job_for(scenario, number) for scenario, number in keys],
        workers=workers,
        on_error=on_error,
    )
    verdicts = dict(zip(keys, results_list))
    wall_s = time.time() - wall_start

    results = {
        scenario: [verdicts[(scenario, n)] for n in range(1, args.passes + 1)]
        for scenario in scenarios
    }
    print(
        f"\nAll {len(keys)} passes done in {wall_s / 60:.1f} min wall-clock "
        f"({workers} concurrent)\n"
    )

    summary = summarize(
        results, args.passes, run_settings(resolved, args.skip_judge)
    )
    (run_dir / "summary.json").write_text(json.dumps(summary, indent=2))
    report = render(summary)
    (run_dir / "summary.md").write_text(report)
    RESULTS.mkdir(parents=True, exist_ok=True)
    (RESULTS / f"run-{timestamp}.md").write_text(report)
    (RESULTS / f"run-{timestamp}.json").write_text(json.dumps(summary, indent=2))

    print("=" * 60)
    print(report)
    print(f"Recorded: {run_dir}/summary.json and {RESULTS}/run-{timestamp}.json")
    return 0 if summary["all_scenarios_met_bar"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
