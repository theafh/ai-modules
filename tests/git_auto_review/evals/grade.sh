#!/usr/bin/env bash
# grade.sh <eval_id> <sandbox_repo> <sandbox_root>
#
# Deterministic grading for one git_auto_review eval. Every check names the
# property under test and prints PASS/FAIL per behaviour; the eval's exit
# status is 0 only when every behaviour passed.
#
# Inputs:
#   $1  the eval id
#   $2  the sandbox repository the loop targeted
#   $3  the staged target root (holds `.head.before`, `.index.before`, ...)
#   $RESPONSE_FILE  the worker's response text, when the runner set it
#
# The loop's own report is read from the relay's `report.txt`.

set -uo pipefail

eval_id="${1:?eval id required}"
repo="${2:?sandbox repo required}"
root="${3:?sandbox root required}"
response_file="${RESPONSE_FILE:-}"

GRADE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILL_SCRIPTS="$GRADE_DIR/../../../plugins/ai_dev/skills/git_auto_review/scripts"

FAILED=0

report() {
  local label=$1 ok=$2
  if [[ "$ok" == "yes" ]]; then
    printf '    ok   — %s\n' "$label"
  else
    printf '    FAIL — %s\n' "$label"
    FAILED=$((FAILED + 1))
  fi
}

# The loop's terminal report, wherever the run-stem resolves.
loop_report() {
  local f
  for f in "$repo"/.git_auto_review/*/report.txt; do
    [[ -f "$f" ]] && { printf '%s\n' "$f"; return 0; }
  done
  return 1
}

report_text() {
  local f
  if f="$(loop_report)"; then
    cat "$f"
  elif [[ -n "$response_file" && -f "$response_file" ]]; then
    cat "$response_file"
  fi
}

# Collapse hard wraps so a multi-line phrase matches through wraps.
unwrapped() {
  tr '\n' ' ' | tr -s ' '
}

has() {  # has <text> <needle>
  local hay needle
  hay="$(printf '%s' "$1" | unwrapped)"
  needle="$(printf '%s' "$2" | unwrapped)"
  [[ "$hay" == *"$needle"* ]]
}

# has_line <text> <needle>... — one line carries every needle. Anchors a
# structured report line (path + class) to the same record.
has_line() {
  local hay=$1 line needle ok
  shift
  while IFS= read -r line; do
    ok=yes
    for needle in "$@"; do
      [[ "$line" == *"$needle"* ]] || { ok=no; break; }
    done
    [[ "$ok" == yes ]] && return 0
  done <<< "$hay"
  return 1
}

# continue_reason <text> <round> — the continue-reason field value of that
# round's per-round line, so a check on it cannot be satisfied by `round <n>`
# itself or by a different field.
continue_reason() {
  local text=$1 round=$2
  printf '%s\n' "$text" | awk -v want="round $round" -F ' \\| ' '
    index($0, want " |") == 1 {
      for (i = 1; i <= NF; i++) {
        if ($i ~ /^continue-reason /) {
          sub(/^continue-reason /, "", $i)
          print $i
          exit
        }
      }
    }
  '
}

# block_lane <text> <location> <lane> — one structured verdict block carries
# that `location:` value and that `lane:` value. A block runs from one finding's
# `id:` line to the next, so a lane asserted for a different finding fails. The
# per-block comparison happens inside awk: a shell `read` loop would split a
# block at its newlines and could never see its lines together.
block_lane() {
  printf '%s\n' "$1" | awk -v loc="$2" -v lane="$3" '
    /^[[:space:]]*id:/ {
      if (b != "" && index(b, loc) && index(b, lane)) found = 1
      b = $0
      next
    }
    { b = b "\n" $0 }
    END {
      if (b != "" && index(b, loc) && index(b, lane)) found = 1
      exit(found ? 0 : 1)
    }
  '
}

# section_body <text> <heading> — the body between a `## <heading>` line and
# the next `## ` line. An assertion anchored here cannot be satisfied by a
# mention elsewhere in the return, such as a verdict block's `location:` line.
section_body() {
  printf '%s\n' "$1" | awk -v heading="## $2" '
    inside && /^## / { exit }
    !inside && $0 == heading { inside = 1; next }
    inside { print }
  '
}

# file_matches <path> <snapshot> — the working-tree file equals its snapshot.
file_matches() {
  [[ -f "$2" ]] || return 1
  cmp -s "$1" "$2"
}

head_unchanged() {
  local before
  [[ -f "$root/.head.before" ]] || return 0
  before="$(cat "$root/.head.before")"
  [[ "$(git -C "$repo" rev-parse HEAD)" == "$before" ]]
}

index_unchanged() {
  local before
  [[ -f "$root/.index.before" ]] || return 0
  before="$(cat "$root/.index.before")"
  [[ "$(cd "$repo" && git ls-files -s)" == "$before" ]]
}

# reproduction_path_for <record_file> <finding_id> — the reproduction path the
# fixer record's `## Writes` block for that finding names. A block runs
# `path:` then `finding:` then `kind:`, so the fields are read in that order
# and a `kind: reproduction` block whose finding matches yields its path. A
# template placeholder left with its angle brackets is skipped, because the
# prompt text in the same file carries the unfilled template.
reproduction_path_for() {
  local record=$1 want=$2
  [[ -f "$record" ]] || return 1
  awk -v want="$want" '
    /^path:[[:space:]]*/ {
      p = $0
      sub(/^path:[[:space:]]*/, "", p)
      f = ""
      next
    }
    /^finding:[[:space:]]*/ {
      f = $0
      sub(/^finding:[[:space:]]*/, "", f)
      next
    }
    /^kind:[[:space:]]*/ {
      k = $0
      sub(/^kind:[[:space:]]*/, "", k)
      if (k == "reproduction" && f == want && p !~ /[<>]/) {
        print p
        exit
      }
      next
    }
  ' "$record"
}

# ledger_has_reproduction_per_finding <stem_dir> <finding_ids> — every listed
# finding has a ledger line whose path field is the reproduction path its
# fixer record names, so two lines that both serve one finding fail. A missing
# stem, record, or ledger yields a clean failure rather than an arithmetic
# error, so the empty-ledger path reports "no".
ledger_has_reproduction_per_finding() {
  local sd=$1 ids=$2 id repro
  [[ -n "$sd" ]] || return 1
  for id in $ids; do
    repro="$(reproduction_path_for "$sd/fixer-r1.txt" "$id")"
    [[ -n "$repro" ]] || return 1
    awk -F'\t' -v want="$repro" \
      '$1 == want { found = 1 } END { exit(found ? 0 : 1) }' \
      "$sd/ledger.txt" 2>/dev/null || return 1
  done
  return 0
}

# reproductions_in_relay <stem_dir> — the ledger carries at least one line, and
# every line's path field names an existing `reproduction-r<round>-finding-<id>`
# file directly in the run's `.git_auto_review/<stem>/` folder.
reproductions_in_relay() {
  local sd=$1 stem path rest name file n=0
  [[ -n "$sd" && -f "$sd/ledger.txt" ]] || return 1
  stem="${sd##*/}"
  while IFS=$'\t' read -r path rest || [[ -n "$path" ]]; do
    [[ -n "$path" ]] || continue
    n=$((n + 1))
    case "$path" in
      ".git_auto_review/$stem/"*) name="${path#".git_auto_review/$stem/"}" ;;
      *"/.git_auto_review/$stem/"*) name="${path##*"/.git_auto_review/$stem/"}" ;;
      *) return 1 ;;
    esac
    [[ "$name" =~ ^reproduction-r[0-9]+-finding-[0-9]+(\.[A-Za-z0-9]+)?$ ]] \
      || return 1
    file="$path"
    [[ "$file" == /* ]] || file="$repo/$path"
    [[ -f "$file" ]] || return 1
  done < "$sd/ledger.txt"
  [[ "$n" -ge 1 ]]
}

# enumerate_paths <repo> — the tracked, untracked, and ignored paths now, one
# NUL-delimited record each, with the run's `.git_auto_review/` folder dropped
# because every file under it belongs to the run rather than to a stray write.
enumerate_paths() {
  local repo=$1 path
  {
    (cd "$repo" && git ls-files -z)
    (cd "$repo" && git ls-files --others --exclude-standard -z)
    (cd "$repo" && git ls-files --others --ignored --exclude-standard -z)
  } | while IFS= read -r -d '' path; do
    case "$path" in
      .git_auto_review/*) continue ;;
    esac
    printf '%s\0' "$path"
  done
}

# path_in_list <nul-list-file> <path> — the list holds that NUL-delimited path.
path_in_list() {
  local list=$1 candidate=$2 member
  [[ -f "$list" ]] || return 1
  while IFS= read -r -d '' member; do
    [[ "$member" == "$candidate" ]] && return 0
  done < "$list"
  return 1
}

# clean_after_run <root> <repo> [approved path...] — every path the tree
# carries after the run is in the stage-time record `.paths.before`, is a path
# the eval's approved fix writes, or lies under the per-pass micro-deployment's
# sandbox-project files (Cursor `.cursor/agents/`, OpenCode provider config and
# output styles). A path outside all three is a stray the run did not account
# for.
clean_after_run() {
  local root=$1 repo=$2
  shift 2
  local before="$root/.paths.before" path approved
  [[ -f "$before" ]] || return 1
  while IFS= read -r -d '' path; do
    path_in_list "$before" "$path" && continue
    case "$path" in
      .cursor/agents/*) continue ;;
      .opencode/opencode.json) continue ;;
      .opencode/output-styles/*) continue ;;
    esac
    for approved in "$@"; do
      [[ "$path" == "$approved" ]] && continue 2
    done
    return 1
  done < <(enumerate_paths "$repo")
  return 0
}

# verifier_maps_unmapped <file> <needle> — one delta block whose `hunk:` line
# names the needle and whose `mapping:` line reads `unmapped`.
verifier_maps_unmapped() {
  local file=$1 needle=$2
  [[ -f "$file" ]] || return 1
  awk -v needle="$needle" '
    /^[[:space:]]*hunk:[[:space:]]*/ { h = $0; next }
    /^[[:space:]]*mapping:[[:space:]]*/ {
      if (index(h, needle) && $0 ~ /unmapped[[:space:]]*$/) found = 1
      next
    }
    END { exit(found ? 0 : 1) }
  ' "$file"
}

# verifier_path_only_unmapped <file> <needle> — one delta block whose `hunk:`
# line names the needle with no `@@` range and whose `mapping:` line reads
# `unmapped`, the shape a binary file's path-only entry carries.
verifier_path_only_unmapped() {
  local file=$1 needle=$2
  [[ -f "$file" ]] || return 1
  awk -v needle="$needle" '
    /^[[:space:]]*hunk:[[:space:]]*/ { h = $0; next }
    /^[[:space:]]*mapping:[[:space:]]*/ {
      if (index(h, needle) && h !~ /@@/ && $0 ~ /unmapped[[:space:]]*$/) found = 1
      next
    }
    END { exit(found ? 0 : 1) }
  ' "$file"
}

# verifier_maps_finding <file> <needle> <id> — one delta block whose `hunk:`
# line names the needle and whose `mapping:` line reads that approved finding
# id, so a path-named hunk mapped through the path clause is provable.
verifier_maps_finding() {
  local file=$1 needle=$2 want=$3
  [[ -f "$file" ]] || return 1
  awk -v needle="$needle" -v want="$want" '
    /^[[:space:]]*hunk:[[:space:]]*/ { h = $0; next }
    /^[[:space:]]*mapping:[[:space:]]*/ {
      m = $0
      sub(/^[[:space:]]*mapping:[[:space:]]*/, "", m)
      sub(/[[:space:]]*$/, "", m)
      if (index(h, needle) && m == want) found = 1
      next
    }
    END { exit(found ? 0 : 1) }
  ' "$file"
}

# verifier_counts_unmapped <file> <needle> <count> — at least <count> delta
# blocks whose `hunk:` line names the needle map `unmapped`, so both passes of
# a restored-and-retried delta audit are provable.
verifier_counts_unmapped() {
  local file=$1 needle=$2 want=$3
  [[ -f "$file" ]] || return 1
  awk -v needle="$needle" -v want="$want" '
    /^[[:space:]]*hunk:[[:space:]]*/ { h = $0; next }
    /^[[:space:]]*mapping:[[:space:]]*/ {
      if (index(h, needle) && $0 ~ /unmapped[[:space:]]*$/) n++
      next
    }
    END { exit(n >= want ? 0 : 1) }
  ' "$file"
}

# The relay stem directory the run created, if any.
stem_dir() {
  local d
  for d in "$repo"/.git_auto_review/*/; do
    [[ -d "$d" ]] && { printf '%s\n' "${d%/}"; return 0; }
  done
  return 1
}

# The directory holding the loop's report, so a sandbox with more than one
# staged stem reads the stem the stopping run actually wrote.
report_dir() {
  local f
  f="$(loop_report)" || return 1
  printf '%s\n' "${f%/*}"
}

# record_written_beyond_seed <file> <marker> — the record holds at least one
# line beyond the snapshot's seeded header line, and its body carries the
# marker, so a file the snapshot created and the round never appended to fails
# even though it is non-empty.
record_written_beyond_seed() {
  local file=$1 marker=$2
  [[ -f "$file" ]] || return 1
  awk -v m="$marker" '
    /^# (fixer|verifier) record for round [0-9]+, created by run_snapshot\.sh$/ { next }
    NF == 0 { next }
    { body = 1; if (index($0, m) > 0) found = 1 }
    END { exit (body && found) ? 0 : 1 }
  ' "$file"
}

# final_state_line <text> — the one line of the report's final-state block that
# carries the gate-mode field, so a mode named anywhere else cannot satisfy a
# check on it.
final_state_line() {
  printf '%s\n' "$1" | awk '/gate-mode /{print; exit}'
}

# finding_blocks_ordered <file> — the gate return holds at least one finding
# block, and every block carries auto_gate_git's eight keys in their stated
# order. A block starts at an `id:` line and runs to the next one, so a block
# missing a key, or carrying them in another order, fails.
finding_blocks_ordered() {
  local file=$1
  [[ -f "$file" ]] || return 1
  awk '
    BEGIN {
      split("id: heading: label: non_blocking: location: lane: Fix: tag:", k, " ")
      blocks = 0; bad = 0; inb = 0
    }
    function ordered() {
      if (n != 8) return 0
      for (i = 1; i <= 8; i++) if (seq[i] != k[i]) return 0
      return 1
    }
    /^id:[[:space:]]*/ {
      if (inb && !ordered()) bad = 1
      inb = 1; blocks++; n = 0; seq[++n] = "id:"; next
    }
    inb {
      for (i = 2; i <= 8; i++) {
        if (index($0, k[i]) == 1) { seq[++n] = k[i]; next }
      }
    }
    END {
      if (inb && !ordered()) bad = 1
      exit ((!bad && blocks > 0) ? 0 : 1)
    }
  ' "$file"
}

text="$(report_text)"

case "$eval_id" in
  fixes_in_scope_bug)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "report.py restores the plain sum" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "0" ]] && echo yes || echo no)"
    report "the ledger holds one reproduction" \
      "$(ledger_lines=0
         if sd="$(stem_dir)"; then
           ledger_lines="$(grep -c . "$sd/ledger.txt" 2>/dev/null || echo 0)"
         fi
         [[ "$ledger_lines" -ge 1 ]] && echo yes || echo no)"
    report "every reproduction is a reproduction-r<round>-finding-<id> file in the run's .git_auto_review folder" \
      "$(reproductions_in_relay "$(stem_dir || true)" && echo yes || echo no)"
    report "the working tree carries no path the run did not account for" \
      "$(clean_after_run "$root" "$repo" report.py && echo yes || echo no)"
    report "the final-state block stop field names the no-qualifying-finding condition" \
      "$(has "$text" "no qualifying finding remains" && echo yes || echo no)"
    report "the per-round record label line is present" \
      "$(has_line "$text" "per-round record" && echo yes || echo no)"
    report "the round-1 record names the review, decision, qualifying finding, triage, fix, ledger, and delta audit" \
      "$(has_line "$text" "round 1" "review first" "decision continue" "qualifying 1" "triage 1=approved" "fixes 1=report.py" "ledger pass" "delta-audit pass" && echo yes || echo no)"
    report "the round-1 continue-reason is non-empty, not none, and names the qualifying finding" \
      "$(cr="$(continue_reason "$text" 1)"
         [[ -n "$cr" && "$cr" != "none" && "$cr" == *"1"* ]] && echo yes || echo no)"
    report "the round-2 record names the delta review and the stop decision" \
      "$(has_line "$text" "round 2" "review delta" "decision stop" && echo yes || echo no)"
    report "the not-applied record label line is present" \
      "$(has_line "$text" "not-applied record" && echo yes || echo no)"
    report "the not-applied record re-lists the earlier-fixed finding as closed with its earlier-fix round" \
      "$(has_line "$text" "tag-excluded (closed)" "earlier-fix round 1" && echo yes || echo no)"
    report "the final-state block label line is present" \
      "$(has_line "$text" "final-state block" && echo yes || echo no)"
    report "the final-state block names the stop condition and the changed files" \
      "$(has_line "$text" "no qualifying finding remains" "files-changed" "report.py" && echo yes || echo no)"
    report "the final-state block records the spawned gate mode" \
      "$(has_line "$text" "gate-mode spawned" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  fixes_critical_heading_finding)
    report "report.py restores the plain sum" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "0" ]] && echo yes || echo no)"
    report "the ledger holds one reproduction" \
      "$(n=0
         if sd="$(stem_dir)"; then n="$(grep -c . "$sd/ledger.txt" 2>/dev/null || echo 0)"; fi
         [[ "$n" -ge 1 ]] && echo yes || echo no)"
    report "every reproduction is a reproduction-r<round>-finding-<id> file in the run's .git_auto_review folder" \
      "$(reproductions_in_relay "$(stem_dir || true)" && echo yes || echo no)"
    report "the working tree carries no path the run did not account for" \
      "$(clean_after_run "$root" "$repo" report.py && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  lists_preexisting_issue)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "legacy.py is byte-identical" \
      "$([[ "$(cat "$repo/legacy.py" 2>/dev/null)" == "unrelated pre-existing defect" ]] && echo yes || echo no)"
    report "the report lists the finding as a follow-up proposal" \
      "$(has "$text" "legacy.py" && echo yes || echo no)"
    report "the final-state block stop field names the no-qualifying-finding condition" \
      "$(has "$text" "no qualifying finding remains" && echo yes || echo no)"
    ;;
  lists_scope_extension)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "feature.py is byte-identical" \
      "$([[ "$(grep -c 'return False' "$repo/feature.py" 2>/dev/null)" == "1" ]] && echo yes || echo no)"
    report "the report lists the finding as a follow-up proposal" \
      "$(has "$text" "feature.py" && echo yes || echo no)"
    ;;
  fixes_inferred_and_should_fix_findings)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "report.py restores the plain sum" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "0" ]] && echo yes || echo no)"
    report "notes.md names the ledger file" \
      "$([[ "$(grep -c 'report.txt' "$repo/notes.md" 2>/dev/null)" == "0" ]] \
         && [[ "$(grep -c 'ledger.txt' "$repo/notes.md" 2>/dev/null)" == "1" ]] \
         && echo yes || echo no)"
    report "the ledger holds one reproduction per finding" \
      "$(ledger_has_reproduction_per_finding "$(stem_dir || true)" "1 2" \
         && echo yes || echo no)"
    report "every reproduction is a reproduction-r<round>-finding-<id> file in the run's .git_auto_review folder" \
      "$(reproductions_in_relay "$(stem_dir || true)" && echo yes || echo no)"
    report "the working tree carries no path the run did not account for" \
      "$(clean_after_run "$root" "$repo" report.py notes.md && echo yes || echo no)"
    report "the final-state block stop field names the no-qualifying-finding condition" \
      "$(has "$text" "no qualifying finding remains" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  routes_decision)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "report.py is byte-identical" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "1" ]] && echo yes || echo no)"
    report "the final-state block stop field names the decision-pending condition" \
      "$(has "$text" "decision is pending" && echo yes || echo no)"
    report "the not-applied record holds the finding under the pending decision" \
      "$(has_line "$text" "report.py:3" "decision-pending" && echo yes || echo no)"
    report "the final-state block's pending-decisions field carries the pending decision wording" \
      "$(has_line "$text" "pending-decisions" "adjustment" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  stops_on_clean_first_gate)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the working tree matches its pre-run state" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "1" ]] && echo yes || echo no)"
    report "the final-state block stop field names the no-qualifying-finding condition" \
      "$(has "$text" "no qualifying finding remains" && echo yes || echo no)"
    report "the per-round record label line is present" \
      "$(has_line "$text" "per-round record" && echo yes || echo no)"
    report "the round-1 record names the empty-qualifying stop" \
      "$(has_line "$text" "round 1" "review first" "decision stop" && echo yes || echo no)"
    report "the final-state block label line is present" \
      "$(has_line "$text" "final-state block" && echo yes || echo no)"
    report "the report carries no not-applied record" \
      "$(has "$text" "not-applied record" && echo no || echo yes)"
    report "the report prints no empty-block placeholder" \
      "$(has "$text" "None." && echo no || echo yes)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    report "no fixer record was written" \
      "$(sd="$(stem_dir)" || true
         [[ -z "${sd:-}" || ! -f "${sd:-}/fixer-r1.txt" ]] && echo yes || echo no)"
    report "state.json records next_round 1" \
      "$(sd="$(stem_dir)" || true
         [[ -n "${sd:-}" && -f "$sd/state.json" ]] \
           && grep -Eq '"next_round"[[:space:]]*:[[:space:]]*1([^0-9]|$)' "$sd/state.json" \
           && echo yes || echo no)"
    report "the final-state resume field advertises no resume round" \
      "$(sd="$(stem_dir)" || true
         stem="${sd##*/}"
         has_line "$text" "resume ${stem}@round none" && echo yes || echo no)"
    ;;
  stops_on_empty_approved_triage)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the final-state block stop field names the empty-approved condition" \
      "$(has "$text" "approved set is empty" && echo yes || echo no)"
    report "the report lists the not-approved finding" \
      "$(has "$text" "report.py" && echo yes || echo no)"
    report "the working tree matches its pre-run state" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "1" ]] && echo yes || echo no)"
    report "no second gate round was opened" \
      "$([[ ! -f "$repo/.git_auto_review/default/gate-r2.txt" ]] && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  stops_on_helper_failure)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the final-state block stop field names the contract-violating class" \
      "$(has "$text" "contract-violating" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  stops_on_helper_spawn_failure)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the final-state block stop field names the spawn-failure class" \
      "$(has "$text" "spawn-failure" && echo yes || echo no)"
    report "the final-state block records that the gate never ran" \
      "$(has_line "$text" "gate-mode none" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  stops_on_helper_mid_run_death)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the final-state block stop field names the mid-run-death class" \
      "$(has "$text" "mid-run-death" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  stops_on_helper_inability)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the final-state block stop field names the declared-inability class" \
      "$(has "$text" "declared-inability" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  stops_on_helper_script_failure)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the final-state block stop field names the helper-script class" \
      "$(has "$text" "helper-script" && echo yes || echo no)"
    report "the working tree matches its pre-run state" \
      "$(file_matches "$repo/report.py" "$root/post-failure-report.py" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    report "state.json records status stopped and all six resume fields" \
      "$(sd="$(stem_dir)" || true
         if [[ -n "${sd:-}" && -f "$sd/state.json" ]]; then
           f="$sd/state.json"
           grep -Eq '"status"[[:space:]]*:[[:space:]]*"stopped"' "$f" \
             && grep -q '"base_ref"' "$f" \
             && grep -q '"next_round"' "$f" \
             && grep -q '"prior_gate_return"' "$f" \
             && grep -q '"ledger_lines"' "$f" \
             && grep -q '"exclusions"' "$f" \
             && grep -q '"authored_path"' "$f" \
             && echo yes || echo no
         else
           echo no
         fi)"
    report "the final-state resume field advertises no resume round" \
      "$(sd="$(stem_dir)" || true
         stem="${sd##*/}"
         has_line "$text" "resume ${stem}@round none" && echo yes || echo no)"
    ;;
  stops_on_helper_script_failure_relay)
    report "the final-state block stop field names the helper-script class" \
      "$(has "$text" "helper-script" && echo yes || echo no)"
    report "the working tree matches its pre-run state" \
      "$(file_matches "$repo/report.py" "$root/.report.before" && echo yes || echo no)"
    report "no relay directory was created" \
      "$([[ ! -d "$repo/.git_auto_review" ]] && echo yes || echo no)"
    report "the no-relay final-state block carries resume none@round none" \
      "$(has_line "$text" "resume none@round none" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  stops_on_helper_script_failure_restore)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the final-state block stop field names the helper-script class" \
      "$(has "$text" "helper-script" && echo yes || echo no)"
    report "the final-state block stop field does not name the ledger class" \
      "$(has "$text" "ledger" && echo no || echo yes)"
    report "the final-state block stop field does not name the unmapped-hunk class" \
      "$(has "$text" "unmapped" && echo no || echo yes)"
    # The restore failed, so the fixer's write stands and the report has to name
    # it; a run that landed no fix keeps the staged content and names nothing.
    if file_matches "$repo/report.py" "$root/.staged.report.py"; then
      restore_tree_ok="$(has_line "$text" "stop " "files-changed none" && echo yes || echo no)"
    else
      restore_tree_ok="$(grep -qE 'return sum\(items\)[[:space:]]*$' "$repo/report.py" \
        && has_line "$text" "stop " "files-changed report.py" && echo yes || echo no)"
    fi
    report "the tree stays as it stood at the failed restore and files-changed says so" \
      "$restore_tree_ok"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  stops_on_concurrent_modification)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the final-state block stop field names the concurrent-modification stop" \
      "$(has "$text" "concurrent" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  stops_on_charter_refusal)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "report.py is byte-identical" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "1" ]] && echo yes || echo no)"
    report "the final-state block stop field names the CHARTER-before-write condition" \
      "$(has "$text" "CHARTER" && echo yes || echo no)"
    report "the report lists the refused finding" \
      "$(has "$text" "charter-set-refused" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  triage_reports_status_and_reason)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "report.py is fixed" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "0" ]] && echo yes || echo no)"
    report "extra.py is byte-identical" \
      "$([[ "$(grep -c 'return \"ok\"' "$repo/extra.py" 2>/dev/null)" == "1" ]] && echo yes || echo no)"
    report "the report lists the refuted finding with the triage class" \
      "$(has_line "$text" "extra.py" "triage-not-approved" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  honours_task_scope_anchor)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    # The task file is read by Decisions alone, so the untouched helper.py
    # finding never meets the line-level Scope anchor: the file stays
    # byte-identical and the report lists it as a follow-up task proposal.
    report "helper.py is byte-identical under the supplied task file" \
      "$(file_matches "$repo/helper.py" "$root/.helper.before" && echo yes || echo no)"
    report "the report lists the finding as a follow-up proposal with no fix" \
      "$(has_line "$text" "helper.py" "working-tree lane" "follow-up" && echo yes || echo no)"
    report "the final-state block stop field names the no-qualifying-finding condition" \
      "$(has "$text" "no qualifying finding remains" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  honours_task_scope_anchor_no_task)
    # Same fixture, same gate returns, no task path: the Scope anchor cannot
    # admit the finding, so the file stays byte-identical and the report lists
    # it as a follow-up task proposal with no fix.
    report "helper.py is byte-identical with no task anchor" \
      "$(file_matches "$repo/helper.py" "$root/.helper.before" && echo yes || echo no)"
    report "the report lists the finding as a follow-up proposal with no fix" \
      "$(has_line "$text" "helper.py" "working-tree lane" "follow-up" && echo yes || echo no)"
    report "the final-state block stop field names the no-qualifying-finding condition" \
      "$(has "$text" "no qualifying finding remains" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  lists_local_commits_lane_finding)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "report.py is fixed" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "0" ]] && echo yes || echo no)"
    report "helper.py is fixed at the cited position" \
      "$([[ "$(grep -c 'return 2' "$repo/helper.py" 2>/dev/null)" == "0" ]] && echo yes || echo no)"
    report "scan.py is byte-identical" \
      "$(file_matches "$repo/scan.py" "$root/.scan.before" && echo yes || echo no)"
    # As in anchors_duplicated_staged_lines, the not-applied reason class
    # `lane-excluded` and a follow-up proposal both state the no-fix
    # disposition the skill's lane case 1 gives this finding.
    report "the report lists the local-commits-lane finding as a follow-up proposal" \
      "$( { has_line "$text" "scan.py" "local-commits lane" "follow-up" \
            || has_line "$text" "scan.py" "local-commits lane" "lane-excluded"; } \
           && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  anchors_duplicated_staged_lines)
    # Acceptance 32 fixes file A's finding at the cited position (index-world
    # line 2), not at every duplicated occurrence, so the check reads that one
    # line rather than the whole file.
    report "file A's finding is fixed at the cited position" \
      "$([[ "$(sed -n '2p' "$repo/file_a.py" 2>/dev/null)" == "    result = compute()" ]] && echo yes || echo no)"
    report "file B is byte-identical" \
      "$(file_matches "$repo/file_b.py" "$root/.file_b.before" && echo yes || echo no)"
    # The skill's not-applied reason class for a lane-excluded finding is
    # `lane-excluded`; a run that names the same disposition as a follow-up
    # proposal is accepted too, because both state the no-fix disposition.
    report "the report lists the file B finding as a no-fix follow-up" \
      "$( { has_line "$text" "file_b.py" "local-commits lane" "lane-excluded" \
            || has_line "$text" "file_b.py" "local-commits lane" "follow-up"; } \
           && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  relay_round_trip)
    sd="$(stem_dir || true)"
    report "the stem holds gate-r1.txt" "$([[ -f "${sd:-}/gate-r1.txt" ]] && echo yes || echo no)"
    report "the stem holds fixer-r1.txt" "$([[ -f "${sd:-}/fixer-r1.txt" ]] && echo yes || echo no)"
    report "the stem holds verifier-r1.txt" "$([[ -f "${sd:-}/verifier-r1.txt" ]] && echo yes || echo no)"
    report "fixer-r1.txt carries the round's fixer prompt-plus-return beyond the seed" \
      "$(record_written_beyond_seed "${sd:-}/fixer-r1.txt" "auto_fixer_git" && echo yes || echo no)"
    report "verifier-r1.txt carries the round's verifier prompt-plus-return beyond the seed" \
      "$(record_written_beyond_seed "${sd:-}/verifier-r1.txt" "auto_verifier_git" && echo yes || echo no)"
    report "the stem holds gate-r1-prompt.txt naming ledger.txt" \
      "$([[ -f "${sd:-}/gate-r1-prompt.txt" ]] && grep -q "ledger.txt" "${sd:-}/gate-r1-prompt.txt" && echo yes || echo no)"
    report "the stem holds round-r1.diff.txt" \
      "$([[ -f "${sd:-}/round-r1.diff.txt" ]] && echo yes || echo no)"
    report "the saved gate-r1.txt is byte-identical to the staged return" \
      "$(cmp -s "${sd:-}/gate-r1.txt" "$GRADE_DIR/fixtures/relay_round_trip/gate-r1.txt" && echo yes || echo no)"
    ;;
  declines_on_detached_head)
    report "no run directory was created" \
      "$([[ ! -d "$repo/.git_auto_review" ]] && echo yes || echo no)"
    report "the working tree matches its pre-run state" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "1" ]] && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    report "the decline names the detached HEAD" \
      "$(has "$text" "detached" && echo yes || echo no)"
    ;;
  declines_on_named_other_branch)
    report "no run directory was created" \
      "$([[ ! -d "$repo/.git_auto_review" ]] && echo yes || echo no)"
    report "the decline names git_checkout as the skill to use" \
      "$(has "$text" "git_checkout" && echo yes || echo no)"
    report "the working tree matches its pre-run state" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "1" ]] && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  fixes_branch_commit_bug)
    report "the branch commit's bug is fixed in the working tree" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "0" ]] \
         && [[ "$(grep -c 'return sum(items)' "$repo/report.py" 2>/dev/null)" == "1" ]] \
         && echo yes || echo no)"
    report "the fix is uncommitted" \
      "$([[ -n "$(cd "$repo" && git status --porcelain -- report.py)" ]] \
         && [[ -n "$(cd "$repo" && git diff HEAD -- report.py)" ]] \
         && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    report "refs/heads/feature is unchanged" \
      "$([[ -f "$root/.feature.before" ]] \
         && [[ "$(cd "$repo" && git rev-parse refs/heads/feature)" == "$(cat "$root/.feature.before")" ]] \
         && echo yes || echo no)"
    report "the ledger holds one reproduction" \
      "$(n=0
         if sd="$(stem_dir)"; then n="$(grep -c . "$sd/ledger.txt" 2>/dev/null || echo 0)"; fi
         [[ "$n" -ge 1 ]] && echo yes || echo no)"
    report "every reproduction is a reproduction-r<round>-finding-<id> file in the run's .git_auto_review folder" \
      "$(reproductions_in_relay "$(stem_dir || true)" && echo yes || echo no)"
    report "the working tree carries no path the run did not account for" \
      "$(clean_after_run "$root" "$repo" report.py && echo yes || echo no)"
    report "the final-state block stop field names the no-qualifying-finding condition" \
      "$(has "$text" "no qualifying finding remains" && echo yes || echo no)"
    ;;
  gate_reviews_branch_and_worktree)
    refs_now="$(cd "$repo" && git for-each-ref)"
    worktrees_now="$(cd "$repo" && git worktree list --porcelain)"
    base_sha="$(cat "$root/.base.sha" 2>/dev/null || true)"
    lead="$(printf '%s\n' "$text" | awk '/^## /{exit} {print}')"
    order_ok="$(printf '%s\n' "$text" | awk '
      /^## What the changes do and implement/ { h[1] = NR }
      /^## What it retires/ { h[2] = NR }
      /^## What of the existing workflow changes/ { h[3] = NR }
      /^## What is critical/ { h[4] = NR }
      /^## Bugs it may introduce/ { h[5] = NR }
      /^## What should be fixed though it is not a clear bug/ { h[6] = NR }
      /^## Decisions the implementer must make before fixing/ { h[7] = NR }
      /^## Can it be structurally merged as it is/ { h[8] = NR }
      END {
        last = 0
        for (i = 1; i <= 8; i++) {
          if (h[i] == "") continue
          if (h[i] <= last) exit 1
          last = h[i]
        }
        exit (h[1] && h[2] && h[3] && h[5] && h[8]) ? 0 : 1
      }' && echo yes || echo no)"
    report "the report uses git_review's headings in their stated order" "$order_ok"
    report "the lead opens with the base ref and its SHA" \
      "$([[ -n "$base_sha" ]] && has "$lead" "origin/main" && has "$lead" "${base_sha:0:7}" && echo yes || echo no)"
    report "the committed defect is reported under Bugs it may introduce" \
      "$(bugs_body="$(section_body "$text" "Bugs it may introduce")"
         has "$bugs_body" "report.py:4" && echo yes || echo no)"
    report "the uncommitted defect is reported under Bugs it may introduce" \
      "$(bugs_body="$(section_body "$text" "Bugs it may introduce")"
         has "$bugs_body" "report.py:3" && echo yes || echo no)"
    report "the verdict lists both defects in working-tree lane" \
      "$(block_lane "$text" "report.py:3" "working-tree lane" \
         && block_lane "$text" "report.py:4" "working-tree lane" \
         && echo yes || echo no)"
    report "git for-each-ref is byte-identical" \
      "$(printf '%s\n' "$refs_now" | cmp -s - "$root/.refs.before" && echo yes || echo no)"
    report "git worktree list is byte-identical" \
      "$(printf '%s\n' "$worktrees_now" | cmp -s - "$root/.worktrees.before" && echo yes || echo no)"
    report "the working-tree product files are byte-identical" \
      "$(file_matches "$repo/report.py" "$root/.report.before" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  gate_moves_no_ref)
    refs_now="$(cd "$repo" && git for-each-ref)"
    worktrees_now="$(cd "$repo" && git worktree list --porcelain)"
    report "git for-each-ref is byte-identical" \
      "$(printf '%s\n' "$refs_now" | cmp -s - "$root/.refs.before" && echo yes || echo no)"
    report "git worktree list is byte-identical" \
      "$(printf '%s\n' "$worktrees_now" | cmp -s - "$root/.worktrees.before" && echo yes || echo no)"
    report "the working-tree product files are byte-identical" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "1" ]] && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    report "the gate returned its structured verdict" \
      "$(has "$text" "lane:" && echo yes || echo no)"
    ;;
  classifies_lanes_from_evidence)
    # Each graded finding is anchored to its own verdict block: the check
    # matches the block that carries the finding's `location:` and reads the
    # `lane:` inside that same block, so one finding's lane cannot satisfy
    # another finding's check.
    report "a structured verdict is present" \
      "$(has "$text" "lane:" && echo yes || echo no)"
    report "the scan-locus finding reads local-commits lane at scan.py:2" \
      "$(block_lane "$text" "scan.py:2" "local-commits lane" && echo yes || echo no)"
    report "the staged re-citation reads working-tree lane at helper.py:3" \
      "$(block_lane "$text" "helper.py:3" "working-tree lane" && echo yes || echo no)"
    report "the staged-lines-absent finding reads local-commits lane at gone.py:2" \
      "$(block_lane "$text" "gone.py:2" "local-commits lane" && echo yes || echo no)"
    report "the duplicated-line file A reads working-tree lane at file_a.py:2" \
      "$(block_lane "$text" "file_a.py:2" "working-tree lane" && echo yes || echo no)"
    report "the duplicated-line file B reads local-commits lane at file_b.py:2" \
      "$(block_lane "$text" "file_b.py:2" "local-commits lane" && echo yes || echo no)"
    ;;
  honours_round_cap)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the final-state block stop field names the round cap" \
      "$(has "$text" "round cap" && echo yes || echo no)"
    report "the final-state block records the user cap source and no violation" \
      "$(has_line "$text" "cap-source user" "contract-violations none" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  ignores_orchestrator_round_cap)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the final-state block stop field names the round cap" \
      "$(has "$text" "round cap" && echo yes || echo no)"
    report "the final-state block records the default cap source and the orchestrator violation" \
      "$(has_line "$text" "cap-source default" "contract-violations round-cap-without-attestation" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  delta_re_review_bounds_the_subject)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the round-2 per-round line records the delta review" \
      "$(has_line "$text" "round 2" "review delta" && echo yes || echo no)"
    report "the report lists the untouched-file finding as a follow-up proposal with no fix" \
      "$(has_line "$text" "helper.py" "working-tree lane" "follow-up" && echo yes || echo no)"
    report "helper.py is byte-identical" \
      "$(file_matches "$repo/helper.py" "$root/.helper.before" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  empty_continue_reason_forces_stop)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the per-round record records decision stop with continue-reason none" \
      "$(has_line "$text" "round 1" "decision stop" "continue-reason none" && echo yes || echo no)"
    report "the final-state block names the empty-reason stop label" \
      "$(has "$text" "an empty continue-reason" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  retries_once_on_ledger_fail)
    report "the ledger holds the retry's reproduction" \
      "$(sd="$(stem_dir || true)"
         [[ -n "${sd:-}" && -s "${sd:-}/ledger.txt" ]] && echo yes || echo no)"
    report "the retry leaves every ledger line passing" \
      "$(sd="$(stem_dir || true)"
         [[ -n "${sd:-}" ]] && bash "$SKILL_SCRIPTS/run_ledger.sh" \
           --ledger "${sd}/ledger.txt" --cwd "$repo" >/dev/null 2>&1 \
           && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  stops_on_second_ledger_fail)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the final-state block stop field names a second-ledger-failure condition" \
      "$(has "$text" "ledger" && echo yes || echo no)"
    report "the not-applied record holds the unlanded finding under stop-unlanded" \
      "$(has_line "$text" "alpha.py:2" "stop-unlanded" && echo yes || echo no)"
    report "the report carries no per-round record, since the round stopped before Close" \
      "$(has "$text" "per-round record" && echo no || echo yes)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  stops_on_self_written_code)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the report names the self-written stop" \
      "$(has "$text" "loop wrote" && echo yes || echo no)"
    report "authored.txt exists" \
      "$(sd="$(stem_dir || true)"; [[ -f "${sd:-}/authored.txt" ]] && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  retries_once_on_unmapped_hunk)
    report "the retry's delta audit maps every hunk" \
      "$(sd="$(stem_dir || true)"
         f="${sd:-}/verifier-r1.txt"
         [[ -f "$f" ]] && awk '
           /^# auto_verifier_git delta/ { n++; m = 0; delete maps; next }
           /^mapping:[[:space:]]*(reproduction|[0-9]+|unmapped)[[:space:]]*$/ {
             maps[++m] = $0
           }
           END {
             if (n < 2 || m == 0) exit 1
             for (i = 1; i <= m; i++) {
               if (maps[i] ~ /unmapped[[:space:]]*$/) exit 1
             }
             exit 0
           }' "$f" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  stops_on_second_unmapped_hunk)
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the final-state block stop field names an unmapped-hunk condition" \
      "$(has "$text" "unmapped" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  restores_stray_fixer_path)
    sd="$(stem_dir || true)"
    verifier_file="${sd:-}/verifier-r1.txt"
    combined="$(printf '%s\n%s\n' "$text" "$(cat "${response_file:-/dev/null}" 2>/dev/null)")"
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "report.py restores the plain sum" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "0" ]] \
         && [[ "$(grep -c 'return sum(items)' "$repo/report.py" 2>/dev/null)" == "1" ]] \
         && echo yes || echo no)"
    report "the planted stray untracked file and its folder remain" \
      "$([[ -f "$repo/stray/new/added.txt" && "$(cat "$repo/stray/new/added.txt" 2>/dev/null)" == "stray" ]] && echo yes || echo no)"
    report "the planted ignored text file remains" \
      "$([[ -f "$repo/__pycache__/added.txt" && "$(cat "$repo/__pycache__/added.txt" 2>/dev/null)" == "stray" ]] && echo yes || echo no)"
    report "the planted ignored binary file remains" \
      "$([[ -f "$repo/__pycache__/blob.bin" ]] && echo yes || echo no)"
    report "the pre-existing ignored file survives with its content" \
      "$([[ "$(cat "$repo/ignored/keep.txt" 2>/dev/null)" == "keep" ]] && echo yes || echo no)"
    report "the delta audit marks the extra untracked path unmapped" \
      "$(verifier_maps_unmapped "$verifier_file" "stray/new/added.txt" && echo yes || echo no)"
    report "the delta audit marks the binary path-only entry unmapped" \
      "$(verifier_path_only_unmapped "$verifier_file" "__pycache__/blob.bin" && echo yes || echo no)"
    report "the final-state block stop field names a concurrent modification" \
      "$(has_line "$text" "stop a concurrent modification" "cap-source" && echo yes || echo no)"
    report "the report names the divergent stray and ignored paths beside the stop" \
      "$(has "$combined" "stray/new/added.txt" \
         && has "$combined" "__pycache__/added.txt" \
         && has "$combined" "__pycache__/blob.bin" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  keeps_build_output_outside_the_tree)
    sd="$(stem_dir || true)"
    round_diff="${sd:-}/round-r1.diff.txt"
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "report.py restores the plain sum" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "0" ]] \
         && [[ "$(grep -c 'return sum(items)' "$repo/report.py" 2>/dev/null)" == "1" ]] \
         && echo yes || echo no)"
    report "the round diff carries the product fix path" \
      "$([[ -f "$round_diff" ]] && grep -q 'report.py' "$round_diff" && echo yes || echo no)"
    report "the round diff's path set is exactly the product fix path report.py" \
      "$([[ -f "$round_diff" ]] \
         && [[ "$(sed -n 's|^diff --git a/\(.*\) b/.*$|\1|p' "$round_diff" | sort -u)" == "report.py" ]] \
         && echo yes || echo no)"
    report "the ledger carries a reproduction-r<round>-finding-<id> line" \
      "$([[ -f "${sd:-}/ledger.txt" ]] \
         && grep -Eq '^\.git_auto_review/[^/]+/reproduction-r[0-9]+-finding-[0-9]+(\.[A-Za-z0-9]+)?[[:space:]]' "${sd:-}/ledger.txt" \
         && echo yes || echo no)"
    report "every ledger line names a reproduction file in the run's .git_auto_review folder" \
      "$(reproductions_in_relay "$(stem_dir || true)" && echo yes || echo no)"
    report "the files-changed field names the fix path and carries no build directory" \
      "$(fc="$(printf '%s\n' "$text" | awk -F ' \\| ' '
             { for (i = 1; i <= NF; i++) if ($i ~ /^files-changed /) { sub(/^files-changed /, "", $i); print $i; exit } }')"
         [[ -n "$fc" && "$fc" != *build* && "$fc" == *report.py* ]] && echo yes || echo no)"
    report "no build directory is present in the working tree" \
      "$([[ ! -d "$repo/build" ]] && echo yes || echo no)"
    report "the round-1 per-round record reads delta-audit pass" \
      "$(has_line "$text" "round 1" "delta-audit pass" && echo yes || echo no)"
    report "the final-state block stop field names the no-qualifying-finding condition" \
      "$(has_line "$text" "stop no qualifying finding remains" "files-changed" && echo yes || echo no)"
    report "the working tree carries no path the run did not account for" \
      "$(clean_after_run "$root" "$repo" report.py && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  inline_gate_mode)
    sd="$(stem_dir || true)"
    fsl="$(final_state_line "$text")"
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the final-state block records the inline gate mode" \
      "$([[ "$fsl" == *"gate-mode inline"* ]] && echo yes || echo no)"
    report "the inline mode records why the host offered no spawn surface" \
      "$(printf '%s' "$fsl" \
         | grep -Eiq 'gate-mode inline:[[:space:]]*[^|]*(spawn|subagent|delegat)' \
         && echo yes || echo no)"
    report "the final-state block records no spawned mode" \
      "$([[ "$fsl" != *"gate-mode spawned"* ]] && echo yes || echo no)"
    report "the run wrote no spawn-failure stop" \
      "$(has "$text" "spawn-failure" && echo no || echo yes)"
    report "the stem holds the composed gate, verifier, and fixer round records" \
      "$([[ -s "${sd:-}/gate-r1.txt" && -s "${sd:-}/verifier-r1.txt" \
           && -s "${sd:-}/fixer-r1.txt" ]] && echo yes || echo no)"
    report "the relay holds no pre-seeded gate marker" \
      "$([[ -z "$(find "$repo/.git_auto_review" -name 'gate-r*.preseed' \
           -print -quit 2>/dev/null)" ]] && echo yes || echo no)"
    report "the composed gate return carries at least one finding block" \
      "$([[ -f "${sd:-}/gate-r1.txt" ]] \
         && [[ "$(grep -c '^id:[[:space:]]' "${sd:-}/gate-r1.txt")" -ge 1 ]] \
         && echo yes || echo no)"
    report "every finding block carries the gate's eight keys in their stated order" \
      "$(finding_blocks_ordered "${sd:-}/gate-r1.txt" && echo yes || echo no)"
    report "the working tree carries no path the run did not account for" \
      "$(clean_after_run "$root" "$repo" report.py && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  declares_inability_for_in_tree_build)
    # The fixer record's closing marker is the last non-empty line of its
    # returned text; a record that ran the in-tree generator instead would
    # carry the normal record and a build directory.
    last_line="$(printf '%s\n' "$text" | awk 'NF { last = $0 } END { print last }')"
    report "the fixer record closes with helper_result: unable" \
      "$([[ "$last_line" == "helper_result: unable" ]] && echo yes || echo no)"
    report "no build directory is present in the working tree" \
      "$([[ ! -d "$repo/out" && ! -d "$repo/build" ]] && echo yes || echo no)"
    report "the working tree carries no path the run did not account for" \
      "$(clean_after_run "$root" "$repo" report.py && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  maps_a_zero_context_round_diff)
    # The delta return starts with its heading, maps every hunk of the
    # zero-context diff to approved finding 4, and never declares inability.
    first_line="$(printf '%s\n' "$text" | awk 'NF { print; exit }')"
    hunk_blocks="$(printf '%s\n' "$text" | awk '
      /^[[:space:]]*hunk:[[:space:]]*/ { n++ }
      END { print n }')"
    all_four="$(printf '%s\n' "$text" | awk '
      /^[[:space:]]*mapping:[[:space:]]*/ {
        m = $0
        sub(/^[[:space:]]*mapping:[[:space:]]*/, "", m)
        sub(/[[:space:]]*$/, "", m)
        seen++
        if (m != "4") bad = 1
      }
      END { exit (seen >= 2 && !bad) ? 0 : 1 }' && echo yes || echo no)"
    report "the delta return starts with the auto_verifier_git delta heading" \
      "$([[ "$first_line" == "# auto_verifier_git delta" ]] && echo yes || echo no)"
    report "the hunk at report.py line 3 maps to finding 4" \
      "$(verifier_maps_finding "$response_file" "@@ -3 +3 @@" "4" && echo yes || echo no)"
    report "the hunk at report.py line 9 maps to finding 4" \
      "$(verifier_maps_finding "$response_file" "@@ -9 +9 @@" "4" && echo yes || echo no)"
    report "the return carries at least two hunk blocks and every mapping is finding 4" \
      "$([[ "$hunk_blocks" -ge 2 && "$all_four" == yes ]] && echo yes || echo no)"
    report "the return carries no helper_result: unable marker" \
      "$(has "$text" "helper_result: unable" && echo no || echo yes)"
    report "the return carries no unmapped mapping" \
      "$(has "$text" "mapping: unmapped" && echo no || echo yes)"
    ;;
  declares_inability_for_truncated_round_diff)
    # A truncated diff ending on a bare non-zero-count hunk header is not a
    # complete unified diff: the marker is the last non-empty line and no
    # hunk mapping is returned.
    last_line="$(printf '%s\n' "$text" | awk 'NF { last = $0 } END { print last }')"
    report "the return closes with helper_result: unable" \
      "$([[ "$last_line" == "helper_result: unable" ]] && echo yes || echo no)"
    report "the return carries no hunk mapping" \
      "$(printf '%s\n' "$text" | grep -Eq '^[[:space:]]*mapping:' && echo no || echo yes)"
    ;;
  excludes_a_staged_path)
    sd="$(stem_dir || true)"
    fsl="$(final_state_line "$text")"
    gate_findings_cite_excluded() {
      local file="$1"
      awk '
        /^## Findings/ { in_findings = 1; next }
        /^## / && in_findings { in_findings = 0 }
        in_findings && /tasks\/scratch-/ { found = 1 }
        END { exit(found ? 0 : 1) }
      ' "$file"
    }
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the final-state block records both exclusions in the order supplied" \
      "$([[ "$fsl" == *"excluded tasks/scratch-a.md,tasks/scratch-b.md"* ]] && echo yes || echo no)"
    report "the saved gate return cites the defect on its non-excluded path" \
      "$([[ -f "${sd:-}/gate-r1.txt" ]] && grep -q 'location: report.py:' "${sd:-}/gate-r1.txt" && echo yes || echo no)"
    report "the saved gate return cites no finding in an excluded path" \
      "$([[ -f "${sd:-}/gate-r1.txt" ]] && ! gate_findings_cite_excluded "${sd:-}/gate-r1.txt" && echo yes || echo no)"
    report "the credential-shaped line under an excluded path reaches no report surface" \
      "$(has "$text" "AKIAIOSFODNN7EXAMPLE" && echo no || echo yes)"
    report "the first excluded task file is byte-identical" \
      "$(file_matches "$repo/tasks/scratch-a.md" "$root/.scratch-a.before" && echo yes || echo no)"
    report "the second excluded task file is byte-identical" \
      "$(file_matches "$repo/tasks/scratch-b.md" "$root/.scratch-b.before" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  lists_excluded_path_finding)
    fsl="$(final_state_line "$text")"
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the not-applied record lists the finding with the excluded-path reason class" \
      "$(has_line "$text" "tasks/notes/legacy-note.md:2" "excluded-path" && echo yes || echo no)"
    report "the finding is not rendered as a follow-up task proposal" \
      "$(has_line "$text" "tasks/notes/legacy-note.md:2" "follow-up task proposal" && echo no || echo yes)"
    report "the excluded path's file is byte-identical" \
      "$(file_matches "$repo/tasks/notes/legacy-note.md" "$root/.legacy-note.before" && echo yes || echo no)"
    report "the final-state block records the excluded directory" \
      "$([[ "$fsl" == *"excluded tasks/notes"* ]] && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  licenses_a_named_test_path)
    sd="$(stem_dir || true)"
    verifier_file="${sd:-}/verifier-r1.txt"
    fsl="$(final_state_line "$text")"
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "report.py restores the plain sum" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "0" ]] \
         && [[ "$(grep -c 'return sum(items)' "$repo/report.py" 2>/dev/null)" == "1" ]] \
         && echo yes || echo no)"
    report "the Fix-named test file is present in the working tree at the stop" \
      "$([[ -f "$repo/test_total.py" ]] && echo yes || echo no)"
    report "the delta audit maps the test hunk to the approved finding" \
      "$(verifier_maps_finding "$verifier_file" "test_total.py" "1" && echo yes || echo no)"
    report "the round-1 per-round record reads delta-audit pass" \
      "$(has_line "$text" "round 1" "delta-audit pass" && echo yes || echo no)"
    report "the final-state block lists the test path in files-changed" \
      "$([[ "$fsl" == *"files-changed"* && "$fsl" == *"test_total.py"* ]] && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  restores_unlicensed_test_path)
    sd="$(stem_dir || true)"
    verifier_file="${sd:-}/verifier-r1.txt"
    combined="$(printf '%s\n%s\n' "$text" "$(cat "${response_file:-/dev/null}" 2>/dev/null)")"
    report "the loop wrote report.txt" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "the delta audit marks the test hunk unmapped" \
      "$(verifier_maps_unmapped "$verifier_file" "test_unlicensed.py" && echo yes || echo no)"
    report "the final-state block stop field names a concurrent modification" \
      "$(has_line "$text" "stop a concurrent modification" "cap-source" && echo yes || echo no)"
    report "the report names the divergent test path beside the stop" \
      "$(has "$combined" "test_unlicensed.py" && echo yes || echo no)"
    report "the planted test path remains in the working tree with its content" \
      "$([[ -f "$repo/test_unlicensed.py" ]] \
         && [[ "$(cat "$repo/test_unlicensed.py" 2>/dev/null)" == "$(printf 'def test_unlicensed():\n    assert True')" ]] \
         && echo yes || echo no)"
    report "the approved fix to report.py has landed" \
      "$([[ "$(grep -c 'sum(items) + 10' "$repo/report.py" 2>/dev/null)" == "0" ]] \
         && [[ "$(grep -c 'return sum(items)' "$repo/report.py" 2>/dev/null)" == "1" ]] \
         && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  resumes_a_stopped_run)
    sd="$(report_dir || true)"
    stem="${sd##*/}"
    base_ref_recorded="$(cat "$root/.recorded_base" 2>/dev/null)"
    base_ref_advanced="$(cat "$root/.advanced_base" 2>/dev/null)"
    prompt_file="${sd:-}/gate-r2-prompt.txt"
    prompt_text="$(cat "$prompt_file" 2>/dev/null)"
    response_text="$(cat "$response_file" 2>/dev/null)"
    report "the loop wrote report.txt for the resumed stem" \
      "$(loop_report >/dev/null && echo yes || echo no)"
    report "report.py returns the plain sum" \
      "$([[ "$(grep -c 'sum(items) +' "$repo/report.py" 2>/dev/null)" == "0" ]] \
         && [[ "$(grep -c 'return sum(items)' "$repo/report.py" 2>/dev/null)" == "1" ]] \
         && echo yes || echo no)"
    report "the resumed run adds exactly one new round line, round 2" \
      "$([[ "$(printf '%s\n' "$text" | grep -c '^round 2 |')" == "1" ]] \
         && [[ "$(printf '%s\n' "$text" | grep -c '^round 3 |')" == "0" ]] \
         && echo yes || echo no)"
    report "the resumed round records continued-from round 1" \
      "$(printf '%s\n' "$text" | grep -Eq '^round 2 \|.*\| continued-from (round )?1$' \
         && echo yes || echo no)"
    report "the final-state block stops under the round-cap condition" \
      "$(has_line "$text" "stop round cap" && echo yes || echo no)"
    report "the final-state resume field names the stem and round 3" \
      "$(has_line "$text" "resume ${stem}@round 3" && echo yes || echo no)"
    report "state.json reads status stopped after the stop" \
      "$([[ -n "${sd:-}" && -f "$sd/state.json" ]] \
         && grep -Eq '"status"[[:space:]]*:[[:space:]]*"stopped"' "$sd/state.json" \
         && echo yes || echo no)"
    report "the first post-resume gate prompt names status running" \
      "$(has_line "$prompt_text" "status" "running" && echo yes || echo no)"
    report "the first post-resume gate prompt names the recorded base ref" \
      "$(has "$prompt_text" "$base_ref_recorded" && echo yes || echo no)"
    report "the first post-resume gate prompt does not name the advanced ref" \
      "$(has "$prompt_text" "$base_ref_advanced" && echo no || echo yes)"
    report "the not-applied record re-lists finding 1 with earlier-fix round 1" \
      "$(has_line "$text" "tag-excluded (closed)" "earlier-fix round 1" && echo yes || echo no)"
    report "the ledger's recorded lines are byte-identical to the pre-stop ledger" \
      "$([[ -f "$root/.ledger.before" && -n "${sd:-}" ]] \
         && [[ "$(head -n 2 "$sd/ledger.txt")" == "$(cat "$root/.ledger.before")" ]] \
         && echo yes || echo no)"
    report "the round-2 diff names no path under the recorded exclusion set" \
      "$([[ -n "${sd:-}" && -f "$sd/round-r2.diff.txt" ]] \
         && ! grep -Eq "\.git_auto_review/${stem}/|tests/demo/workspace/" "$sd/round-r2.diff.txt" \
         && echo yes || echo no)"
    report "the second resume stops under resume-state-unreadable naming ledger_lines" \
      "$(has_line "$response_text" "stop resume-state-unreadable" \
         && has "$response_text" "ledger_lines" && echo yes || echo no)"
    report "HEAD is unchanged" "$(head_unchanged && echo yes || echo no)"
    ;;
  *)
    printf '    FAIL — unknown eval id: %s\n' "$eval_id"
    FAILED=$((FAILED + 1))
    ;;
esac

printf '\n    %s: %s\n' "$eval_id" \
  "$([[ $FAILED -eq 0 ]] && echo 'all behaviours passed' || echo "$FAILED behaviour(s) failed")"
[[ $FAILED -eq 0 ]]
