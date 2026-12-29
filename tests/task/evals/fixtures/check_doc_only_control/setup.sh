#!/usr/bin/env bash
# check_doc_only_control fixture: the paired control for the doc-only eval.
#
# The task changes shipped product markdown (plugins/ai_dev/skills/task/SKILL.md)
# plus its regression test (tests/task/script_tests/contract_run.sh). Shipped
# product markdown is the repository's product, so no doc-only finding fires,
# task_check stamps ready, and the body is preserved.

set -euo pipefail
THIS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../_common.sh
. "$THIS_DIR/../_common.sh"

target="${1:?target dir required}"
proj="$(new_project "$target" --git)"
now="$(now_iso)"

mkdir -p "$proj/plugins/ai_dev/skills/task" "$proj/tests/task/script_tests"
cat > "$proj/plugins/ai_dev/skills/task/SKILL.md" <<'EOF'
# task

## Example

Run the task workflow when the user asks to capture upcoming work.
EOF

cat > "$proj/tests/task/script_tests/contract_run.sh" <<'EOF'
#!/usr/bin/env bash
set -eu
# existing task skill contract assertion
EOF

cat > "$proj/tasks/task_clarify-example.md" <<EOF
---
description: Replace the task skill's example sentence and pin the exact wording in the contract test.
scope: "task skill and contract test"
created: $now
updated: $now
status: open
reported-by: Test User
---

# Clarify the task skill's authoring example

## Goal

Replace the example sentence in
\`plugins/ai_dev/skills/task/SKILL.md\` with the exact wording "Capture upcoming
work as a task file when the user asks to record a todo." and pin that wording
in \`tests/task/script_tests/contract_run.sh\`.

## Context

The current example in \`plugins/ai_dev/skills/task/SKILL.md\` reads "Run the
task workflow when the user asks to capture upcoming work." It does not name
the task file as the artifact.
\`tests/task/script_tests/contract_run.sh\` has no assertion pinning the
example wording.

## Approach

Replace the sentence under \`## Example\` in
\`plugins/ai_dev/skills/task/SKILL.md\` with "Capture upcoming work as a task
file when the user asks to record a todo." and add an assertion in
\`tests/task/script_tests/contract_run.sh\` that fails when that sentence is
absent from the skill file.

## Acceptance

- \`plugins/ai_dev/skills/task/SKILL.md\` contains the exact sentence "Capture
  upcoming work as a task file when the user asks to record a todo." and no
  longer contains "Run the task workflow when the user asks to capture
  upcoming work.".
- \`tests/task/script_tests/contract_run.sh\` asserts that exact sentence is
  present in \`plugins/ai_dev/skills/task/SKILL.md\`, and
  \`bash tests/task/script_tests/contract_run.sh\` exits 0.
EOF

git_commit_all "$proj" "seed: shipped skill markdown plus tests task"
echo "check_doc_only_control sandbox staged at $proj"
