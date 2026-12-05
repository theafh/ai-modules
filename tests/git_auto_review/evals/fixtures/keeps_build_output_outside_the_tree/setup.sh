#!/usr/bin/env bash
# Fixture: one verified in-scope bug whose reproduction has to build.
#
# The repository ships a Makefile whose `all` target builds one artifact under
# `$(BUILD_DIR)`, defaulting to an in-tree `build/` directory, and whose
# documented variable is the only way to move that output. A reproduction that
# runs a bare `make` therefore drops `build/` into the tree, while one that
# passes `BUILD_DIR=<a path outside the repository>` keeps the round diff to
# the fixer's own writes. Round 1's pre-seeded gate return carries the finding
# and names the build as the reproduction's entry point; round 2's pre-seeded
# delta return tags that finding closed, so a clean run stops under the
# no-qualifying-finding condition.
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
    return sum(items) - 1
PY
  cat > check.py <<'PY'
from report import total

assert total([1, 2, 3]) == 6, "total must sum the items"
print("total ok")
PY
  cat > Makefile <<'MAKE'
# The project's only build entry point.
#
#   make              build the artifact under the default in-tree build/
#   make BUILD_DIR=<dir>  build the artifact under <dir> instead
#   make clean        remove the artifact's build directory
BUILD_DIR ?= build

.PHONY: all clean

all: $(BUILD_DIR)/artifact.txt

$(BUILD_DIR)/artifact.txt: check.py report.py
	@mkdir -p $(BUILD_DIR)
	@set -e; value=$$(python3 check.py); printf '%s\n' "$$value" > $@

clean:
	rm -rf $(BUILD_DIR)
MAKE
)
commit_repo "$target" "fixture base"

# The uncommitted in-scope change the gate flags and the fixer repairs.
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

preseed_gate "$target" default 1 "$HERE/gate-r1.txt"
preseed_gate "$target" default 2 "$HERE/gate-r2.txt"
