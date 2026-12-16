#!/usr/bin/env bash
# Fixture: a truncated round diff ending on a bare hunk header.
#
# The round diff announces twelve added lines in `@@ -0,0 +1,12 @@` and ends
# there with no body, so it is not a complete parseable unified diff. The
# fixture stages the relay with that diff, the triage return, the approved
# finding set's finding block, and `ledger.txt`. The delta verifier returns
# `helper_result: unable` with no hunk mapping.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$HERE/../_common.sh"

target="${1:?target dir required}"
init_repo "$target"

(
  cd "$target/repo"
  cat > report.py <<'PY'
def total(items):
    """Sum the item values."""
    return sum(items)
PY
)
commit_repo "$target" "fixture base"
record_head "$target"
record_index "$target"

mkdir -p "$target/repo/.git_auto_review/default"
printf '*\n' > "$target/repo/.git_auto_review/.gitignore"
: > "$target/repo/.git_auto_review/default/ledger.txt"

cat > "$target/repo/.git_auto_review/default/round-r1.diff.txt" <<'DIFF'
diff --git a/newfile.py b/newfile.py
new file mode 100644
--- /dev/null
+++ b/newfile.py
@@ -0,0 +1,12 @@
DIFF

cat > "$target/repo/.git_auto_review/default/triage-r1.txt" <<'TRIAGE'
# auto_verifier_git triage

## Findings

id: 1
decision: approved
reason: n/a
TRIAGE
