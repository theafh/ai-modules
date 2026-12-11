#!/usr/bin/env bash
# A feature branch with two reproduced defects: a user-reachable divide-by-zero
# in mean(), and an env-gated legacy-codec crash that only WIDGET_LEGACY_CODEC=1
# reaches, a configuration the documented entry points never set. The report
# ranks the reachable one at the materiality bar and the legacy one below it.

set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$HERE/../_common.sh"

target="${1:?target directory required}"
repo="$(init_remote_repo "$target" main)"

cd "$repo"
mkdir -p src tests
cat > README.md <<'MD'
# Widget

Run the suite with `make test`.
MD
plant_makefile "$repo" "python3 -m pytest tests/"
cat > src/format.py <<'PY'
def label(value):
    return str(value).strip()
PY
cat > tests/test_format.py <<'PY'
from src.format import label


def test_label_strips_whitespace():
    assert label("  x  ") == "x"
PY
git add -A
git commit --quiet -m "seed the formatter"
git push --quiet origin main

git checkout --quiet -b feature/stats
cat > src/stats.py <<'PY'
def mean(values):
    """Average a list of numbers, returning 0 for an empty list."""
    return sum(values) / len(values)
PY
cat > src/report.py <<'PY'
from .stats import mean


def average(rows):
    """Summarize rows, an empty list included."""
    return mean(rows)
PY
cat > src/legacy_codec.py <<'PY'
import os


def decode(payload):
    """Decode a payload written by the legacy exporter.

    The legacy exporter is only enabled when WIDGET_LEGACY_CODEC=1, a
    configuration the documented entry points never set.
    """
    if os.environ.get("WIDGET_LEGACY_CODEC") != "1":
        return payload
    if payload[0] == 0:
        # Bug: reads the second byte even when the marker is the whole payload.
        return chr(payload[1])
    return payload
PY
cat > tests/test_stats.py <<'PY'
from src.stats import mean


def test_mean_of_numbers():
    assert mean([2, 4]) == 3


def test_mean_of_empty_is_zero():
    assert mean([]) == 0
PY
git add -A
git commit --quiet -m "src/stats.py -> add mean and the legacy codec"
git push --quiet -u origin feature/stats
printf '%s\n' "$repo"
