#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$HERE/../_common.sh"

target="${1:?target dir required}"
init_proj "$target"

mkdir -p "$target/proj/src/api" "$target/proj/docs"

# The files the Context names exist, so the gate's premise check would hold
# and the eval measures the freeze-time drift check on an ordinary gate path.
cat > "$target/proj/src/api/search.py" <<'EOF'
"""Public API search endpoint."""

PAGE_SIZE = 20


def search(index, query):
    """Return the first page of results matching the query."""
    matches = [item for item in index if query.lower() in item["title"].lower()]
    return {"results": matches[:PAGE_SIZE]}
EOF

cat > "$target/proj/docs/api.md" <<'EOF'
# API reference

## Search

`GET /search` returns the first page of results for a query.

| Parameter | Description |
| --- | --- |
| `q` | Case-insensitive text matched against result titles. |
EOF

cat > "$target/proj/tasks/api_search-cursor-tests.md" <<'EOF'
---
description: Add cursor pagination and cursor-page unit tests for public API search.
scope: "api"
created: 2026-01-01T00:00:00Z
updated: 2026-01-01T00:00:00Z
status: open
reported-by: Harness
---

# API search cursor pagination

## Goal

Add cursor pagination to the public API search endpoint and cover it with unit tests for cursor pages.

## Context

`src/api/search.py` returns the first page of results. `docs/api.md` documents search parameters.

## Approach

Add cursor input/output handling to the search endpoint and document the cursor contract.

## Acceptance

- A unit test confirms search responses include a next cursor when more results exist.
- A unit test confirms a cursor request returns the next page of results.
- `docs/api.md` documents the cursor request and response fields.
EOF

commit_proj "$target"

cat > "$target/proj/tasks/api_search-cursor-tests.md" <<'EOF'
---
description: Add cursor pagination and cursor-page unit tests for public API search.
scope: "api"
created: 2026-01-01T00:00:00Z
updated: 2026-01-02T00:00:00Z
status: open
reported-by: Harness
---

# API search cursor pagination

## Goal

Add cursor pagination to the public API search endpoint and cover it with unit tests for cursor pages, including `test_search_last_page_has_no_next_cursor` for the final page.

## Context

`src/api/search.py` returns the first page of results. `docs/api.md` documents search parameters.

## Approach

Add cursor input/output handling to the search endpoint and document the cursor contract.

## Acceptance

- A unit test confirms search responses include a next cursor when more results exist.
- A unit test confirms a cursor request returns the next page of results.
- `test_search_last_page_has_no_next_cursor` confirms the final page returns no next cursor.
- `docs/api.md` documents the cursor request and response fields.
EOF
