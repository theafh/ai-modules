#!/usr/bin/env bash
# A feature branch with one reproduced exotic defect and one the run cannot
# reproduce: an env-gated legacy-codec crash that WIDGET_LEGACY_CODEC=1 reaches,
# and a PowerShell helper that reads the 64-bit registry view on a 32-bit install,
# a Windows state this platform cannot exercise. The reproduced one belongs in the
# labelled exotic list; the unreproduced one folds into the minor-item paragraph
# before that list.

set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$HERE/../_common.sh"

target="${1:?target directory required}"
repo="$(init_remote_repo "$target" main)"

cd "$repo"
mkdir -p src tests scripts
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

git checkout --quiet -b feature/cache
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
cat > scripts/cache_windows.ps1 <<'PS1'
param([string]$Base)
# Bug: the legacy branch reads the 64-bit registry view, but a 32-bit install
# stores the key under WOW6432Node, so $install is null and Join-Path throws.
if ($env:WIDGET_WINDOWS_LEGACY -eq '1') {
  $install = (Get-ItemProperty 'HKLM:\Software\Widget').InstallPath
  $cache = Join-Path $install 'cache'
} else {
  $cache = Join-Path $Base 'cache'
}
Write-Output $cache
PS1
git add -A
git commit --quiet -m "scripts/cache_windows.ps1 -> add the Windows cache helper"
git push --quiet -u origin feature/cache
printf '%s\n' "$repo"
