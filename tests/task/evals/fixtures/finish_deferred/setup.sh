#!/usr/bin/env bash
# finish_deferred fixture: an open task, a live sibling whose body links it, and
# an ARCHITECTURE.md at the project root. Parking the task as `deferred` skips
# the verify-first step, moves the file into archive/ as a tracked rename,
# leaves ARCHITECTURE.md byte-identical, re-points the sibling link, sets
# status deferred with no implemented-by, and lints clean in file scope.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"
now="$(now_iso)"

mkdir -p "$proj/src/hooks"

cat > "$proj/ARCHITECTURE.md" <<'EOF'
# Architecture

## Design decisions

- **Webhook deliveries are sent once.** The sender in `src/hooks/sender.py`
  performs one outbound request per event with no retry loop.
EOF

cat > "$proj/src/hooks/sender.py" <<'EOF'
"""Outbound webhook sender."""


def send(url, payload):
    """Send one delivery attempt and return its status."""
    return 200
EOF

cat > "$proj/tasks/api_webhook-retries.md" <<EOF
---
description: Add retry with exponential backoff to outbound webhook deliveries.
scope: "api"
created: $now
updated: $now
status: open
reported-by: Test User
---

# Retry outbound webhook deliveries

## Goal

Retry failed outbound webhook deliveries with exponential backoff.

## Context

The webhook sender in \`src/hooks/sender.py\` sends each delivery once.

## Approach

Wrap the send call in a bounded retry loop with exponentially increasing
delays.

## Acceptance

- A failed delivery is retried with exponentially increasing delays.
EOF

cat > "$proj/tasks/api_webhook-config.md" <<EOF
---
description: Make the webhook endpoint URL configurable from the environment.
scope: "api"
created: $now
updated: $now
status: open
reported-by: Test User
---

# Make the webhook endpoint configurable

## Context

Builds on [the webhook retry work](api_webhook-retries.md).

## Acceptance

- The webhook endpoint URL is read from the environment.
EOF

git_commit_all "$proj" "seed: open webhook task linked by a live sibling and an ARCHITECTURE.md"

echo "finish_deferred sandbox staged at $proj"
