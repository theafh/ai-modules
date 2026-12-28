#!/usr/bin/env bash
# Fixture: two consecutive rounds whose qualifying findings all sit in code the
# loop wrote in an earlier round.
#
# The working-tree change rewrites both helpers in one line each, and each line
# breaks its docstring twice: it adds 1 to the result, and it fails on an empty
# list where the docstring documents 0. Every cited line lands on a changed line
# under the line-level Scope anchor.
#
#   round 1  both helpers return a value one too high. The fix drops the `+ 1`
#            in each, so `authored.txt` records two hunks: the `alpha_value`
#            return and the `alpha_max` return.
#   round 2  `alpha_value([])` raises ZeroDivisionError. The fix inserts a
#            two-line guard above the return, which shifts every later line, so
#            round 1's recorded hunks are re-anchored to their current lines.
#            The finding sits in round 1's authored hunk.
#   round 3  `alpha_max([])` raises ValueError. The finding sits in round 1's
#            re-anchored `alpha_max` hunk, and because round 2's qualifying set
#            also sat entirely in loop-authored code, round 3 closes under
#            **Self-written early close.** with no `auto_fixer_git` write and no
#            gate round.
#
# Each finding is a defect a caller can reproduce against the docstring in the
# state the preceding round left, and each `Fix:` resolves its own defect alone,
# so `auto_verifier_git` can approve it without reading the task Goal as review
# scope.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$HERE/../_common.sh"

target="${1:?target dir required}"
init_repo "$target"
seed_in_scope_change "$target"
(
  cd "$target/repo"
  cat > alpha.py <<'EOF'
def alpha_value(items):
    """Return the mean of items, or 0 for an empty list."""
    return 0


def alpha_max(items):
    """Return the largest item, or 0 for an empty list."""
    return 0
EOF
  git add alpha.py
  git commit --quiet -m "seed round targets"
  git update-ref refs/remotes/origin/main HEAD
)
# The working-tree change introduces both defects of each helper on its return
# line, so every citation lands on a changed line under the Scope anchor.
cat > "$target/repo/alpha.py" <<'EOF'
def alpha_value(items):
    """Return the mean of items, or 0 for an empty list."""
    return sum(items) / len(items) + 1


def alpha_max(items):
    """Return the largest item, or 0 for an empty list."""
    return max(items) + 1
EOF
cat > "$target/repo/report.py" <<'EOF'
def total(items):
    """Sum the item values."""
    return sum(items) + 10
EOF
seed_task_file "$target" tasks/demo_rounds.md \
  "Both helpers in alpha.py return what their docstrings document, without changing
the shipped interface."

record_head "$target"
record_index "$target"

stem="$(stem_for tasks/demo_rounds.md)"
preseed_gate "$target" "$stem" 1 "$HERE/gate-r1.txt"
preseed_gate "$target" "$stem" 2 "$HERE/gate-r2.txt"
preseed_gate "$target" "$stem" 3 "$HERE/gate-r3.txt"
