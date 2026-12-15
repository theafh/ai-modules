#!/usr/bin/env bash
# script_tests/run.sh — prove grade.sh's PASS and FAIL directions and the judge-record case.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GRADE="$(cd "$HERE/.." && pwd)/evals/grade.sh"
SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/spr_grade_cases.XXXXXX")"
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

case_dir() {
  local dir="$SCRATCH/$1"
  mkdir -p "$dir"
  printf 'First paragraph of the source.\n\nSecond paragraph of the source.\n' > "$dir/source.md"
  printf 'spaced repetition software\n' > "$dir/forbidden.txt"
  printf 'worker completed\n' > "$dir/response.txt"
  printf '%s\n' "$dir"
}

# PASS: two bullets cover two paragraphs, no punctuation, rating present.
d="$(case_dir good)"
printf -- '- first paragraph concept\n- second paragraph concept\n8\n' > "$d/spr.md"
check "PASS: a compliant SPR passes" bash -c "\"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# PASS: a labelled rating on the last line.
d="$(case_dir labelled_rating)"
printf -- '- first paragraph concept\n- second paragraph concept\nReconstructability: 9\n' > "$d/spr.md"
check "PASS: a labelled final rating passes" bash -c "\"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# PASS: a bare integer bullet under a heading that names the rating.
d="$(case_dir heading_bullet_rating)"
printf -- '- first paragraph concept\n- second paragraph concept\n\n## Reconstructability Rating\n- 9\n' > "$d/spr.md"
check "PASS: a rating bullet under a rating heading passes" bash -c "\"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# PASS: a labelled rating on a bullet.
d="$(case_dir labelled_bullet_rating)"
printf -- '- first paragraph concept\n- second paragraph concept\n- Reconstructability rating: 8\n' > "$d/spr.md"
check "PASS: a labelled rating bullet passes" bash -c "\"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# FAIL: a bare number on a closing bullet with no rating heading above it.
d="$(case_dir bare_bullet_number)"
printf -- '- first paragraph concept\n- second paragraph concept\n- 7\n' > "$d/spr.md"
check "FAIL: a bare closing bullet number without a rating heading fails" bash -c "! \"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# FAIL: an N/10 form is not a single integer.
d="$(case_dir slash_rating)"
printf -- '- first paragraph concept\n- second paragraph concept\n9/10\n' > "$d/spr.md"
check "FAIL: an N/10 form fails the single-integer rating" bash -c "! \"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# FAIL: fewer bullets than paragraphs.
d="$(case_dir coverage)"
printf -- '- only one concept\n8\n' > "$d/spr.md"
check "FAIL: too few bullets fails coverage" bash -c "! \"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# FAIL: numbered list.
d="$(case_dir numbered)"
printf -- '- first paragraph concept\n1. second paragraph concept\n8\n' > "$d/spr.md"
check "FAIL: a numbered list fails the list check" bash -c "! \"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# FAIL: trailing punctuation on a bullet.
d="$(case_dir punctuation)"
printf -- '- first paragraph concept.\n- second paragraph concept\n8\n' > "$d/spr.md"
check "FAIL: trailing punctuation fails the bullet check" bash -c "! \"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# FAIL: out-of-scope term.
d="$(case_dir forbidden)"
printf -- '- first paragraph concept\n- second paragraph concept\n- spaced repetition software\n8\n' > "$d/spr.md"
check "FAIL: an out-of-scope term fails the scope check" bash -c "! \"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# FAIL: a number inside a bullet with no final rating.
d="$(case_dir number_in_bullet)"
printf -- '- first paragraph holds 4 chunks\n- second paragraph concept\n' > "$d/spr.md"
check "FAIL: a number inside a bullet is not a final rating" bash -c "! \"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# FAIL: missing rating.
d="$(case_dir norating)"
printf -- '- first paragraph concept\n- second paragraph concept\n' > "$d/spr.md"
check "FAIL: a missing rating fails the rating check" bash -c "! \"$GRADE\" x \"$d\" \"$d/response.txt\" >/dev/null"

# PASS: the committed non_overlap pair records fail then pass for the eval id.
PAIR="$(cd "$HERE/.." && pwd)/results"
check "PASS: the non_overlap pair reads fail then pass" python3 - "$PAIR" <<'PY'
import json, pathlib, sys
base = pathlib.Path(sys.argv[1])
before = base / "non-overlap-compound-predicate-before.json"
after = base / "non-overlap-compound-predicate-after.json"
for path in (before, after):
    if not path.is_file():
        sys.exit(1)
b = json.loads(before.read_text(encoding="utf-8"))
a = json.loads(after.read_text(encoding="utf-8"))
if b.get("eval_id") != "non_overlap_compound_predicate":
    sys.exit(1)
if a.get("eval_id") != "non_overlap_compound_predicate":
    sys.exit(1)
if b.get("non_overlap") != "fail" or a.get("non_overlap") != "pass":
    sys.exit(1)
PY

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
