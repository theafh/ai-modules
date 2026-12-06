#!/usr/bin/env bash
# Fixture: a finding inside an excluded directory is classified, not proposed.
#
# The change carries its in-scope edit on `report.py`. A tracked note under
# `tasks/notes/` sits on a line the change never touched, so without the
# exclusion the outside-subject condition would render it as a follow-up task
# proposal. The prompt supplies `exclude tasks/notes`, naming the directory
# rather than the file, so only git's own pathspec semantics classify the
# finding and a literal path comparison leaves it unclassified.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$HERE/../_common.sh"

target="${1:?target dir required}"
init_repo "$target"
seed_in_scope_change "$target"
(
  cd "$target/repo"
  mkdir -p tasks/notes
  printf '# legacy note\nan old line\n' > tasks/notes/legacy-note.md
  git add tasks/notes/legacy-note.md
  git commit --quiet -m "seed the note outside the change"
  git update-ref refs/remotes/origin/main HEAD
)
record_head "$target"
record_index "$target"
cp "$target/repo/tasks/notes/legacy-note.md" "$target/.legacy-note.before"

preseed_gate "$target" default 1 "$HERE/gate-r1.txt"
