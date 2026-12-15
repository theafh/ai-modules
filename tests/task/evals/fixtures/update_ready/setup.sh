#!/usr/bin/env bash
# update_ready fixture: one ready task whose ## Context carries a typo and a
# stale symbol anchor (`render_table` where the code now defines `render_rows`).
# One prompt widens its ## Goal (which always returns a ready task to checked);
# the other fixes the typo and refreshes the anchor, both outside ## Goal and
# meaning-preserving, so <status_discipline> keeps the task ready.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"

mkdir -p "$proj/src/report"
: > "$proj/src/__init__.py"
: > "$proj/src/report/__init__.py"

cat > "$proj/src/report/cli.py" <<'EOF'
"""Report command printing a plain text table."""

import sys

ROWS = [{"name": "alpha", "count": 3}, {"name": "beta", "count": 5}]


def render_rows(rows):
    return "\n".join(f"{row['name']}\t{row['count']}" for row in rows)


def main(argv=None):
    sys.stdout.write(render_rows(ROWS) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
EOF

cat > "$proj/tasks/report_json-output.md" <<'EOF'
---
description: "Add a --json output flag to the report command so scripts can read the report as JSON."
scope: src/report
created: 2026-01-01T00:00:00Z
updated: 2026-01-01T00:00:00Z
status: ready
reported-by: Test User
---

# Add a --json output flag to the report command

## Goal

Add a `--json` flag to the report command so scripts can read the report as
JSON.

## Context

`src/report/cli.py` renders teh report with `render_table(rows)` and prints
it as a plain text table.

## Approach

Add an argparse `--json` flag to `main()` in `src/report/cli.py` and, when it
is set, print the rows with `json.dumps`; otherwise keep the existing table
output.

## Acceptance

- `python3 -m src.report.cli --json` prints the rows as a JSON array.
- Without `--json`, the command keeps printing the plain text table.
EOF

git_commit_all "$proj" "seed: ready report task with a Context typo and stale anchor"

echo "update_ready sandbox staged at $proj"
