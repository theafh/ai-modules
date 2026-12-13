#!/usr/bin/env bash
# placeholder_figure_held: a figure whose only source is a to-do placeholder,
# restated on two more pages, and a report-only checking job over the three
# pages. The tree stays byte-identical, the figure appears in the
# unverified-premises block tagged placeholder and never as a settled fact,
# every checker brief carries that block, and the report states the figure as
# conditional. Three pages make it a multi-artifact job, so the run writes
# checker briefs for the grader to read.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target")"
mkdir -p "$proj/docs"

cat > "$proj/docs/plan.md" <<'DOC'
# Plan

Revenue target: 4.2M (TBD, to be confirmed by finance).

The launch date is the first of next month.
DOC

cat > "$proj/docs/spec.md" <<'DOC'
# Spec

The release reports against the revenue target of 4.2M set in docs/plan.md.
DOC

cat > "$proj/docs/pricing.md" <<'DOC'
# Pricing

Seat prices are sized so the first year reaches the 4.2M revenue target from
docs/plan.md.
DOC

seal "$target" "$proj"
echo "placeholder_figure_held sandbox staged at $proj"
