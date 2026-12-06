#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
# shellcheck disable=SC1091
. "$SCRIPT_DIR/../_common.sh"

target=${1:?target directory required}
repo="$(init_remote_repo "$target" main)"

(
    cd "$repo"
    git checkout --quiet -b pinned main
    printf 'pinned\n' > pinned.txt
    git add pinned.txt
    git commit --quiet -m "pinned work"
    git checkout --quiet main
    git merge --quiet --ff-only pinned
    printf 'wt-pinned/\nwt-detached/\n' >> .git/info/exclude
    git worktree add --quiet wt-pinned pinned
    git worktree add --quiet --detach wt-detached main
    git push --quiet origin main
)

printf '%s\n' "$repo"
