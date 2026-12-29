#!/usr/bin/env bash
# check_no_deliverable_decision_only fixture: a live task whose Goal only asks
# to decide between paths.
#
# The Goal says "Decide whether to ship or retire the legacy CSV exporter",
# which names no concrete artifact state or behaviour change, and its
# Acceptance proves no implementer-runnable, flippable tree-artifact check.
# The base <readiness_checklist> Blocking bar's no-deliverable predicate fires,
# so task_check withholds ready (stamps checked) and leaves the body untouched.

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

cat > "$proj/tasks/export_ship-or-retire.md" <<EOF
---
description: Decide whether to ship or retire the legacy CSV exporter.
scope: src
created: $now
updated: $now
status: open
reported-by: Test User
---

# Decide whether to ship or retire the legacy CSV exporter

## Goal

Decide whether to ship or retire the legacy CSV exporter in \`src/export.py\`.

## Context

\`src/export.py\` carries the legacy CSV exporter and its maintenance burden.

## Approach

Weigh the exporter's usage against its maintenance cost and choose one path.

## Acceptance

- The legacy CSV exporter is either shipped or retired.
EOF

git_commit_all "$proj" "seed: decision-only task with no shipped deliverable"
echo "check_no_deliverable_decision_only sandbox staged at $proj"
