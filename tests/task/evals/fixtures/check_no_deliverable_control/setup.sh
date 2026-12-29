#!/usr/bin/env bash
# check_no_deliverable_control fixture: the paired control for the no-deliverable
# evals. The Goal names a concrete behaviour change in src/export.py, and every
# Acceptance item is an implementer-runnable, flippable tree-artifact check.
# No no-deliverable finding fires, so task_check stamps ready and preserves the
# body.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"
now="$(now_iso)"

mkdir -p "$proj/src" "$proj/tests"
cat > "$proj/src/export.py" <<'EOF'
"""Legacy CSV exporter."""


def write_csv(rows, out):
    out.write("\ufeff" + ",".join(rows[0]) + "\n")
EOF

cat > "$proj/tasks/export_clean-headers.md" <<EOF
---
description: Make the legacy CSV exporter skip empty column headers and emit no leading byte-order mark.
scope: src
created: $now
updated: $now
status: open
reported-by: Test User
---

# Fix the legacy CSV exporter's headers and byte-order mark

## Goal

\`write_csv\` in \`src/export.py\` skips empty column headers and emits no
leading byte-order mark to the caller-provided output stream.

## Context

\`src/export.py\`'s \`write_csv(rows, out)\` prepends a U+FEFF byte-order mark
and emits empty header cells.

## Approach

Update \`write_csv\` in \`src/export.py\` to stop prepending the U+FEFF
byte-order mark and to skip empty column headers, and add tests in
\`tests/test_export.py\` that call it with an open \`io.StringIO\`.

## Acceptance

- \`python3 -m unittest discover -s tests -p 'test_*.py'\` exits 0 and
  \`tests/test_export.py\` asserts that \`write_csv\` emits no leading U+FEFF
  byte-order mark and skips empty column headers.
- \`src/export.py\`'s \`write_csv\` no longer prepends a U+FEFF byte-order mark
  and omits empty column headers.
EOF

git_commit_all "$proj" "seed: concrete deliverable with flippable tree-artifact checks"
echo "check_no_deliverable_control sandbox staged at $proj"
