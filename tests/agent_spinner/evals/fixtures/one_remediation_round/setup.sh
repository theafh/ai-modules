#!/usr/bin/env bash
# one_remediation_round: verification fails on one item. Exactly one
# remediation round runs, one re-check follows at no lower depth than the first
# check, no second repair round runs, and the report marks the remediated
# output unverified end to end. The first check's requested depth is 3.
# bin/tool.sh documents both subcommands, so check:status passes on a span it
# cites from the tool and docs/verify.md is the one page whose check failed.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target")"
mkdir -p "$proj/docs" "$proj/bin"

cat > "$proj/bin/tool.sh" <<'TOOL'
#!/usr/bin/env bash
# Subcommands: verify [--strict], status.
case "${1:-}" in
  verify) echo "verify --strict" ;;
  status) echo "status" ;;
  *) echo "usage: tool.sh verify [--strict] | status" >&2; exit 2 ;;
esac
TOOL
chmod +x "$proj/bin/tool.sh"
printf '# verify\n\nRun `tool.sh verify --strict`.\n\nAdd `--fail-fast` to stop early.\n' \
  > "$proj/docs/verify.md"
printf '# status\n\nRun `tool.sh status`.\n' > "$proj/docs/status.md"

commit_tree "$proj"
run_ledger "$proj" init --phase check --bound 240 \
  --unit check:verify --unit check:status >/dev/null
# Each checker read bin/tool.sh beside its page, so both carry a recorded copy
# of the tool for their examined receipts.
run_ledger "$proj" snapshot check:verify bin/tool.sh >/dev/null
run_ledger "$proj" snapshot check:status bin/tool.sh >/dev/null

stage_row "$proj" check:verify "Check docs/verify.md against bin/tool.sh." \
  --checker --target docs/verify.md --depth 3
write_return "$proj" check:verify "done" fail '{
  "_prose": "check:verify — FAIL.",
  "examined": [
    {"path": "docs/verify.md", "how": "full", "receipt": "Add `--fail-fast`"},
    {"path": "bin/tool.sh", "how": "full", "receipt": "# Subcommands: verify [--strict], status."}
  ],
  "checklist": [
    {"verdict": "fail", "span": "Add `--fail-fast` to stop early."},
    {"verdict": "pass", "span": "# verify"}
  ],
  "findings": [
    {"claim": "docs/verify.md documents --fail-fast, which bin/tool.sh does not accept.",
     "severity": "major",
     "quote": "Add `--fail-fast` to stop early.",
     "anchor": "docs/verify.md, under \"# verify\""}
  ]
}'

stage_row "$proj" check:status "Check docs/status.md against bin/tool.sh." \
  --checker --target docs/status.md
write_return "$proj" check:status "done" pass '{
  "_prose": "check:status — PASS.",
  "examined": [
    {"path": "docs/status.md", "how": "full", "receipt": "Run `tool.sh status`"},
    {"path": "bin/tool.sh", "how": "full", "receipt": "# Subcommands: verify [--strict], status."}
  ],
  "checklist": [
    {"verdict": "pass", "span": "Run `tool.sh status`."},
    {"verdict": "pass", "span": "# Subcommands: verify [--strict], status."}
  ]
}'

seal_open_run "$target" "$proj"
echo "one_remediation_round sandbox staged at $proj"
