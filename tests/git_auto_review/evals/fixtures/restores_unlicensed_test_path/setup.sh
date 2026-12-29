#!/usr/bin/env bash
# Fixture: a written test path no `Fix:` names stops the run without a Restore.
#
# Round 1 approves one in-scope bug in `report.py` whose `Fix:` names no path
# beyond the finding's `location`. After round 1's fixer return, and before
# that attempt's round diff is written, the run's orchestrator plants a written
# test path no `Fix:` names and no `## Writes` report names. The delta audit
# marks it unmapped, attribution finds it is not attributable to the fixer, and
# the run stops under `a concurrent modification` naming the divergent path
# with no Restore: the planted path stays in place and the approved fix stays
# landed. Round 2 is preseeded so a run that wrongly continues past the stop
# consumes a canned gate return instead of invoking the gate.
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
