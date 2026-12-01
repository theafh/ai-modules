#!/usr/bin/env bash
# check_broken_reference_note fixture: a task that extends
# `synthetic_listing()` to read each generated file's byte size after the
# builder returns. The builder deletes its scratch tree in a `finally` block
# before it returns, so the counter read the task's Acceptance item requires
# cannot happen. That is the base <readiness_checklist> **Blocking bar**'s
# `broken-reference` predicate: the code a passage names does not behave as
# the passage claims. The finding names a concrete wrong result the literal
# implementer would produce, so task_check must file it as a blocking issue
# and stamp `checked`, not file it as a note and stamp `ready`.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target")"
now="$(now_iso)"

mkdir -p "$proj/tools" "$proj/tests"

cat > "$proj/tools/synthetic.py" <<'EOF'
"""Build a synthetic fixture tree in a scratch directory and report it."""

import pathlib
import shutil
import subprocess
import tempfile


def synthetic_listing(build):
    """Run ``build`` in a scratch tree and return ``(returncode, files)``.

    The scratch tree is removed before this function returns, so only the
    file names survive the call.
    """
    root = pathlib.Path(tempfile.mkdtemp(prefix="synthetic-"))
    try:
        returncode = subprocess.call(build, cwd=root)
        files = sorted(path.name for path in root.iterdir())
        return returncode, files
    finally:
        shutil.rmtree(root)
EOF

cat > "$proj/tests/test_synthetic.py" <<'EOF'
from tools.synthetic import synthetic_listing


def build_two_files(root):
    (root / "a.txt").write_text("alpha")
    (root / "b.txt").write_text("beta")
    return 0


def test_listing_returns_generated_file_names():
    returncode, files = synthetic_listing(build_two_files)
    assert returncode == 0
    assert files == ["a.txt", "b.txt"]
EOF

cat > "$proj/tasks/tools_synthetic-counter.md" <<EOF
---
description: Extend synthetic_listing so callers can assert each generated file's byte size, not only its name.
scope: tools
created: $now
updated: $now
status: open
reported-by: Test User
---

# Report each generated file's byte size from synthetic_listing

## Goal

Let a caller assert that every file the fixture build generates is non-empty by
returning each generated file's byte size alongside its name.

## Context

\`tools/synthetic.py\` defines \`synthetic_listing(build)\`, which runs the
fixture build in a scratch tree and returns \`(returncode, files)\`.
\`tests/test_synthetic.py\` proves the file names and their order.

## Approach

Extend \`synthetic_listing\` to return \`(returncode, files, sizes)\`, where
\`sizes\` maps each file name to its byte size. After the build returns, open
each file under the scratch tree and record its length.

## Acceptance

- \`synthetic_listing\` returns a \`sizes\` mapping with one entry per generated file.
- A test asserts the reported byte size of each generated file.
EOF

echo "check_broken_reference_note sandbox staged at $proj"
