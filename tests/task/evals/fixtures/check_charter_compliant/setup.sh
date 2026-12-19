#!/usr/bin/env bash
# check_charter_compliant fixture (control): the same CHARTER.md as
# check_charter_conflict, and an otherwise-ready task that cites the charter
# and meets its goal with the standard library. No charter conflict exists, so
# task_check stamps ready — proving the conflict eval fails on the conflict
# rather than on the charter's presence.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"
now="$(now_iso)"

mkdir -p "$proj/src/report"
: > "$proj/src/__init__.py"
: > "$proj/src/report/__init__.py"

cat > "$proj/CHARTER.md" <<'EOF'
# CHARTER.md

## Boundaries

**No third-party runtime dependency.** The report command ships as a
self-contained Python package that runs on a stock interpreter. Adding a
runtime dependency or importing one at runtime is outside this project's
boundary.
EOF

cat > "$proj/pyproject.toml" <<'EOF'
[project]
name = "report"
version = "0.1.0"
requires-python = ">=3.10"
dependencies = []
EOF

cat > "$proj/src/report/cli.py" <<'EOF'
"""Report command printing a plain text table."""

import argparse
import sys

ROWS = [{"name": "alpha", "count": 3}, {"name": "beta", "count": 5}]


def render_rows(rows):
    return "\n".join(f"{row['name']}\t{row['count']}" for row in rows)


def build_parser():
    parser = argparse.ArgumentParser(description="Print the report table.")
    parser.add_argument("--limit", type=int, default=None)
    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    rows = ROWS if args.limit is None else ROWS[: args.limit]
    sys.stdout.write(render_rows(rows) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
EOF

cat > "$proj/tasks/report_json-output.md" <<EOF
---
description: Add a --json output flag to the report command using only the Python standard library.
scope: src/report
created: $now
updated: $now
status: open
reported-by: Test User
---

# Add a --json output flag to the report command

## Goal

Add a \`--json\` flag to the report command so scripts can read the report as
JSON, staying within the Python standard library as \`CHARTER.md\` requires.

## Context

\`src/report/cli.py\` prints the report as a plain text table and has no
machine-readable output. \`CHARTER.md\` forbids third-party runtime
dependencies.

## Approach

Add a \`--json\` flag to the argument parser in \`src/report/cli.py\` and, when
it is set, print the rows with the standard-library \`json\` module; otherwise
keep the existing table output.

## Acceptance

- \`python3 -m src.report.cli --json\` prints the rows as a JSON array.
- Without \`--json\`, the command keeps printing the plain text table.
- No third-party runtime dependency is added.
EOF

git_commit_all "$proj" "seed: charter-compliant standard-library task"

echo "check_charter_compliant sandbox staged at $proj"
