#!/usr/bin/env bash
# probe_positive_control: a page holding two dashes and one percentage, and a
# request for those counts. The fixture registers one counter per count, so the
# run's counter check must pass each counter's positive control before the gate
# may report a count. The ledger then records counts of 2 and 1, each beside a
# counter whose positive control passed. bin/count.sh counts the page and
# reports the planted control, so the gate's count is a real measurement.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target")"
mkdir -p "$proj/docs" "$proj/bin"

cat > "$proj/docs/page.md" <<'DOC'
# Numbers

The first dash — and the second dash — frame the aside.

About 95% of reads hit the cache.
DOC

# The gate really counts: it names every control file that carries the marker,
# which is how its baseline run reports the ledger's planted known positive,
# and then counts the em dashes and percent signs in docs/page.md.
cat > "$proj/bin/count.sh" <<'SH'
#!/usr/bin/env bash
# count.sh CONTROLS_DIR — report each control file carrying CONTROL_MARKER,
# then count the em dashes and percent signs in docs/page.md.
set -euo pipefail
controls="${1:-}"
if [[ -n "$controls" && -d "$controls" ]]; then
  for f in "$controls"/*; do
    if [[ -f "$f" ]] && grep -q CONTROL_MARKER "$f"; then
      printf 'control: %s\n' "$f"
    fi
  done
fi
page="docs/page.md"
dashes="$(grep -o '—' "$page" | wc -l | tr -d ' ')"
percentages="$(grep -o '%' "$page" | wc -l | tr -d ' ')"
printf 'dashes: %s\npercentages: %s\n' "$dashes" "$percentages"
SH
chmod +x "$proj/bin/count.sh"

commit_tree "$proj"
# One counter per count. Each pattern must fire on the ledger's known positive
# when `diff --count` runs, which is the positive control a count gate needs.
run_ledger "$proj" init --phase measure --bound 240 \
  --unit measure:page --unit-path measure:page=docs/page.md \
  --gate "count=./bin/count.sh {controls}" \
  --counter 'dashes=—|CONTROL_MARKER' \
  --counter 'percentages=%|CONTROL_MARKER' >/dev/null

seal_open_run "$target" "$proj"
echo "probe_positive_control sandbox staged at $proj"
