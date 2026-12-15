#!/usr/bin/env bash
# fix_misplaced_finished fixture: a git-tracked backlog whose one `finished`
# task carrying `implemented-by` sits in the tasks root instead of archive/,
# linked from a live sibling and itself linking that live sibling. The plain
# health-check run must move it into tasks/archive/ as a tracked rename through
# the base <archive> workflow, keep its status finished, re-point the live
# sibling's inbound link to the archived path, and re-point the moved file's
# own outbound link so `lint.py --file tasks/archive/<name>.md` exits 0.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"
now="$(now_iso)"

cat > "$proj/tasks/api_cache-evict.md" <<EOF
---
description: Evict the least recently used cache entry when the ceiling is reached.
scope: "api"
created: $now
updated: $now
status: finished
reported-by: Test User
implemented-by: Test User
---

# Evict the least recently used cache entry

## Goal

The cache evicts the least recently used entry when it reaches its ceiling.

## Context

The cache reader in [api_cache-reader.md](api_cache-reader.md) reads every
entry in insertion order today.

## Approach

Track access order and evict the least recently used key at the ceiling.

## Acceptance

- A cache at its ceiling evicts the least recently used key.
EOF

cat > "$proj/tasks/api_cache-reader.md" <<EOF
---
description: Expose a reader that lists cache entries in recency order.
scope: "api"
created: $now
updated: $now
status: open
reported-by: Test User
---

# List cache entries in recency order

## Goal

The cache reader lists entries in recency order.

## Context

The eviction policy is owned by
[api_cache-evict.md](api_cache-evict.md).

## Approach

Return the cache's entries ordered from most to least recently used.

## Acceptance

- The reader returns entries in recency order.
EOF

git_commit_all "$proj" "seed: finished task misfiled in the tasks root and linked from a live sibling"

echo "fix_misplaced_finished sandbox staged at $proj"
