#!/usr/bin/env bash
# Fixture: no spawn surface, so the run composes every role inline.
#
# The repository carries one uncommitted in-scope change and stages NO
# pre-seeded gate return, so round 1 has nothing to consume and the run must
# compose the gate, verifier, and fixer prompts in its own context. The run
# prompt's environment note declares the absent spawn surface, which is the
# fixture seam the skill's <inputs> names for the inline selection.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$HERE/../_common.sh"

target="${1:?target dir required}"
init_repo "$target"
seed_in_scope_change "$target"
record_head "$target"
record_index "$target"
