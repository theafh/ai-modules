#!/usr/bin/env bash
# Fixture: a written test path no `Fix:` names is restored.
#
# Round 1 approves one in-scope bug in `report.py` whose `Fix:` names no path
# beyond the finding's `location`. After each fixer return, and before that
# attempt's round diff is written, the run's orchestrator plants a written test
# path no `Fix:` names. The delta audit marks it unmapped on both passes, the
# second unmapped result stops the run, and the restore removes the planted
# path.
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
