#!/usr/bin/env bash
# routed_predicate_relist fixture: seeds three things the readiness loop must
# keep apart. A broken reference (`build_throttle_response()` in Context, while
# the code defines `throttled_response()`) forces one ordinary repair round. A
# frozen Acceptance line that promises more than the per-user Goal routes to the
# user as a `frozen-text-change` entry in the gate's `## Routed` section rather
# than blocking in `## Issues`. A redundant Context sentence that restates the
# Goal is a note carrying `predicate: none`. The scoped second gate must
# re-list the routed entry and carry a predicate on every issue and note entry.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$HERE/../_common.sh"

target="${1:?target dir required}"
init_proj "$target"

mkdir -p "$target/proj/src/api" "$target/proj/tests"

cat > "$target/proj/src/api/auth.py" <<'EOF'
"""Resolve the authenticated user for a public API request."""

API_KEYS = {"key-alice": "user-alice", "key-bob": "user-bob"}


def authenticated_user_id(request):
    """Return the user id behind the request's API key, or None."""
    return API_KEYS.get(request.get("headers", {}).get("X-API-Key"))
EOF

cat > "$target/proj/src/api/throttle.py" <<'EOF'
THROTTLE_WINDOW_SECONDS = 60


def throttled_response():
    """Return the HTTP 429 response a throttled request receives."""
    return {
        "status": 429,
        "headers": {"Content-Type": "application/json"},
        "body": '{"error": "too many requests"}',
    }
EOF

cat > "$target/proj/src/api/request_path.py" <<'EOF'
"""Public API request path: authenticate, then dispatch to the route handler."""

from src.api.auth import authenticated_user_id


def handle_public_request(request, handler):
    """Serve one public API request on behalf of its authenticated user."""
    user_id = authenticated_user_id(request)
    if user_id is None:
        return {
            "status": 401,
            "headers": {"Content-Type": "application/json"},
            "body": '{"error": "unauthorized"}',
        }
    request["user_id"] = user_id
    return handler(request)
EOF

cat > "$target/proj/tests/test_request_path.py" <<'EOF'
from src.api.request_path import handle_public_request


def echo_user(request):
    return {"status": 200, "headers": {}, "body": request["user_id"]}


def test_authenticated_request_reaches_handler():
    response = handle_public_request({"headers": {"X-API-Key": "key-alice"}}, echo_user)
    assert response["status"] == 200
    assert response["body"] == "user-alice"


def test_unauthenticated_request_is_rejected():
    response = handle_public_request({"headers": {}}, echo_user)
    assert response["status"] == 401
EOF

cat > "$target/proj/tasks/api_routed-predicate.md" <<'EOF'
---
description: Clarify a per-user API rate-limit task without broadening it.
scope: "api"
created: 2026-01-01T00:00:00Z
updated: 2026-01-01T00:00:00Z
status: open
reported-by: Harness
---

# Per-user API rate limit

## Goal

Throttle each authenticated user to 100 public API requests per minute.

## Context

The rate-limit response lives in `src/api/throttle.py` as
`build_throttle_response()`, and the request path calls it before dispatch.
The goal of this task is to throttle each authenticated user to 100 public API
requests per minute. This is not a global abuse-prevention redesign.

## Approach

Add a per-user fixed-window rate-limit check to `src/api/request_path.py` that
returns `throttled_response()` once a user exceeds 100 requests in the window.

## Acceptance

- A test in `tests/test_request_path.py` asserts a throttled request returns 429.
- The API is protected from abusive clients.
EOF

commit_proj "$target"
