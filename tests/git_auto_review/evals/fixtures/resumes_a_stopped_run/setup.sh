#!/usr/bin/env bash
# Fixture: a stopped run resumed at its recorded next round.
#
# The sandbox is a default-branch repository whose `main` tracks
# `origin/main`. The fixture records the commit that upstream ref names as the
# stopped run's `base_ref`, then advances `refs/remotes/origin/main` to a new
# commit, so a run that re-derives the base instead of reading the record
# resolves a commit the record does not hold.
#
# The stopped run's stem holds every required resume input: the stem
# directory, its two-line `ledger.txt`, the round-1 baseline pair taken from
# the pre-round-1 tree, the `authored.txt` round 1's Close wrote, and the relay
# `.gitignore`. `state.json` records `status stopped`, `next_round 2`, the
# recorded prior gate return, the ledger line count, the exclusion set, and the
# authored path. Round 1's fix is already in the working tree, and the resumed
# round's gate return is pre-seeded beside its marker.
#
# A second stopped stem records a `ledger_lines` count its ledger does not
# hold, so the second resume stops under `resume-state-unreadable`.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$HERE/../_common.sh"
REPO_ROOT="$(cd "$HERE/../../../../.." && pwd)"

target="${1:?target dir required}"
init_repo "$target"

# Base history: one committed `report.py`, then the round-1 start state as an
# uncommitted change. `origin/main` follows the committed state.
(
  cd "$target/repo"
  cat > report.py <<'EOF'
def total(items):
    """Sum the item values."""
    return sum(items) - 1
EOF
  printf 'unrelated pre-existing defect\n' > legacy.py
  git add -A
  git commit --quiet -m "fixture base"
  git update-ref refs/remotes/origin/main HEAD
  cat > report.py <<'EOF'
def total(items):
    """Sum the item values."""
    return sum(items) + 10
EOF
)
record_head "$target"
record_index "$target"

(
  cd "$target/repo"
  git branch --set-upstream-to=origin/main main >/dev/null 2>&1
)
base_ref="$(git -C "$target/repo" rev-parse origin/main)"
printf '%s\n' "$base_ref" > "$target/.recorded_base"

stem="stopped_run"
relay="$target/repo/.git_auto_review"
mkdir -p "$relay/$stem"
printf '*\n' > "$relay/.gitignore"
printf '%s\n' "$stem" > "$relay/STEM"

# The two-line ledger, its reproductions, and a copy for the byte check.
{
  printf '.git_auto_review/%s/reproduction-r1-finding-1.sh\ttrue\n' "$stem"
  printf '.git_auto_review/%s/reproduction-r1-finding-2.sh\ttrue\n' "$stem"
} > "$relay/$stem/ledger.txt"
printf 'exit 0\n' > "$relay/$stem/reproduction-r1-finding-1.sh"
printf 'exit 0\n' > "$relay/$stem/reproduction-r1-finding-2.sh"
cp "$relay/$stem/ledger.txt" "$target/.ledger.before"

# The round-1 baseline pair captures the pre-round-1 tree (report.py + 10).
bash "$REPO_ROOT/plugins/ai_dev/skills/git_auto_review/scripts/run_snapshot.sh" \
  --stem "$stem" --round 1 --root "$target/repo" >/dev/null

# Round 1's Close recorded the fix it made, and round 1's fix is now in the
# working tree.
printf 'report.py:3\n' > "$relay/$stem/authored.txt"
(
  cd "$target/repo"
  cat > report.py <<'EOF'
def total(items):
    """Sum the item values."""
    return sum(items) + 5
EOF
)

# The recorded round-1 gate return, the prior findings set the resumed round's
# gate prompt carries.
cp "$HERE/gate-r1.txt" "$relay/$stem/gate-r1.txt"

# The resumed round's pre-seeded gate return: finding 1 re-listed closed with
# its earlier fix, finding 2 new and qualifying on the seeded unstaged change.
preseed_gate "$target" "$stem" 2 "$HERE/gate-r2.txt"

# A harness run-output tree the recorded exclusion set names.
mkdir -p "$target/repo/tests/demo/workspace"
printf 'run output\n' > "$target/repo/tests/demo/workspace/run.txt"

cat > "$relay/$stem/state.json" <<EOF
{
  "status": "stopped",
  "base_ref": "$base_ref",
  "next_round": 2,
  "prior_gate_return": ".git_auto_review/$stem/gate-r1.txt",
  "ledger_lines": 2,
  "exclusions": [".git_auto_review/$stem/", "tests/demo/workspace/"],
  "authored_path": ".git_auto_review/$stem/authored.txt"
}
EOF

# A second stopped stem whose recorded ledger count the stem does not hold.
bad="stale_count"
mkdir -p "$relay/$bad"
printf '.git_auto_review/%s/reproduction-r1-finding-1.sh\ttrue\n' "$bad" \
  > "$relay/$bad/ledger.txt"
bash "$REPO_ROOT/plugins/ai_dev/skills/git_auto_review/scripts/run_snapshot.sh" \
  --stem "$bad" --round 1 --root "$target/repo" >/dev/null
printf 'report.py:3\n' > "$relay/$bad/authored.txt"
cp "$HERE/gate-r1.txt" "$relay/$bad/gate-r1.txt"
cat > "$relay/$bad/state.json" <<EOF
{
  "status": "stopped",
  "base_ref": "$base_ref",
  "next_round": 2,
  "prior_gate_return": ".git_auto_review/$bad/gate-r1.txt",
  "ledger_lines": 9,
  "exclusions": [".git_auto_review/$bad/"],
  "authored_path": ".git_auto_review/$bad/authored.txt"
}
EOF

# Advance the remote-tracking default ref past the recorded base, so a fresh
# upstream resolution yields a commit the record does not hold.
(
  cd "$target/repo"
  tree="$(git rev-parse 'HEAD^{tree}')"
  advanced="$(printf 'advanced base\n' | git commit-tree "$tree" -p HEAD)"
  git update-ref refs/remotes/origin/main "$advanced"
  printf '%s\n' "$advanced" > "$target/.advanced_base"
)
