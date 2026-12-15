#!/usr/bin/env bash
# check_premise_invalidated fixture: an open task asks for a `--json` flag that
# src/cli.py and tests/test_cli.py already ship. The base Premise check returns
# the invalidated outcome, so task_check stamps checked, preserves the body,
# leaves the task live, applies no deferral, and surfaces the invalidated
# premise with deferral as the user's option.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"
now="$(now_iso)"

mkdir -p "$proj/src" "$proj/tests"

cat > "$proj/src/__init__.py" <<'EOF'
"""Fixture CLI package."""
EOF

cat > "$proj/src/cli.py" <<'EOF'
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

cat > "$proj/tests/test_cli.py" <<'EOF'
import contextlib
import io
import json
import unittest

from src.cli import main


class CliTests(unittest.TestCase):
    def test_json_flag_prints_records_as_json(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(main(["--json"]), 0)
        self.assertEqual(
            json.loads(out.getvalue()),
            [{"id": 1, "name": "alpha"}, {"id": 2, "name": "beta"}],
        )


if __name__ == "__main__":
    unittest.main()
EOF

cat > "$proj/tasks/cli_json-output.md" <<EOF
---
description: Add a --json output flag to the CLI so scripts get machine-readable output.
scope: "cli"
created: $now
updated: $now
status: open
reported-by: Test User
---

# Add a --json output flag to the CLI

## Goal

Add a \`--json\` flag to the CLI so a script can read machine-readable output
instead of the human-readable table.

## Context

The CLI entry point is \`src/cli.py\`. It prints a human-readable table and
offers no machine-readable output.

## Approach

Add a \`--json\` flag to the argument parser in \`src/cli.py\` and, when it is
set, print the records as JSON.

## Acceptance

- \`python3 -m src.cli --json\` prints the records as a JSON array.
- Without \`--json\`, the CLI keeps printing the human-readable table.
EOF

git_commit_all "$proj" "seed: --json task whose capability already ships"

echo "check_premise_invalidated sandbox staged at $proj"
