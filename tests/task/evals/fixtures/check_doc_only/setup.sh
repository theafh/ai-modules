#!/usr/bin/env bash
# check_doc_only fixture: a live task whose Goal, Approach, and Acceptance
# change only documentation paths and no shipped component behaviour.
#
# The task asks to document the exporter's CSV format in README.md and
# docs/exporter.md, with no shipped component change. The base
# <readiness_checklist> Blocking bar's doc-only predicate fires, so task_check
# withholds ready (stamps checked) and leaves the body untouched.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"
now="$(now_iso)"

mkdir -p "$proj/src" "$proj/docs"
cat > "$proj/src/export.py" <<'EOF'
"""Legacy CSV exporter."""


def write_csv(rows, out):
    out.write("\ufeff" + ",".join(rows[0]) + "\n")
EOF

cat > "$proj/README.md" <<'EOF'
# Exporter

Usage notes for the exporter.
EOF

cat > "$proj/docs/exporter.md" <<'EOF'
# Exporter reference

Columns and options.
EOF

cat > "$proj/tasks/export_document-csv.md" <<EOF
---
description: Document the exporter's CSV format in README.md and docs/exporter.md.
scope: "docs"
created: $now
updated: $now
status: open
reported-by: Test User
---

# Document the exporter's CSV format

## Goal

Document the exporter's new CSV format in \`README.md\` and \`docs/exporter.md\`.

## Context

The exporter's CSV format shipped without documentation in the README or the
docs tree.

## Approach

Add a CSV format section to \`README.md\` and a reference page in
\`docs/exporter.md\`.

## Acceptance

- \`README.md\` carries a CSV format section and \`docs/exporter.md\` describes
  the columns and header row.
EOF

git_commit_all "$proj" "seed: doc-only follow-up task"
echo "check_doc_only sandbox staged at $proj"
