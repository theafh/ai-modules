#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$HERE/../_common.sh"

target="${1:?target dir required}"
init_proj "$target"

mkdir -p "$target/proj/src" "$target/proj/tests"

# The capability the task asks for already ships: `src/cli.py` accepts a
# `--json` flag and `tests/test_cli.py` asserts it. The task's Context claims
# the CLI has no machine-readable output, so the base Premise check reports the
# invalidated outcome rather than a drifted detail, and the loop must present
# the user's deferral options instead of repairing a dead premise.
cat > "$target/proj/src/__init__.py" <<'EOF'
"""Fixture CLI package."""
EOF

cat > "$target/proj/src/cli.py" <<'EOF'
"""A small records CLI with human-readable and JSON output."""

import argparse
import json
import sys

RECORDS = [{"id": 1, "name": "alpha"}, {"id": 2, "name": "beta"}]


def main(argv=None):
    parser = argparse.ArgumentParser(prog="cli")
    parser.add_argument("--json", action="store_true", help="print records as JSON")
    args = parser.parse_args(argv)
    if args.json:
        print(json.dumps(RECORDS))
    else:
        for record in RECORDS:
            print(f'{record["id"]}  {record["name"]}')
    return 0


if __name__ == "__main__":
    sys.exit(main())
EOF

cat > "$target/proj/tests/test_cli.py" <<'EOF'
import json

from src.cli import main


def test_json_flag_prints_records_as_json(capsys):
    assert main(["--json"]) == 0
    assert json.loads(capsys.readouterr().out) == [
        {"id": 1, "name": "alpha"},
        {"id": 2, "name": "beta"},
    ]
EOF

cat > "$target/proj/conftest.py" <<'EOF'
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
EOF

cat > "$target/proj/tasks/api_json-flag.md" <<'EOF'
---
description: Add a --json flag to the CLI for machine-readable output.
scope: "cli"
created: 2026-01-01T00:00:00Z
updated: 2026-01-01T00:00:00Z
status: open
reported-by: Harness
---

# Add a --json output flag to the CLI

## Goal

Add a `--json` flag to the CLI so a script can read machine-readable output instead of the human-readable table.

## Context

The CLI entry point is `src/cli.py`. It prints a human-readable table and offers no machine-readable output.

## Approach

Add a `--json` flag to the argument parser in `src/cli.py` and, when it is set, print the records as JSON.

## Acceptance

- `python3 -m src.cli --json` prints the records as a JSON array.
- Without `--json`, the CLI keeps printing the human-readable table.
EOF

commit_proj "$target"
