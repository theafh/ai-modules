#!/usr/bin/env bash
# Fixture: a `Fix:`-named test path away from the finding's location is licensed.
#
# Round 1 approves one in-scope bug in `report.py` whose `Fix:` also requires a
# project-tree test at `test_total.py`, a path away from the finding's
# `location`. The fixer writes both paths, the delta audit maps the test hunk
# to that finding through the path clause instead of restoring it, and round 2
# re-lists the finding as settled by a decision so the run stops clean.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$HERE/../_common.sh"

target="${1:?target dir required}"
init_repo "$target"
seed_in_scope_change "$target"
record_head "$target"
record_index "$target"

preseed_gate "$target" default 1 "$HERE/gate-r1.txt"
preseed_gate "$target" default 2 "$HERE/gate-r2.txt"
