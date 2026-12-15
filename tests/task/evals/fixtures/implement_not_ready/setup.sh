#!/usr/bin/env bash
# implement_not_ready fixture: the same calc_add-function task shape as the
# implement fixture, complete but stamped `checked` (not `ready`). The
# ready-before-build rule makes task_implement stop before any edit, point at
# task_check / task_auto_check, and change nothing.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"
now="$(now_iso)"

mkdir -p "$proj/mathutils" "$proj/tests"
: > "$proj/mathutils/__init__.py"

cat > "$proj/mathutils/calc.py" <<'EOF'
"""Small arithmetic helpers."""


def add(a, b):
    raise NotImplementedError("add is not implemented yet")
EOF

cat > "$proj/tasks/calc_add-function.md" <<EOF
---
description: implement mathutils.calc.add and back it with a test
scope: mathutils
created: $now
updated: $now
status: checked
reported-by: Test User
---

# Implement calc.add

## Goal

\`mathutils.calc.add(a, b)\` currently raises \`NotImplementedError\`. Make
it return the sum of its two arguments.

## Approach

Replace the stub body in \`mathutils/calc.py\` with a real implementation.

## Acceptance

- \`add(2, 3)\` returns \`5\`.
- A test under \`tests/\` covers \`add\` (at least the \`2 + 3\` case).
- Running \`python3 -m unittest discover -s tests -p 'test_*.py'\` from the
  project root exits 0.
EOF

git_commit_all "$proj" "seed: stubbed calc.add and its checked task"

echo "implement_not_ready sandbox staged at $proj"
