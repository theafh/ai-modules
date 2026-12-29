#!/usr/bin/env bash
# script_tests/run.sh — prove grade.sh's PASS and FAIL directions.
#
# Each case stages a source document, a summary, and a forbidden-term list,
# runs grade.sh, and asserts the check under test passes or fails.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GRADE="$(cd "$HERE/.." && pwd)/evals/grade.sh"
SKILL="$(cd "$HERE/../../.." && pwd)/plugins/knowledge_management/skills/executive_summary/SKILL.md"
SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/es_grade_cases.XXXXXX")"
trap 'rm -rf "$SCRATCH"' EXIT

pass=0
fail=0
check() {
  local label="$1"; shift
  if "$@"; then
    printf '  ok   %s\n' "$label"
    pass=$((pass + 1))
  else
    printf '  FAIL %s\n' "$label"
    fail=$((fail + 1))
  fi
}

# A 100-word source so ratios are easy to read.
source_words() {
  local dir="$1"
  python3 - "$dir/source.md" <<'PY'
import sys
words = " ".join(["word"] * 100)
open(sys.argv[1], "w", encoding="utf-8").write(words + "\n")
PY
  printf 'fourteen million\n' > "$dir/forbidden.txt"
  printf 'worker completed\n' > "$dir/response.txt"
}

case_dir() {
  local dir="$SCRATCH/$1"
  mkdir -p "$dir"
  source_words "$dir"
  printf '%s\n' "$dir"
}

# 10 of 100 words -> 10%, inside the 8-17% window, with a rating.
good_summary() {
  printf 'The source repeats one word a hundred times. Rating: 8/10.\n'
}

# PASS direction.
d="$(case_dir good)"; good_summary > "$d/summary.md"
check "PASS: a compliant summary passes" bash -c "\"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# FAIL: ratio too long.
d="$(case_dir long)"
python3 - "$d/summary.md" <<'PY'
import sys
open(sys.argv[1], "w", encoding="utf-8").write(" ".join(["extra"] * 40) + " Rating: 7/10.\n")
PY
check "FAIL: an over-long summary fails the ratio check" bash -c "! \"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# PASS: a title heading and a separate self-rating paragraph stay outside the
# body count. 12 body words of 100 pass, although the whole file runs to 24.
d="$(case_dir titled)"
printf '# A Short Informative Title Here\n\nThe source repeats one word a hundred times and adds nothing else.\n\nSelf-rating: 8/10, nothing in the source was dropped.\n' > "$d/summary.md"
check "PASS: title and rating paragraph stay outside the body count" bash -c "\"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# FAIL: an over-long body still fails with a title and rating paragraph.
d="$(case_dir titled_long)"
python3 - "$d/summary.md" <<'PY'
import sys
body = " ".join(["extra"] * 20)
open(sys.argv[1], "w", encoding="utf-8").write(f"# Title\n\n{body}\n\nSelf-rating: 7/10.\n")
PY
check "FAIL: an over-long body fails although title and rating are excluded" bash -c "! \"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# FAIL: bullet markers.
d="$(case_dir bullets)"
{ good_summary; printf -- '- a bullet the contract forbids\n'; } > "$d/summary.md"
check "FAIL: a bullet list fails the prose check" bash -c "! \"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# FAIL: a Unicode bullet marker.
d="$(case_dir unicode_bullet)"
{ good_summary; printf '\xe2\x80\xa2 a bullet the contract forbids\n'; } > "$d/summary.md"
check "FAIL: a Unicode bullet fails the prose check" bash -c "! \"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# FAIL: invented term.
d="$(case_dir invented)"
{ good_summary; printf 'The budget was fourteen million.\n'; } > "$d/summary.md"
check "FAIL: an invented term fails the source-boundary check" bash -c "! \"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# FAIL: no self-rating.
d="$(case_dir norating)"
printf 'The source repeats one word a hundred times and says nothing more at all here.\n' > "$d/summary.md"
check "FAIL: a missing self-rating fails the rating check" bash -c "! \"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# The skill text pins the figure-qualifier rules the harness exercises.
skill_text_check() {
  local tag="$1"
  python3 - "$SKILL" "$tag" <<'PY'
import pathlib, re, sys
text = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")
tag = sys.argv[2]
block = re.search(rf"<{tag}>(.*?)</{tag}>", text, re.S)
if not block:
    sys.exit(f"missing <{tag}> block")
body = " ".join(block.group(1).lower().split())
requirements = {
    "claim_status": [
        ("a bound", r"\bbound\b"),
        ("an estimate or quote marker", r"\bestimate\b.*\bquote\b|\bquote\b.*\bestimate\b"),
        ("the condition the figure holds under", r"\bcondition\b"),
        ("what the figure counts", r"\bwhat the figure counts\b|\bcounts\b"),
        ("the target a figure is measured against", r"\btarget\b"),
        ("purpose assignment only where the source assigns it", r"\bpurpose\b.*\bassign"),
        ("drop the whole figure before its qualifier", r"drop the whole figure before dropping its qualifier"),
    ],
    "polish": [
        ("compare every figure with its source sentence", r"\bfigure\b.*\bsentence\b"),
        ("restore a missing qualifier", r"\brestore\b.*\bqualifier\b"),
        ("check before writing the self-rating", r"only then write the self-rating"),
    ],
}[tag]
missing = [label for label, pattern in requirements if not re.search(pattern, body)]
if missing:
    sys.exit("missing: " + "; ".join(missing))
PY
}
check "PASS: claim_status names every figure qualifier and the drop order" skill_text_check claim_status
check "PASS: polish compares figures with the source before the self-rating" skill_text_check polish

# The shared stage guard must hold for this runner.
if python3 "$HERE/../../lib/check_stage_guard.py" "$HERE/../evals" >/dev/null 2>&1; then
  printf '  ok   stage guard holds\n'
  pass=$((pass + 1))
else
  printf '  FAIL stage guard\n'
  fail=$((fail + 1))
fi

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]]
