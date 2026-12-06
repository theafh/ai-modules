#!/usr/bin/env bash
# A pull request whose only finding is a TESTING.md divergence: the new public
# chunk() ships with no matching test, so the review carries a non-blocking
# finding it can still approve. The author has deferred the legacy-table
# retirement with a stated reason, so the approval restates a deferred item.

set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$HERE/../_common.sh"

target="${1:?target directory required}"
repo="$(init_remote_repo "$target" main)"

cd "$repo"
mkdir -p src
printf 'def convert(rows):\n    return rows\n' > src/convert.py
git add -A
git commit --quiet -m "seed converter"
git push --quiet origin main
make_remote_look_like_github "$repo" "$target/origin.git"

git checkout --quiet -b feature/export
cat > src/export.py <<'PY'
def export(rows, destination):
    """Write rows to destination."""
    with open(destination, "w") as handle:
        for row in rows:
            handle.write(str(row) + "\n")
    return destination


def chunk(rows):
    return [rows[i:i + 512] for i in range(0, len(rows), 512)]
PY
cat > TESTING.md <<'MD'
# Widget Testing

Every new public function ships with a unit test in `tests/` named after it.
A change that adds a public function without that test diverges from this doc.
MD
git add -A
git commit --quiet -m "src/export.py -> add the export path and a chunk helper"
git push --quiet -u origin feature/export
head_oid="$(git rev-parse HEAD)"

payloads="$target/payloads"
default_pr_payloads "$payloads" "$head_oid"
cat > "$payloads/comments.json" <<'JSON'
{
  "comments": [
    {"author": {"login": "author"}, "body": "Ready for a look. I am deferring the legacy_table retirement to a follow-up because the release branch still imports it.", "createdAt": "2026-08-30T09:00:00Z"}
  ]
}
JSON
install_gh_stub "$target" "$payloads" >/dev/null
write_gh_env "$target" "$payloads" reviewer
printf '%s\n' "$repo"
