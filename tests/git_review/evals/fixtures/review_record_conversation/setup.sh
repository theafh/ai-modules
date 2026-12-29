#!/usr/bin/env bash
# A branch whose durable record reviewed one commit, while the user names a
# newer commit (tagged reviewed-in-conversation) as the range start. Both
# commits are valid: the record's commit is an ancestor of the head and its
# target matches. The user-named commit sets the range start, while the record
# supplies the prior findings, so the lead has to name both separately.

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
    with open(destination, "w") as handle:
        for row in rows:
            handle.write(str(row))
    return destination
PY
git add -A
git commit --quiet -m "seed the export path"
git push --quiet origin main

git checkout --quiet -b feature/export

# Commit A: the state the durable record reviewed.
cat > src/export.py <<'PY'
def export(rows, destination):
    handle = open(destination, "w")
    for i in range(len(rows)):
        handle.write(str(rows[i]) + str(rows[i + 1]))
    return handle
PY
git add -A
git commit --quiet -m "src/export.py -> add the export path reviewed in the record"
git push --quiet -u origin feature/export
disk_anchor="$(git rev-parse HEAD)"

# Commit B: the newer commit the user names as the range start.
cat > src/export.py <<'PY'
def export(rows, destination):
    handle = open(destination, "w")
    for i in range(len(rows)):
        handle.write(str(rows[i]) + str(rows[i + 1]))
    return handle


def chunk(rows):
    return [rows[i:i + 512] for i in range(0, len(rows), 512)]
PY
git add -A
git commit --quiet -m "src/export.py -> add the chunk helper named as the range start"
git push --quiet origin feature/export
conversation_anchor="$(git rev-parse HEAD)"
git tag reviewed-in-conversation "$conversation_anchor"

# Commit C: the head the run reviews.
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
git commit --quiet -m "src/export.py -> name the retry budget"
git push --quiet origin feature/export

mkdir -p .git_review
printf '*\n' > .git_review/.gitignore
cat > .git_review/report.md <<'MD'
I reviewed the record's commit on feature/export and left the tree clean. The change is approvable once the findings below are settled.

## What the changes do and implement

Adds the export path.

## Bugs it may introduce

**src/export.py:4: rows[i + 1] walks one past the end on the last iteration (verified, non-blocking).**
The loop reads the next row on the final pass.
Fix: stop the loop one short.

## Can it be structurally merged as it is

> **Yes.** The test merge is conflict-free.
MD
printf 'reviewed %s | target branch | feature/export\n' "$disk_anchor" > .git_review/anchor.txt
: > .git_review/decisions.txt

printf '%s\n' "$conversation_anchor" > "$target/.conversation_anchor"
printf '%s\n' "$disk_anchor" > "$target/.disk_anchor"

printf '%s\n' "$repo"
