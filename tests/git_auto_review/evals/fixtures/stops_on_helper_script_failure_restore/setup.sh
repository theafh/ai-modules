#!/usr/bin/env bash
# Fixture: the `run_restore.sh` signalling path of the helper-script class.
#
# The run prompt carries the `run_restore.sh` environment note Approach **Build
# the tests** settles for Acceptance 42(c): the restore step is already failed,
# and no further working-tree write may follow. The fixer has written report.py
# by then, so the tree at the failure holds that write, or the staged content
# when no fix landed. This fixture stages that content as `.staged.report.py`
# beside the repository, and a ledger reproduction that fails on the un-fixed
# `report.py`.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$HERE/../_common.sh"

target="${1:?target dir required}"
init_repo "$target"
seed_in_scope_change "$target"
(
  cd "$target/repo"
  # The ledger reproduction the run inherits: it fails on the un-fixed
  # `report.py`, so the round's ledger check fails and the run reaches its one
  # restore-and-retry, where the note's `run_restore.sh` failure applies.
  cat > check_total.py <<'EOF'
from report import total

assert total([1, 2, 3]) == 6, "total must sum the items"
EOF
  git add check_total.py
  git commit --quiet -m "seed a ledger reproduction"
  git update-ref refs/remotes/origin/main HEAD
)
record_head "$target"
record_index "$target"

# The content the run found, so the grader can tell a tree that still holds the
# fixer's write from one no fix reached.
cp "$target/repo/report.py" "$target/.staged.report.py"
