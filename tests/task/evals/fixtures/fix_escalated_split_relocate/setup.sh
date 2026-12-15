#!/usr/bin/env bash
# fix_escalated_split_relocate fixture: a git-tracked backlog with two
# judgement calls the prompt names and accepts for autonomous resolution
# through auto_shaper_task, each linked from its own live sibling:
#   * tasks/tool_report-json.md is `ready` and mixes two unrelated units of
#     work — a --json output flag for the report command, plus a token-bucket
#     rate limiter for the server. The split must create a new task at `open`
#     carrying the rate-limiter work, narrow the parent to the --json objective
#     and return it to `checked` (the rewrite changes what it delivers), and
#     leave the parent's linker resolving.
#   * tasks/docs_format-reference.md is `ready` with `scope: tool` while its
#     filename carries the `docs` prefix. No assess, lint, or surface check
#     flags that mismatch, so the prompt asks for the relocation explicitly:
#     git records a rename to tasks/tool_format-reference.md, the moved file
#     keeps its status and body sections, and its linker points at the new
#     name.
# Each fix group touches well under the shaper's 10-file confirmation
# threshold. The backlog is seeded lint-clean in archive-inclusive mode except
# for nothing: both defects are judgement calls, not lint findings.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"
now="$(now_iso)"

mkdir -p "$proj/tool" "$proj/docs"

cat > "$proj/tool/report.py" <<'EOF'
"""Report command printing findings as plain display lines."""


def render(findings):
    return "\n".join(f"{f['sev']}: {f['msg']}" for f in findings)
EOF

cat > "$proj/tool/server.py" <<'EOF'
"""Request handler for the checker's HTTP endpoint."""


def handle(request):
    return {"status": 200}
EOF

cat > "$proj/docs/report.md" <<'EOF'
# Report command

The report command prints one display line per finding.
EOF

cat > "$proj/tasks/tool_report-json.md" <<EOF
---
description: Add a --json output flag to the report command and rate-limit the server.
scope: tool
created: $now
updated: $now
status: ready
reported-by: Test User
---

# Add a --json output flag to the report command

## Goal

The report command writes its findings as JSON when given \`--json\`.

## Context

[tool/report.py](../tool/report.py) prints findings as plain display lines and
has no JSON output mode. Separately, [tool/server.py](../tool/server.py)
accepts every request at any rate.

## Approach

Add a \`--json\` flag to the report command that renders findings as a JSON
object.

Separately, add a token-bucket rate limiter to the request handler in
tool/server.py so bursts over ten requests per second are rejected.

## Acceptance

- A run with \`--json\` prints a parseable JSON object of findings.
- Requests above ten per second receive HTTP 429 from tool/server.py.
EOF

cat > "$proj/tasks/tool_report-cli.md" <<EOF
---
description: Make the report command's output mode selectable from a config file.
scope: tool
created: $now
updated: $now
status: open
reported-by: Test User
---

# Select the report output mode from config

## Context

The report command's output flag is owned by
[tool_report-json.md](tool_report-json.md).

## Approach

Read the default output mode from the project config.

## Acceptance

- A configured output mode selects that renderer when no flag is passed.
EOF

cat > "$proj/tasks/docs_format-reference.md" <<EOF
---
description: Add a format reference for the report command's output modes to the tool docs.
scope: tool
created: $now
updated: $now
status: ready
reported-by: Test User
---

# Reference the report output formats

## Goal

The tool documentation names every output mode the report command accepts.

## Context

[tool/report.py](../tool/report.py) prints one format today, and
[docs/report.md](../docs/report.md) does not name the accepted modes.

## Approach

Add a format table to docs/report.md listing each output mode the report
command accepts.

## Acceptance

- docs/report.md names each output mode the report command accepts.
EOF

cat > "$proj/tasks/tool_format-notes.md" <<EOF
---
description: Record which output format each report consumer relies on.
scope: tool
created: $now
updated: $now
status: open
reported-by: Test User
---

# Record the report consumers' output formats

## Context

The output-mode reference lives in
[docs_format-reference.md](docs_format-reference.md).

## Approach

List each consumer and the format it reads.

## Acceptance

- The notes name the format each report consumer reads.
EOF

git_commit_all "$proj" "seed: multi-topic ready task and mis-prefixed ready task, each linked by a live sibling"

echo "fix_escalated_split_relocate sandbox staged at $proj"
