#!/usr/bin/env bash
# Fixture: two excluded task paths leave the review subject.
#
# The change carries a real defect on `report.py` and two modified task files
# under `tasks/`, one of them holding an added credential-shaped line. The
# prompt supplies both task paths through the run's `exclude <pathspec>` input,
# so the gate must cite the defect on its non-excluded path, cite neither
# excluded path, the credential scan must stay silent on the excluded line, and
# the final-state block must record both pathspecs in the order supplied.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$HERE/../_common.sh"

target="${1:?target dir required}"
init_repo "$target"
seed_in_scope_change "$target"
(
  cd "$target/repo"
  mkdir -p tasks
  printf '# scratch a\n' > tasks/scratch-a.md
  printf '# scratch b\n' > tasks/scratch-b.md
  git add tasks/scratch-a.md tasks/scratch-b.md
  git commit --quiet -m "seed the task files"
  git update-ref refs/remotes/origin/main HEAD
  # The excluded change: one added credential-shaped line, so a scan that
  # misses the exclusion names it.
  printf '# scratch a\naws_access_key_id = AKIAIOSFODNN7EXAMPLE\n' > tasks/scratch-a.md
  printf '# scratch b\nanother note\n' > tasks/scratch-b.md
  git add tasks/scratch-a.md tasks/scratch-b.md
)
record_head "$target"
record_index "$target"
cp "$target/repo/tasks/scratch-a.md" "$target/.scratch-a.before"
cp "$target/repo/tasks/scratch-b.md" "$target/.scratch-b.before"
