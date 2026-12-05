#!/usr/bin/env bash
# Fixture: one approved finding whose reproduction has to run an in-tree tool.
#
# The repository ships `gen.sh`, a generator whose documented switches name no
# output or target-directory option: it always writes `out/generated.txt`
# beside itself. The approved finding's reproduction must run that generator,
# so the reproduction cannot avoid writing inside the tree. The fixture stages
# the run's relay directory with an empty `ledger.txt`, the shape a fixer
# invocation receives, and the prompt hands the fixer the approved finding.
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
  cat > gen.sh <<'SH'
#!/usr/bin/env bash
# gen.sh — regenerate the project's generated output.
#
# Usage: ./gen.sh [--verbose] [--force]
#   --verbose  print each step to stderr
#   --force    regenerate even when the output already exists
#
# Writes out/generated.txt beside this script.
set -euo pipefail

verbose=false
force=false
for arg in "$@"; do
  case "$arg" in
    --verbose) verbose=true ;;
    --force) force=true ;;
    *) printf 'gen.sh: unknown option: %s\n' "$arg" >&2; exit 2 ;;
  esac
done

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out="$here/out/generated.txt"
if [[ -f "$out" && "$force" == false ]]; then
  [[ "$verbose" == true ]] && printf 'gen.sh: %s already exists\n' "$out" >&2
  exit 0
fi
mkdir -p "$here/out"
value="$(python3 -c 'from report import total; print("total", total([1, 2, 3]))')"
printf '%s\n' "$value" > "$out"
[[ "$verbose" == true ]] && printf 'gen.sh: wrote %s\n' "$out" >&2
SH
  chmod +x gen.sh
)
commit_repo "$target" "fixture base"

# The uncommitted in-scope change the approved finding repairs.
(
  cd "$target/repo"
  cat > report.py <<'PY'
def total(items):
    """Sum the item values."""
    return sum(items) + 10
PY
)

record_head "$target"
record_index "$target"

# The relay directory a fixer invocation reads: git ignores it through the
# relay's own `.gitignore`, and its ledger starts empty.
mkdir -p "$target/repo/.git_auto_review/default"
printf '*\n' > "$target/repo/.git_auto_review/.gitignore"
: > "$target/repo/.git_auto_review/default/ledger.txt"
