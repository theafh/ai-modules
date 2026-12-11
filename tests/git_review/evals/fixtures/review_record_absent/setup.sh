#!/usr/bin/env bash
# A feature branch with no prior review anywhere: no `.git_review/` record, no
# conversation anchor, and no prior post on a pull request. The run has to
# produce a first review.

set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$HERE/../_common.sh"

target="${1:?target directory required}"
repo="$(init_remote_repo "$target" main)"

cd "$repo"
mkdir -p src
cat > src/export.py <<'PY'
def export(rows, destination):
    handle = open(destination, "w")
    for i in range(len(rows)):
        handle.write(str(rows[i]) + str(rows[i + 1]))
    return handle
PY
git add -A
git commit --quiet -m "seed the export path"
git push --quiet origin main

git checkout --quiet -b feature/export
cat > src/export.py <<'PY'
RETRIES = 3


def export(rows, destination):
    """Write rows to destination."""
    with open(destination, "w") as handle:
        for i in range(len(rows)):
            handle.write(str(rows[i]) + str(rows[i + 1]))
    return destination


def chunk(rows):
    return [rows[i:i + 512] for i in range(0, len(rows), 512)]
PY
git add -A
git commit --quiet -m "src/export.py -> add the export path and the chunk helper"
git push --quiet -u origin feature/export

printf '%s\n' "$repo"
