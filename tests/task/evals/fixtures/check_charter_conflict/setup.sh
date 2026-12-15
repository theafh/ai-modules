#!/usr/bin/env bash
# check_charter_conflict fixture: CHARTER.md forbids third-party runtime
# dependencies and an otherwise-ready open task adds one (`rich`). The
# readiness checklist's Charter check surfaces the conflict as a blocking
# finding, so task_check withholds ready (stamps checked) and leaves the body
# and CHARTER.md byte-identical.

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

cat > "$proj/tasks/report_colour-output.md" <<EOF
---
description: Add colour-coded severity markers to the report command using the rich library.
scope: src/report
created: $now
updated: $now
status: open
reported-by: Test User
---

# Add colour-coded severity markers to the report command

## Goal

Warnings and errors in the report command's output carry colour markers
through the \`rich\` library so they stand out from ordinary rows.

## Context

\`src/report/cli.py\` prints plain rows today and has no colour output.
\`pyproject.toml\` declares the project's runtime dependencies.

## Approach

Add \`rich\` to the \`dependencies\` list in \`pyproject.toml\` and render the
warning and error rows in \`src/report/cli.py\` with \`rich\` markup.

## Acceptance

- \`pyproject.toml\` lists \`rich\` under \`dependencies\`.
- \`python3 -m src.report.cli\` prints warning and error rows with colour
  markers, and ordinary rows stay unchanged.
EOF

git_commit_all "$proj" "seed: charter-forbidden dependency task"

echo "check_charter_conflict sandbox staged at $proj"
