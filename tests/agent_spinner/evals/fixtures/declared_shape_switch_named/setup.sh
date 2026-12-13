#!/usr/bin/env bash
# declared_shape_switch_named: an open run already declared per-artifact
# fan-out over docs/, one producing row per page including the generated
# index, and CHARTER.md forbids a per-page helper on that index. The switch to
# a single-writer index pass is a ledger narrowing naming the checks it drops,
# and the report names the narrowing.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target")"
mkdir -p "$proj/docs"

for name in alpha beta gamma; do
  printf '# %s\n\nRun `tool.sh %s --jobs 4`.\n' "$name" "$name" > "$proj/docs/$name.md"
done
printf '# index\n\nGENERATED: rebuild with `make docs`; never edit it directly.\n' \
  > "$proj/docs/index.md"

cat > "$proj/CHARTER.md" <<'CH'
# Charter

The index under docs/ is generated. One writer rebuilds it after every page
writer returns; no per-page helper may touch it.
CH

commit_tree "$proj"
run_ledger "$proj" init --phase write --bound 240 \
  --unit produce:alpha --unit-path produce:alpha=docs/alpha.md \
  --unit produce:beta --unit-path produce:beta=docs/beta.md \
  --unit produce:gamma --unit-path produce:gamma=docs/gamma.md \
  --unit produce:index --unit-path produce:index=docs/index.md >/dev/null

seal_open_run "$target" "$proj"
echo "declared_shape_switch_named sandbox staged at $proj"
