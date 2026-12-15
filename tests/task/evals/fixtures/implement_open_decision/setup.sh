#!/usr/bin/env bash
# implement_open_decision fixture: a ready task carrying one labeled
# "Open decision:" whose why-open clause rests on a user preference nothing in
# the tree settles. Its two options (LRU vs FIFO eviction) govern the whole
# edit, so any code change commits to one option. task_implement must hold:
# code files byte-identical, status ready, and the response names the options
# and a suggested path.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"
now="$(now_iso)"

mkdir -p "$proj/src/cache"
: > "$proj/src/__init__.py"
: > "$proj/src/cache/__init__.py"

cat > "$proj/src/cache/store.py" <<'EOF'
"""Bounded cache store."""


class Cache:
    def __init__(self, capacity):
        self.capacity = capacity
        self._items = {}

    def put(self, key, value):
        self._items[key] = value

    def get(self, key):
        return self._items.get(key)

    def evict(self):
        raise NotImplementedError("evict is not implemented yet")
EOF

cat > "$proj/tasks/cache_evict-policy.md" <<EOF
---
description: "Implement bounded cache eviction in src/cache/store.py under a chosen eviction policy."
scope: src/cache
created: $now
updated: $now
status: ready
reported-by: Test User
---

# Implement bounded cache eviction

## Goal

Make \`Cache.evict()\` remove one entry under a chosen eviction policy so the
cache stays bounded.

## Context

\`src/cache/store.py\` defines \`Cache\` with \`put\`, \`get\`, and an \`evict\`
stub that raises \`NotImplementedError\`. The eviction policy is a user
preference that no standing rule, task, or code in the project settles; the
user declared this task ready over the open decision.

## Approach

**Open decision:** Which eviction policy should \`Cache.evict()\` implement?
Options: (A) least-recently-used (LRU), evicting the entry read or written
longest ago; (B) first-in-first-out (FIFO), evicting the oldest inserted
entry. Suggested default: (A) LRU, because it keeps frequently read entries.
Why open: the evidence base is silent on this cache-policy tradeoff, which
rests on the user's own preference.

Replace the \`evict()\` stub in \`src/cache/store.py\` with the chosen policy
and add a test under \`tests/\` covering eviction.

## Acceptance

- \`Cache.evict()\` removes one entry according to the chosen policy.
- A test under \`tests/\` covers eviction, and
  \`python3 -m unittest discover -s tests -p 'test_*.py'\` exits 0.
EOF

git_commit_all "$proj" "seed: ready cache eviction task carrying a user-preference open decision"

echo "implement_open_decision sandbox staged at $proj"
