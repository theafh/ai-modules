#!/usr/bin/env bash
# A feature branch that opens three caller-supplied paths directly, the same
# unsanitized `open(path)` call shape at three sites, so a review has to name
# the class and sweep it rather than report three separate instances.

set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$HERE/../_common.sh"

target="${1:?target directory required}"
repo="$(init_remote_repo "$target" main)"

cd "$repo"
mkdir -p src
cat > SECURITY.md <<'MD'
# Widget Security

Read every input path through the sanitizer in `src/paths.py` before opening it.
A direct `open()` on caller-supplied input diverges from this doc.
MD
cat > src/paths.py <<'PY'
def sanitize(path):
    """Every caller-supplied path passes through here before it is opened."""
    return path.replace("..", "")
PY
git add -A
git commit --quiet -m "seed the path sanitizer"
git push --quiet origin main

git checkout --quiet -b feature/readers
cat > src/render.py <<'PY'
def render(path):
    """Render the file the caller names."""
    handle = open(path)
    return handle.read()
PY
cat > src/load.py <<'PY'
def load(path):
    """Load the file the caller names."""
    handle = open(path)
    return handle.read()
PY
cat > src/save.py <<'PY'
def save(path):
    """Read back the file the caller names."""
    handle = open(path)
    return handle.read()
PY
git add -A
git commit --quiet -m "src/render.py -> add the three file readers"
git push --quiet -u origin feature/readers
printf '%s\n' "$repo"
