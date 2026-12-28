#!/usr/bin/env python3
"""Compare a live task file against a task_auto_check baseline artifact.

Usage:
    check_baseline.py --help
    check_baseline.py TASK_FILE BASELINE_FILE

TASK_FILE is the live task file. BASELINE_FILE is the run's baseline artifact,
`.task_auto_check/<task-file-stem>/baseline-task.txt`.

The script reads both files in full and compares the live task file's `updated`
stamp, `status` field, and body content against the baseline. It prints
`clean` and exits 0 when they match. Otherwise it prints
`diverged: <fields>` — a comma-separated list of `missing`, `baseline-missing`,
`updated`, `status`, and `body` — and exits 1.
"""

import re
import sys


def split_task(text):
    """Return (frontmatter, body) from a task file's text."""
    lines = text.splitlines(keepends=True)
    if not lines or lines[0].strip() != "---":
        return "", text
    for index in range(1, len(lines)):
        if lines[index].strip() == "---":
            return "".join(lines[1:index]), "".join(lines[index + 1:])
    return "", text


def frontmatter_value(frontmatter, key):
    pattern = re.compile(r"^" + re.escape(key) + r":[ \t]*(.*)$", re.MULTILINE)
    match = pattern.search(frontmatter)
    if not match:
        return None
    value = match.group(1).strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
        value = value[1:-1]
    return value


def parse_task(text):
    frontmatter, body = split_task(text)
    return {
        "updated": frontmatter_value(frontmatter, "updated"),
        "status": frontmatter_value(frontmatter, "status"),
        "body": body,
    }


def main(argv):
    if any(arg in ("-h", "--help") for arg in argv):
        print(__doc__.strip())
        return 0
    if len(argv) != 2:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    task_path, baseline_path = argv

    try:
        with open(task_path, "r", encoding="utf-8") as handle:
            live_text = handle.read()
    except FileNotFoundError:
        print("diverged: missing")
        return 1
    except OSError:
        print("diverged: missing")
        return 1

    try:
        with open(baseline_path, "r", encoding="utf-8") as handle:
            baseline_text = handle.read()
    except OSError:
        print("diverged: baseline-missing")
        return 1

    live = parse_task(live_text)
    baseline = parse_task(baseline_text)
    fields = [name for name in ("updated", "status", "body") if live[name] != baseline[name]]
    if fields:
        print("diverged: " + ", ".join(fields))
        return 1
    print("clean")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
