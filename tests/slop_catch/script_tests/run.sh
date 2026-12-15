#!/usr/bin/env bash
# script_tests/run.sh: deterministic checks for the slop_catch skill.
#
# Covers the files the skill ships, its SKILL.md and structural-tell ruleset
# contract, the detector unit tests, and the registration lockstep.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../../.." && pwd)"
SKILL_DIR="$REPO_ROOT/plugins/ai_editorial/skills/slop_catch"
SKILL="$SKILL_DIR/SKILL.md"
DETECTOR="$SKILL_DIR/scripts/detect_slop.py"
RULESET="$SKILL_DIR/references/structural_tells.md"
PLUGIN_README="$REPO_ROOT/plugins/ai_editorial/README.md"
ROOT_README="$REPO_ROOT/README.md"
LINTER="$REPO_ROOT/plugins/ai_dev/skills/ai_instruction_formatting/scripts/lint_pseudo_xml.py"

pass=0
fail=0
failures=()

check() {
  local label="$1"; shift
  if "$@" >/dev/null 2>&1; then
    pass=$((pass+1)); printf '  PASS  %s\n' "$label"
  else
    fail=$((fail+1)); printf '  FAIL  %s\n' "$label"; failures+=("$label")
  fi
}

file_has() { grep -Eq "$2" "$1"; }
file_lacks() { ! grep -Eq "$2" "$1"; }
file_has_fixed() { grep -Fq "$2" "$1"; }

section_has() {
  awk -v tag="$2" '
    index($0, "<" tag ">") { inside = 1 }
    inside                 { print }
    index($0, "</" tag ">") { inside = 0 }
  ' "$1" | grep -Eq -e "$3"
}

description_has() {
  python3 - "$1" "$2" <<'PY'
import re, sys
text = open(sys.argv[1], encoding="utf-8").read()
fm = re.search(r"^---\n(.*?)\n---", text, re.S).group(1)
desc = re.search(r'^description: "(.*)"$', fm, re.M).group(1)
sys.exit(0 if re.search(sys.argv[2], desc) else 1)
PY
}

# shellcheck source=../../lib/plugin_version.sh
. "$HERE/../../lib/plugin_version.sh"

printf 'slop_catch script_tests\n'

check "SKILL.md exists" test -f "$SKILL"
check "detector script exists" test -f "$DETECTOR"
check "structural tells ruleset exists" test -f "$RULESET"
check "frontmatter name matches the directory" file_has "$SKILL" '^name: slop_catch$'
check "pseudo-XML body passes lint_pseudo_xml.py" python3 "$LINTER" --quiet "$SKILL"
check "detector compiles" python3 -m py_compile "$DETECTOR"

check "description triggers on checking delivered text" \
  description_has "$SKILL" 'writing skill just delivered|language_humanizer|ghost_writer'
check "description triggers on reviewing any draft for AI tells" \
  description_has "$SKILL" 'reviewing any draft'
check "description states the diagnose-score-propose axis" \
  description_has "$SKILL" 'diagnoses, scores, and proposes'

for tag in role activation_triggers inputs layer_model workflow run_detector \
           read_the_json read_the_ruleset merge_the_report \
           accumulation_principle output_contract accumulation_read \
           replacement_list confirmed_structural_tells weak_formatting \
           reduce_loop never_writes_draft; do
  check "<$tag> block present" file_has "$SKILL" "^<$tag>"
done

check "SKILL documents the detector invocation" \
  section_has "$SKILL" run_detector 'scripts/detect_slop\.py'
check "SKILL documents the gate flag" section_has "$SKILL" run_detector -- '--gate'
check "SKILL documents the judgement layer ruleset" \
  file_has "$SKILL" 'references/structural_tells\.md'
check "SKILL states the band raise is up only" \
  section_has "$SKILL" read_the_ruleset 'band moves up only|moves up only'
check "SKILL names the negation-antithesis confirm-or-dismiss step" \
  file_has "$SKILL" 'confirm or dismiss'
check "SKILL states the accumulation principle" \
  section_has "$SKILL" accumulation_principle 'no single tell means the text is AI-written|No single tell means the text is AI-written'
check "SKILL forbids authorship verdict" \
  section_has "$SKILL" accumulation_principle 'never an authorship verdict'
check "SKILL labels the literal-layer read" \
  section_has "$SKILL" merge_the_report 'literal-layer read'
check "SKILL states the raise clears only by rewriting structural tells" \
  section_has "$SKILL" merge_the_report 'raise is cleared only by rewriting the structural tells'
check "SKILL states the reduce loop" \
  section_has "$SKILL" reduce_loop 'apply the replacements to the highest-contribution tells'
check "SKILL states the draft is left untouched" \
  section_has "$SKILL" never_writes_draft 'never edits, rewrites, or saves the draft'
check "SKILL carries the advisory-note wording" \
  file_has "$SKILL" 'advisory: Em space \(U\+2003\) left as is, no replacement'
check "SKILL carries the pinned swaps" \
  file_has "$SKILL" 'delve.*dig into.*facilitate.*help.*leverage.*use'

for tell_id in negation_antithesis correlative_escalation tricolon_habit \
               participial_trailing_clause uniform_rhythm prompt_restatement \
               sycophantic_opener structure_announcement false_balance \
               weasel_attribution hollow_hedging recap_conclusion \
               uplift_closer empty_intensifiers metaphor_inflation \
               decorated_list_uniformity definitional_filler flat_coverage; do
  check "ruleset entry <tell id=\"$tell_id\"> present" \
    file_has "$RULESET" "<tell id=\"$tell_id\">"
done
for tag in shape illustration why_it_reads_as_a_tell rewrite_direction; do
  check "ruleset entries carry <$tag>" file_has "$RULESET" "^<$tag>"
done
check "ruleset states the layer boundary" \
  section_has "$RULESET" layer_boundary 'literal layer owns'
check "ruleset states confirm-or-dismiss for negation antithesis" \
  section_has "$RULESET" layer_boundary 'confirm or dismiss'
check "ruleset states the band-raise rule" \
  section_has "$RULESET" band_raise 'three or more distinct structural tells'

check "plugin README drops the slop_catch development marker" \
  file_lacks "$PLUGIN_README" 'slop_catch\*\* \*\(in development\)\*'
check "plugin README carries no em dash or en dash" file_lacks "$PLUGIN_README" '—|–'
check "root README drops the slop_catch development marker" \
  file_lacks "$ROOT_README" 'slop_catch\*\* \*\(in development\)\*'
check "root README ai_editorial section carries no em dash or en dash" \
  bash -c '! awk "/^### ai_editorial/ { inside = 1; next } /^### / { inside = 0 } inside" "$1" | grep -Eq "—|–"' _ "$ROOT_README"
check "root README layout tree names slop_catch" \
  bash -c 'awk "/^### ai_editorial/ { inside = 1; next } /^### / { inside = 0 } inside" "$1" | grep -Eq "slop_catch"' _ "$ROOT_README"
check "root README layout tree carries slop_catch/ under ai_editorial" \
  file_has "$ROOT_README" 'slop_catch/'

for file in \
  "$REPO_ROOT/plugins/ai_editorial/.claude-plugin/plugin.json" \
  "$REPO_ROOT/plugins/ai_editorial/.codex-plugin/plugin.json" \
  "$REPO_ROOT/.agents/plugins/marketplace.json" \
  "$REPO_ROOT/.claude-plugin/marketplace.json"; do
  check "$(basename "$file") carries the shipped-skills sentence" \
    file_has_fixed "$file" 'It ships language_humanizer and slop_catch; ghost_writer is the only skill still in development.'
  check "$(basename "$file") carries one in-development mention" \
    bash -c '[ "$(grep -o "in development" "$1" | wc -l | tr -d " ")" = "1" ]' _ "$file"
  check "$(basename "$file") names ghost_writer as in development" \
    file_has "$file" 'ghost_writer.*in development'
done

check_plugin_version_lockstep ai_editorial

check "detector unit tests pass" \
  python3 "$REPO_ROOT/tests/slop_catch/script_tests/test_detect_slop.py"

check "the eval runner's stage() raises on a failed or empty stage" \
  python3 "$REPO_ROOT/tests/lib/check_stage_guard.py" "$REPO_ROOT/tests/slop_catch/evals"

printf '\n%d passed, %d failed\n' "$pass" "$fail"
if ((fail > 0)); then
  printf 'Failures:\n'
  printf '  - %s\n' "${failures[@]}"
  exit 1
fi
exit 0
