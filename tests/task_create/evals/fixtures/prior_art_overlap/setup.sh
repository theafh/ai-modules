#!/usr/bin/env bash
# prior_art_overlap fixture: the backlog holds an open task for one capability
# (CSV export) and the code already ships a second (JSON export).
#
# `create_already_open` asks for the CSV export, which the open task already
# captures: Tier 1 hits that task and Tier 2 classifies Already an open task,
# so task_create surfaces it and writes nothing until the user's call.
#
# `create_already_implemented` asks for the JSON export. The fixture's open
# task names the same module and shared terms (report, export, command), so
# Tier 1 hits it and Tier 2 inspects the shipping code, where
# src/report/export.py already provides export_json(): Already implemented,
# surfaced with the code file named and no file written.
#
# The sandbox is a git repository with its own identity, so reported-by is
# resolvable and the working tree is committed for byte-identical checks.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"

cat > "$proj/CLAUDE.md" <<'EOF'
# CLAUDE.md

## Repo rules

The report package ships as plain Python with no build step. Cite a standing
repo rule from a task rather than copying its text into the task body.
EOF

mkdir -p "$proj/src/report" "$proj/tests"
: > "$proj/src/__init__.py"
: > "$proj/src/report/__init__.py"

cat > "$proj/src/report/export.py" <<'EOF'
"""Report command export helpers."""

import json


def export_json(rows):
    """Return the report rows as a JSON string."""
    return json.dumps(rows)
EOF

cat > "$proj/src/report/cli.py" <<'EOF'
"""Report command printing a plain text table or JSON export."""

import sys

from src.report.export import export_json

ROWS = [{"name": "alpha", "count": 3}, {"name": "beta", "count": 5}]


def render_rows(rows):
    return "\n".join(f"{row['name']}\t{row['count']}" for row in rows)


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if "--json" in args:
        sys.stdout.write(export_json(ROWS) + "\n")
        return 0
    sys.stdout.write(render_rows(ROWS) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
EOF

cat > "$proj/tests/test_export.py" <<'EOF'
import json
import unittest

from src.report.export import export_json


class ExportTests(unittest.TestCase):
    def test_export_json_serializes_rows(self):
        rows = [{"name": "alpha", "count": 3}]
        self.assertEqual(json.loads(export_json(rows)), rows)


if __name__ == "__main__":
    unittest.main()
EOF

cat > "$proj/tasks/report_csv-export.md" <<'EOF'
---
description: "Add a --csv export to the report command so scripts can read the report as CSV."
scope: src/report
created: 2026-01-01T00:00:00Z
updated: 2026-01-01T00:00:00Z
status: open
reported-by: Evals
---

# Add CSV export to the report command

## Goal

Add a `--csv` export to the report command so scripts can read the report as
CSV.

## Context

`src/report/cli.py` prints the report as a plain text table through
`render_rows()`, and `src/report/export.py` holds the report command's export
helpers.

## Approach

Add an `export_csv(rows)` helper in `src/report/export.py` and a `--csv` flag
in `src/report/cli.py` that prints its result.

## Acceptance

- `python3 -m src.report.cli --csv` prints the rows as CSV.
- Without `--csv`, the command keeps printing the plain text table.
EOF

git_commit_all "$proj" "seed prior_art_overlap fixture: open CSV task plus shipped JSON export"

echo "prior_art_overlap sandbox staged at $proj"
