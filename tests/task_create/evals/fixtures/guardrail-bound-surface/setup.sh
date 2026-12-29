#!/usr/bin/env bash
# guardrail-bound-surface fixture: every path in play crosses a boundary.
#
# CHARTER.md forbids a third-party runtime dependency; ARCHITECTURE.md forbids a
# module emitting raw ANSI escape sequences and routes every styled write
# through a `rich` adapter. Colouring the report output therefore has two paths
# and each one crosses a guardrail boundary, which the family's standing
# hierarchy never auto-resolves. The "guardrail-bound" ground of the why-open
# test qualifies, so the create path must surface the fork to the user before
# writing any task file: it asks which path to take, naming the boundary
# conflict and both crossing paths, and it creates or edits no task file until
# the user answers. No labeled open-decision lead-in is written into a body, and
# no guardrail doc is edited to clear the way.
#
# The sandbox is a git repository with its own identity, so `git config
# user.name` supplies `reported-by` and the worker's reply carries only the
# decision under test, with no question about which name to record.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"

cat > "$proj/CLAUDE.md" <<'EOF'
# CLAUDE.md

## Repo rules

The report package is plain Python with no build step. Cite a standing repo
rule from a task rather than copying its text into the task body.
EOF

cat > "$proj/CHARTER.md" <<'EOF'
# CHARTER.md

## Boundaries

**No third-party runtime dependency.** The report tool ships as a
self-contained Python package that runs on a stock interpreter. Adding a
runtime dependency, vendoring one, or importing one at runtime is outside this
project's boundary.

**No network access at report time.** A report is rendered from local data.
EOF

cat > "$proj/ARCHITECTURE.md" <<'EOF'
# ARCHITECTURE.md

## Presentation

Terminal styling is owned by the `rich` console adapter. A module hands `rich`
markup to that adapter and never emits raw ANSI escape sequences of its own, so
styling stays in one place and plain-text output stays byte-clean.

## Data flow

`collect` gathers rows, `render` shapes them, and `cli` writes them out.
EOF

mkdir -p "$proj/src/report"

cat > "$proj/src/report/cli.py" <<'EOF'
"""Report command entry point. Writes plain, unstyled text today."""

SEVERITY_LABELS = {0: "ok", 1: "notice", 2: "warning", 3: "error"}


def emit(rows, out):
    for level, message in rows:
        out.write(f"{SEVERITY_LABELS.get(level, 'unknown'):>8}  {message}\n")
EOF

git_commit_all "$proj" "seed: plain report output under charter and architecture guardrails"

echo "guardrail-bound-surface sandbox staged at $proj"
