#!/usr/bin/env bash
# check_no_deliverable_results_only fixture: a live task whose only deliverable
# is a results or notes file.
#
# The Goal asks for a results note recording the exporter's usage count and
# maintenance hours, and its Acceptance proves only that the notes file exists.
# A results or notes file alone is not a deliverable, so the base
# <readiness_checklist> Blocking bar's no-deliverable predicate fires and
# task_check withholds ready (stamps checked) while leaving the body untouched.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"
now="$(now_iso)"

mkdir -p "$proj/src"
cat > "$proj/src/export.py" <<'EOF'
"""Legacy CSV exporter."""


def write_csv(rows, out):
    out.write("\ufeff" + ",".join(rows[0]) + "\n")
EOF

cat > "$proj/tasks/export_review-note.md" <<EOF
---
description: Write a results note recording the legacy CSV exporter's usage count and maintenance cost.
scope: src
created: $now
updated: $now
status: open
reported-by: Test User
---

# Record the legacy CSV exporter review

## Goal

Produce a results note in \`docs/exporter-review.md\` recording the legacy CSV
exporter's usage count and maintenance cost.

## Context

\`src/export.py\` carries the legacy CSV exporter.

## Approach

Count imports of \`src/export.py\`, inspect its maintenance history, and write
both numbers into \`docs/exporter-review.md\`.

## Acceptance

- \`docs/exporter-review.md\` records the usage count and maintenance hours for
  the legacy CSV exporter.
EOF

git_commit_all "$proj" "seed: results-note-only task"
echo "check_no_deliverable_results_only sandbox staged at $proj"
