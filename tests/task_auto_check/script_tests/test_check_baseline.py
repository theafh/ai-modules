#!/usr/bin/env python3
"""Unit tests for task_auto_check's bundled check_baseline.py script."""

import os
import shutil
import subprocess
import sys
import tempfile

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
SCRIPT = os.path.join(
    REPO_ROOT, "plugins", "ai_dev", "skills", "task_auto_check", "scripts", "check_baseline.py"
)

FIXTURE = """---
description: "Fixture task."
scope: plugins/ai_dev/skills/task_auto_check
created: 2026-12-25T11:02:32Z
updated: 2026-12-28T20:47:59Z
status: ready
reported-by: "Andreas Hoffmann"
---

# Fixture

## Goal

Fixture body.
"""


def run(task_path, baseline_path):
    return subprocess.run(
        [sys.executable, SCRIPT, task_path, baseline_path],
        capture_output=True,
        text=True,
    )


def check(label, condition, detail=""):
    if condition:
        print("ok: " + label)
        return 0
    print("FAIL: " + label + (" — " + detail if detail else ""))
    return 1


def main():
    failures = 0

    help_run = subprocess.run([sys.executable, SCRIPT, "--help"], capture_output=True, text=True)
    failures += check("--help exits 0", help_run.returncode == 0, help_run.stderr)
    failures += check(
        "--help documents the interface",
        "TASK_FILE" in help_run.stdout and "BASELINE_FILE" in help_run.stdout,
        help_run.stdout,
    )

    tmp = tempfile.mkdtemp(prefix="check_baseline_test_")
    try:
        baseline = os.path.join(tmp, "baseline-task.txt")
        task = os.path.join(tmp, "task.md")
        with open(baseline, "w", encoding="utf-8") as handle:
            handle.write(FIXTURE)

        # Unchanged fixture: clean, exit 0.
        with open(task, "w", encoding="utf-8") as handle:
            handle.write(FIXTURE)
        result = run(task, baseline)
        failures += check(
            "unchanged fixture is clean",
            result.returncode == 0 and result.stdout.strip() == "clean",
            "rc=%s out=%r" % (result.returncode, result.stdout),
        )

        # Changed updated stamp: diverged: updated, non-zero.
        changed = FIXTURE.replace("updated: 2026-12-28T20:47:59Z", "updated: 2026-12-29T00:00:00Z")
        with open(task, "w", encoding="utf-8") as handle:
            handle.write(changed)
        result = run(task, baseline)
        failures += check(
            "changed updated stamp diverges",
            result.returncode != 0
            and result.stdout.strip().startswith("diverged:")
            and "updated" in result.stdout,
            "rc=%s out=%r" % (result.returncode, result.stdout),
        )

        # Changed status field: diverged: status, non-zero.
        changed = FIXTURE.replace("status: ready", "status: checked")
        with open(task, "w", encoding="utf-8") as handle:
            handle.write(changed)
        result = run(task, baseline)
        failures += check(
            "changed status field diverges",
            result.returncode != 0
            and result.stdout.strip().startswith("diverged:")
            and "status" in result.stdout,
            "rc=%s out=%r" % (result.returncode, result.stdout),
        )

        # Changed body: diverged: body, non-zero.
        changed = FIXTURE.replace("Fixture body.", "Fixture body changed.")
        with open(task, "w", encoding="utf-8") as handle:
            handle.write(changed)
        result = run(task, baseline)
        failures += check(
            "changed body diverges",
            result.returncode != 0
            and result.stdout.strip().startswith("diverged:")
            and "body" in result.stdout,
            "rc=%s out=%r" % (result.returncode, result.stdout),
        )

        # Missing live file: diverged, non-zero.
        missing = os.path.join(tmp, "missing-task.md")
        result = run(missing, baseline)
        failures += check(
            "missing task file diverges",
            result.returncode != 0 and result.stdout.strip().startswith("diverged:"),
            "rc=%s out=%r" % (result.returncode, result.stdout),
        )
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    if failures:
        print("%d check(s) failed" % failures)
        return 1
    print("all check_baseline checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
