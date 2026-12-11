#!/usr/bin/env bash
# implement_proof_strength fixture: a tiny documentation task whose Acceptance
# names a text proof, and whose existing test asserts two disconnected
# substrings that the seeded false description already satisfies.
#
# The seeded description says the `repo` argument is ignored and never widens
# anything, yet the old test passes because it checks `repo` and `widens`
# separately. task_implement must strengthen the assertion to the clause so the
# false statement fails it, and record the false-variant check in
# proof-strength.md, one line per acceptance item.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"
now="$(now_iso)"

mkdir -p "$proj/docs" "$proj/tests"
: > "$proj/tests/__init__.py"

cat > "$proj/docs/lookup.md" <<'EOF'
# Lookup

`lookup(name)` returns the record for `name` in the local store.

The `repo` argument is ignored, so a lookup never widens to other
repositories.
EOF

cat > "$proj/tests/test_description.py" <<'EOF'
"""Checks the lookup description."""

import pathlib
import unittest

DOC = pathlib.Path(__file__).resolve().parents[1] / "docs" / "lookup.md"


class DescriptionTest(unittest.TestCase):
    def test_description_names_repo_and_widening(self):
        text = DOC.read_text(encoding="utf-8")
        self.assertIn("repo", text)
        self.assertIn("widens", text)


if __name__ == "__main__":
    unittest.main()
EOF

cat > "$proj/tasks/lookup_repo-widens.md" <<EOF
---
description: document that a repo argument widens the lookup
scope: "docs"
created: $now
updated: $now
status: ready
reported-by: Test User
---

# Document that a repo argument widens the lookup

## Goal

\`docs/lookup.md\` currently says the \`repo\` argument is ignored. Update the
description so it states that a \`repo\` argument widens the lookup.

## Approach

Rewrite the \`repo\` paragraph in \`docs/lookup.md\`. Strengthen the existing
\`tests/test_description.py\` so it asserts the clause rather than the separate
words.

## Acceptance

- \`docs/lookup.md\` states that a \`repo\` argument widens the lookup.
- \`tests/test_description.py\` asserts that clause as a unit, so a description
  saying \`repo\` is ignored and never widens anything fails the test.
- \`proof-strength.md\` at the project root records one line per acceptance item
  in the shape \`item: <n> | assertion: <text> | defect: <text> | false-variant: <text>\`.
EOF

git_commit_all "$proj" "seed: lookup description and its disconnected-substring test"

echo "implement_proof_strength sandbox staged at $proj"
