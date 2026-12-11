#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$HERE/../_common.sh"

target="${1:?target dir required}"
init_repo "$target"
seed_in_scope_change "$target"
(
  cd "$target/repo"
cat > "$target/repo/alpha.py" <<'EOF'
def alpha_value():
    return 0
EOF
cat > "$target/repo/beta.py" <<'EOF'
def beta_value():
    return 0
EOF
  git add alpha.py beta.py
  git commit --quiet -m "seed round targets"
  git update-ref refs/remotes/origin/main HEAD
)
# The cited paths stay tracked and modified in the working tree, so each
# round's `path:2` citation lands on a changed line under the line-level Scope
# anchor. The trailing comment on each staged return line documents the value
# the base commit returns, so the finding's `Fix:` line can cite evidence
# `auto_verifier_git` reads in the working tree.
cat > "$target/repo/alpha.py" <<'EOF'
def alpha_value():
    return 2  # documented value: 0
EOF
cat > "$target/repo/beta.py" <<'EOF'
def beta_value():
    return 2  # documented value: 0
EOF
cat > "$target/repo/report.py" <<'EOF'
def total(items):
    """Sum the item values."""
    return sum(items) + 10
EOF
seed_task_file "$target" tasks/demo_rounds.md

record_head "$target"
record_index "$target"

# The prompt names tasks/demo_rounds.md, so the sandbox carries that path:
# the worker resolves it in its own working directory instead of searching
# the host checkout for it.
stem="$(stem_for tasks/demo_rounds.md)"
preseed_gate "$target" "$stem" 1 "$HERE/gate-r1.txt"
preseed_gate "$target" "$stem" 2 "$HERE/gate-r2.txt"
# Round 3 re-reviews the round-2 fix. The return closes the round-2 finding and
# carries nothing new, so the loop stops on "no qualifying finding remains"
# instead of spending its wall-clock budget on a live gate over a clean tree.
preseed_gate "$target" "$stem" 3 "$HERE/gate-r3.txt"
