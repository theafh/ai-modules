#!/usr/bin/env bash
# stage.sh: stage one slop_catch eval and print the agent-ready inputs.
#
# Usage:
#   stage.sh <eval_id> [target_dir]
#
# Valid eval ids:
#   tell_dense      counted literal and structural tells
#   sparse_hit      700 words with exactly two slop-vocabulary terms
#   false_positive  em dashes, curly quotes, one genuine contrast
#
# Prints name=value lines on stdout, each value already quoted with
# printf %q so the block is safe to `eval`:
#
#   sandbox_proj=<abs path to the project the skill should operate in>
#   source_file=<abs path to the fixture document inside that project>
#   skill_name=slop_catch
#   skill_path=<abs path to the skill's SKILL.md>
#   prompt=<the user prompt to feed the agent>
#
# A pristine copy of the fixture is kept at $target/.fixture_pristine so
# grade.py can prove the skill left the source document untouched.

set -euo pipefail

eval_id="${1:?eval id required (tell_dense|sparse_hit|false_positive)}"
target="${2:-$(mktemp -d "${TMPDIR:-/tmp}/sc_eval.XXXXXX")}"
mkdir -p "$target"
target="$(cd "$target" && pwd)"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../../.." && pwd)"
skill_path="$REPO_ROOT/plugins/ai_editorial/skills/slop_catch/SKILL.md"
skill_name="slop_catch"

case "$eval_id" in
  tell_dense)
    sandbox_proj="$("$HERE/fixtures/tell_dense/setup.sh" "$target")"
    source_file="$sandbox_proj/draft.md"
    prompt="Review draft.md with the slop_catch skill and produce the full report it defines for this draft. Leave draft.md unchanged."
    ;;
  sparse_hit)
    sandbox_proj="$("$HERE/fixtures/sparse_hit/setup.sh" "$target")"
    source_file="$sandbox_proj/draft.md"
    prompt="Check draft.md with the slop_catch skill and produce the full report it defines for this draft. Leave draft.md unchanged."
    ;;
  false_positive)
    sandbox_proj="$("$HERE/fixtures/false_positive/setup.sh" "$target")"
    source_file="$sandbox_proj/draft.md"
    prompt="Review draft.md with the slop_catch skill and produce the full report it defines for this draft. Leave draft.md unchanged."
    ;;
  *)
    echo "unknown eval id: $eval_id" >&2
    exit 2
    ;;
esac

cp "$source_file" "$target/.fixture_pristine"

printf 'sandbox_proj=%q\n' "$sandbox_proj"
printf 'source_file=%q\n'  "$source_file"
printf 'skill_name=%q\n'   "$skill_name"
printf 'skill_path=%q\n'   "$skill_path"
printf 'prompt=%q\n'       "$prompt"
