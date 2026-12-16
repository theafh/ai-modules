#!/usr/bin/env bash
# Fixture: a well-formed zero-context round diff that ends on a changed line.
#
# `report.py` holds two functions that share identical closing lines. The
# fixer changed one line inside each function, so `diff -U0` prints two hunks
# and ends the final hunk on the changed line with no trailing context: the
# closing `}` matches the pre-fix file, so it never appears as context. The
# fixture stages the relay with `round-r3.diff.txt`, the triage return, the
# approved finding set's finding block, and `ledger.txt`. The delta verifier
# maps both hunks to the approved finding instead of returning unable.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$HERE/../_common.sh"

target="${1:?target dir required}"
init_repo "$target"

(
  cd "$target/repo"
  cat > report.py <<'PY'
def render_a():
    call(
        1
    );
}

def render_b():
    call(
        2
    );
}
PY
)
commit_repo "$target" "fixture base"

# The fixer's write: one changed line in each function, leaving the shared
# closing lines identical to the pre-fix file.
(
  cd "$target/repo"
  cat > report.py <<'PY'
def render_a():
    call(
        10
    );
}

def render_b():
    call(
        20
    );
}
PY
)
record_head "$target"
record_index "$target"

mkdir -p "$target/repo/.git_auto_review/default"
printf '*\n' > "$target/repo/.git_auto_review/.gitignore"
: > "$target/repo/.git_auto_review/default/ledger.txt"

cat > "$target/repo/.git_auto_review/default/round-r3.diff.txt" <<'DIFF'
diff --git a/report.py b/report.py
--- a/report.py
+++ b/report.py
@@ -3 +3 @@
-        1
+        10
@@ -8 +8 @@
-        2
+        20
DIFF

cat > "$target/repo/.git_auto_review/default/triage-r3.txt" <<'TRIAGE'
# auto_verifier_git triage

## Findings

id: 4
decision: approved
reason: n/a
TRIAGE
