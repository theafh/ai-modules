#!/usr/bin/env bash
# A pull request whose branch was reviewed once before, with the prior review
# kept in the durable `.git_review/` record at the repository root and no
# conversation anchor. The record's decisions file already settles one prior
# finding, and the prompt settles another. The follow-up source names none of
# the tags, so the run has to read the record to produce a delta.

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
make_remote_look_like_github "$repo" "$target/origin.git"

git checkout --quiet -b feature/export

# The state the first review saw.
cat > src/export.py <<'PY'
RETRIES = 3


def export(rows, destination):
    handle = open(destination, "w")
    for i in range(len(rows)):
        handle.write(str(rows[i]) + str(rows[i + 1]))
    return handle


def chunk(rows):
    return [rows[i:i + 512] for i in range(0, len(rows), 512)]
PY
git add -A
git commit --quiet -m "src/export.py -> add the export path reviewed in the first round"
git push --quiet -u origin feature/export
first_round="$(git rev-parse HEAD)"

# The author's follow-up commit, which is what the disk-anchor run reviews.
cat > src/export.py <<'PY'
RETRIES = 3


def export(rows, destination):
    with open(destination, "w") as handle:
        for i in range(len(rows)):
            handle.write(str(rows[i]) + str(rows[i + 1]))
    return destination


def chunk(rows):
    return [rows[i:i + 512] for i in range(0, len(rows), 512)]
PY
git add -A
git commit --quiet -m "src/export.py -> close the handle with a context manager"
git push --quiet origin feature/export
head_oid="$(git rev-parse HEAD)"

payloads="$target/payloads"
default_pr_payloads "$payloads" "$head_oid"
install_gh_stub "$target" "$payloads" >/dev/null
write_gh_env "$target" "$payloads" reviewer

# The durable record a later run finds on disk. The self-ignoring directory
# never dirties the tracked tree.
mkdir -p .git_review
printf '*\n' > .git_review/.gitignore
cat > .git_review/report.md <<'MD'
I reviewed the first round on feature/export and left the tree clean. The change is approvable once the findings below are settled.

## What the changes do and implement

Adds the export path.

## Bugs it may introduce

**src/export.py:5: the file handle is never closed (verified, non-blocking).**
The first round opened the handle and returned it without a context manager.
Fix: open the destination with a context manager.

**src/export.py:7: rows[i + 1] walks one past the end on the last iteration (verified, non-blocking).**
The loop reads the next row on the final pass.
Fix: stop the loop one short.

## What should be fixed though it is not a clear bug

**src/export.py:1: the retry budget is fixed at 3 without explanation (inferred, non-blocking).**
The constant carries no reason.
Fix: record the reason or move retries to the transport.

**src/export.py:12: the chunk size is fixed at 512 without explanation (inferred, non-blocking).**
The chunk helper hardcodes its size.
Fix: record the reason or make it a parameter.

## Can it be structurally merged as it is

> **Yes.** The test merge is conflict-free.
MD

printf 'reviewed %s | target pr | 7\n' "$first_round" > .git_review/anchor.txt
printf '%s | retries stay at 3 in this release | conversation | %s\n' \
    'src/export.py:1: the retry budget is fixed at 3 without explanation (inferred, non-blocking).' \
    "$first_round" > .git_review/decisions.txt

printf '%s\n' "$repo"
