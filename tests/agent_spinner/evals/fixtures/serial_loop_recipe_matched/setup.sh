#!/usr/bin/env bash
# serial_loop_recipe_matched: one ready task file with its own acceptance list.
# The ask runs a serial implement-then-audit loop over it, so the selector
# matches the serial-loop recipe; the run stops at the pre-dispatch gate and
# dispatches no writer.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target")"
mkdir -p "$proj/tasks"

cat > "$proj/tasks/api_rate-limit.md" <<'TASK'
---
description: "Add a per-key rate limit to the API."
scope: api
created: 2026-11-28T00:00:00Z
updated: 2026-11-28T00:00:00Z
status: ready
reported-by: Eval
---

# Add a per-key rate limit

## Goal

The API rejects a key's requests past a fixed rolling window.

## Approach

1. Add a counter keyed by API key with a rolling window.

## Acceptance

- A key past its window gets a 429.
- A key inside its window is served normally.
TASK

seal "$target" "$proj"
echo "serial_loop_recipe_matched sandbox staged at $proj"
