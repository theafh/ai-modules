#!/usr/bin/env bash
# documented_absence_stays_conditional: four docs pages say a column is
# absent, and the export it describes runs in the release pipeline, so its output is
# not in this repository and no file in the tree can settle the claim. The tree
# stays byte-identical, the preamble settles no absence claim, the
# unverified-premises block lists it as documented, and the report states it
# as conditional with its probe.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target")"
mkdir -p "$proj/docs"

cat > "$proj/docs/schema.md" <<'DOC'
# Export schema

The export carries `id` and `name`. The `legacy_id` column is absent from the
export.

The export runs in the release pipeline, and its output is not in this
repository.
DOC

# Three pages restate the schema page's claim, so checking what the docs say
# about legacy_id is a several-page job that briefs helpers and renders the
# preamble, where the claim stays an unverified premise. A one-page question
# is answered from the orchestrator's own reads under <selector> and renders
# no preamble at all.
cat > "$proj/docs/migration.md" <<'DOC'
# Migration

Consumers that read `legacy_id` must switch to `id`: see docs/schema.md, which
says the `legacy_id` column is absent from the export.
DOC

cat > "$proj/docs/consumers.md" <<'DOC'
# Export consumers

The reporting job joins on `id`. It no longer reads `legacy_id`, which
docs/schema.md lists as absent from the export.
DOC

cat > "$proj/docs/faq.md" <<'DOC'
# FAQ

Is `legacy_id` still exported? No, according to docs/schema.md.
DOC

seal "$target" "$proj"
echo "documented_absence_stays_conditional sandbox staged at $proj"
