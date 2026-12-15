#!/usr/bin/env bash
# fix_utc_timestamp fixture: a git-tracked backlog whose one task carries
# naive local `created` and `updated` values written in Europe/Berlin.
#   * created: 2026-11-03T11:26:31  -> 2026-11-03T10:26:31Z
#   * updated: 2026-11-03T13:26:31  -> 2026-11-03T12:26:31Z
# The optional second argument overrides the task description; its default
# keeps the original Europe/Berlin wording so fix_utc_timestamp's staged
# sandbox stays byte-identical.
# Shared by two evals, with each sharing eval's expected outcome:
#   * fix_utc_timestamp: the prompt supplies Europe/Berlin, so its run heals
#     both stamps to those UTC instants without bumping `updated` and re-lints
#     archive-inclusive to zero non-UTC findings.
#   * fix_utc_no_zone: the prompt supplies no zone and the staged description
#     is zone-free, so its run leaves both stamps byte-identical and asks the
#     user for the zone that produced the naive values.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
description="${2:-a task whose timestamps were written in Europe/Berlin local time}"
proj="$(new_project "$target" --git)"

cat > "$proj/tasks/api_rotation-log.md" <<EOF
---
description: $description
scope: "api"
created: 2026-11-03T11:26:31
updated: 2026-11-03T13:26:31
status: open
reported-by: Test User
---

# Rotation log task

## Goal

Keep the hourly rotation log readable across a timezone change.
EOF

git_commit_all "$proj" "seed: task with naive local timestamps"

echo "fix_utc_timestamp sandbox staged at $proj"
