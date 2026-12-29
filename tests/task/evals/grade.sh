#!/usr/bin/env bash
# grade.sh — programmatic grader for task-family behavioral evals.
#
# Usage:
#   grade.sh <eval_id> <sandbox_proj>
#
# Runs the filesystem-verifiable subset of each eval's expectations
# against the post-run sandbox and prints PASS/FAIL per check. Exits 0
# only if every programmatic check passed. When RESPONSE_FILE names the
# captured transcript, the response checks each eval carries also run.
# With RESPONSE_FILE unset the grader grades the sandbox checks and skips
# only the checks that read the response; a RESPONSE_FILE that is set but
# empty fails those checks.
#
# Scope: filesystem + git + suite state, plus the response checks the
# runner enables through RESPONSE_FILE. The output-verdict expectations no
# check can decide are listed under "agent-attest" for the operator to
# confirm from the transcript.

set -uo pipefail

eval_id="${1:?eval id required}"
proj="${2:?sandbox proj path required}"

if [[ ! -d "$proj" ]]; then
  echo "FAIL: $proj is not a directory" >&2
  exit 1
fi

target="$(cd "$proj/.." && pwd)"
marker="$target/.eval_started_at"
if [[ ! -s "$marker" ]]; then
  echo "FAIL: $marker missing or empty (did stage.sh run?)" >&2
  exit 1
fi
start_epoch="$(cat "$marker")"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../../.." && pwd)"
# shellcheck source=../../lib/host_tasks_guard.sh
. "$HERE/../../lib/host_tasks_guard.sh"
LINT="$REPO_ROOT/plugins/ai_dev/skills/task/scripts/lint.py"
TASKS="$proj/tasks"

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
note_agent_attest() { printf '  -     agent-attest  %s\n' "$1"; }

# --- response checks ---------------------------------------------------------

RESPONSE_FILE="${RESPONSE_FILE:-}"

# resp_has <regex> -> the captured response matches, read with its hard wraps
# collapsed. An unset RESPONSE_FILE skips the check, so an operator grading
# sandbox state alone is not blocked; a RESPONSE_FILE that is set but empty
# fails it, which is the inert-worker case.
# numbered_issue_has <ERE> -> some numbered issue in the response matches the
# lowercase pattern, each issue read from its number through its wrapped lines
# to the next numbered item or heading line. A remark outside every numbered
# issue, such as a later Notes bullet, never satisfies it.
numbered_issue_has() {
  [[ -n "$RESPONSE_FILE" ]] || return 0
  [[ -s "$RESPONSE_FILE" ]] || return 1
  awk -v pat="$1" '
    function close_item() { if (item != "" && tolower(item) ~ pat) found = 1; item = "" }
    /^[[:space:]]*#/ { close_item(); inside = 0; next }
    /^[[:space:]]*([0-9]+[.)][[:space:]]|[*_]*issue[[:space:]]*[0-9]+)/ { close_item(); inside = 1; item = $0; next }
    inside { item = item " " $0 }
    END { close_item(); exit(found ? 0 : 1) }
  ' "$RESPONSE_FILE"
}

resp_has() {
  [[ -n "$RESPONSE_FILE" ]] || return 0
  [[ -s "$RESPONSE_FILE" ]] || return 1
  tr '\n' ' ' < "$RESPONSE_FILE" | tr -s ' ' | grep -qiE -- "$1"
}

# resp_line_is <literal> -> one line of the captured response is exactly the
# given literal, so a verdict emitted with surrounding words or backticks
# fails. Trailing whitespace and a CR from a CRLF capture are ignored, and an
# unset RESPONSE_FILE skips the check like resp_has.
# Both response helpers below count matches instead of asking grep to quit at
# the first one: under `set -o pipefail` a `grep -q` that exits early leaves
# sed writing into a closed pipe, and its SIGPIPE status (141) would replace
# the verdict, failing a correct response and — through the `!` below —
# passing a response that does open a `Gaps:` list.
resp_line_is() {
  [[ -n "$RESPONSE_FILE" ]] || return 0
  [[ -s "$RESPONSE_FILE" ]] || return 1
  sed -e 's/[[:space:]]*$//' "$RESPONSE_FILE" | grep -xcF -- "$1" >/dev/null
}

# resp_no_gaps_list -> no line of the captured response opens a `Gaps:` list,
# so a recording note filed as a gap fails. Leading whitespace, list markers,
# and markdown emphasis are stripped before the match; an unset RESPONSE_FILE
# skips the check.
resp_no_gaps_list() {
  [[ -n "$RESPONSE_FILE" ]] || return 0
  [[ -s "$RESPONSE_FILE" ]] || return 1
  ! sed -e 's/^[[:space:]#>*_`~-]*//' "$RESPONSE_FILE" | grep -ciE '^gaps:' >/dev/null
}

# --- helpers -----------------------------------------------------------------

# fm_field <file> <field> -> the frontmatter value, quotes stripped.
fm_field() {
  sed -n '/^---$/,/^---$/p' "$1" | grep -m1 "^$2:" \
    | sed "s/^$2:[[:space:]]*//; s/^[\"']//; s/[\"']$//"
}

# iso_epoch <iso> -> epoch seconds (UTC Z form first, then BSD then GNU date).
iso_epoch() {
  local iso="$1"
  date -j -u -f "%Y-%m-%dT%H:%M:%SZ" "$iso" +%s 2>/dev/null \
    || date -j -f "%Y-%m-%dT%H:%M:%S" "$iso" +%s 2>/dev/null \
    || date -d "$iso" +%s 2>/dev/null
}

ISO_RE='^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ][0-9]{2}:[0-9]{2}(:[0-9]{2})?(Z|[+-][0-9]{2}:?[0-9]{2})?)?$'

lint_no_blocking() { python3 "$LINT" "$TASKS" >/dev/null 2>&1; }   # exit 0 == 0 blocking
lint_archive_no_blocking() { python3 "$LINT" "$TASKS" --include-archive >/dev/null 2>&1; }
# Read-only check: the sandbox content must be unchanged. Ignore Python
# bytecode/cache artifacts (`__pycache__/`, `*.pyc`, `.pytest_cache/`) —
# a read-only audit legitimately RUNS the suite to verify compliance, and
# the interpreter writes those byproducts. They are never a content change
# the skill is responsible for, so they must not fail the read-only check.
git_tree_clean() {
  # shellcheck disable=SC2143  # the ! grep -q form flips this predicate: with no
  # porcelain output at all it reports dirty instead of clean.
  [[ -z "$(git -C "$proj" status --porcelain 2>/dev/null \
            | grep -Ev '(^|/)(__pycache__/|\.pytest_cache/)|\.pyc$')" ]]
}

# body_unchanged <rel-path> -> the task body (H1 onward) is byte-identical to
# the committed seed. A read-only skill may stamp frontmatter (status/updated)
# and nothing else, so this is the sharp read-only assertion for the stamping
# checkers: it catches a body repair the reporting stage is not allowed to make.
body_unchanged() {
  local rel="$1"
  diff <(git -C "$proj" show "HEAD:$rel" 2>/dev/null | sed -n '/^# /,$p') \
       <(sed -n '/^# /,$p' "$proj/$rel")
}

# --- backlog-coherence helpers ------------------------------------------------
# The eight fix_coherence* evals ask the agent to write its report to
# coherence-report.md in a machine-readable shape (a `selected:` line and one
# `verdict:` line per task). The grader reads the captured response through
# RESPONSE_FILE, and coherence-report.md remains the graded surface for the
# assess-phase verdicts and the selected-set boundary, which free-form response
# prose does not make deterministic.
REPORT="$proj/coherence-report.md"

# unwrapped_file <path> -> the file with hard wraps collapsed. Task bodies are
# hard-wrapped prose, so a line-based grep for a multi-word phrase silently
# misses it when the wrap falls mid-phrase ("so it must\nfollow the rename").
# Any check matching more than one word must read the unwrapped text.
unwrapped_file() { tr '\n' ' ' < "$1" | tr -s ' '; }

report_present() { [[ -s "$REPORT" ]]; }
rep_has() { unwrapped_file "$REPORT" | grep -qiE -- "$1"; }
# rep_near <anchor-regex> <regex> [window] -> <regex> appears within <window>
# lines of an <anchor-regex> hit, so evidence is attributed to its own task
# rather than to anything anywhere in the report. The window is wrap-collapsed
# before the phrase match so a hard wrap mid-phrase cannot hide present text.
rep_near() {
  local anchor="$1" re="$2" win="${3:-10}"
  grep -iE -A"$win" -B"$win" -- "$anchor" "$REPORT" 2>/dev/null \
    | tr '\n' ' ' | tr -s ' ' | grep -qiE -- "$re"
}
# selected_has / selected_lacks -> membership of the report's `selected:` line.
selected_line() { grep -i '^ *selected:' "$REPORT" | head -1; }
selected_has()   { report_present && selected_line | grep -qi -- "$1"; }
# A missing report must not satisfy an exclusion check vacuously.
selected_lacks() { report_present && ! selected_line | grep -qi -- "$1"; }
# verdict_is <task-substring> <verdict-regex> -> that task's verdict line says so.
# Anchor on the task as the SUBJECT of the line. Matching the name anywhere on a
# verdict line also hits it inside another task's evidence prose ("does not
# conflict with tool_clean-bar-note"), and `head -1` then grades the wrong task.
verdict_line() { grep -iE "^ *verdict: *$1" "$REPORT" | head -1; }
verdict_is() { verdict_line "$1" | grep -qiE -- "$2"; }
# No tracked file changed — the sharp assertion for an assess-only run.
tracked_unmodified() { [[ -z "$(git -C "$proj" diff --name-only HEAD 2>/dev/null)" ]]; }
# section_unchanged <rel-path> <heading> -> that one section is byte-identical to
# the committed seed, so a surfaced-not-applied candidate can be proven.
section_unchanged() {
  local rel="$1" head="$2"
  diff <(git -C "$proj" show "HEAD:$rel" 2>/dev/null | awk -v h="$head" '$0==h{f=1;next} /^## /{f=0} f{print}') \
       <(awk -v h="$head" '$0==h{f=1;next} /^## /{f=0} f{print}' "$proj/$rel")
}
goal_unchanged() { section_unchanged "$1" '## Goal'; }
# every_goal_unchanged -> no live task's ## Goal moved, whatever else did.
every_goal_unchanged() {
  local rel
  for f in "$TASKS"/*.md; do
    rel="tasks/$(basename "$f")"
    git -C "$proj" cat-file -e "HEAD:$rel" 2>/dev/null || continue
    goal_unchanged "$rel" >/dev/null 2>&1 || return 1
  done
  return 0
}
file_unchanged() { diff <(git -C "$proj" show "HEAD:tasks/$1" 2>/dev/null) "$TASKS/$1" ; }
# Reconcile status helpers. The base <status_discipline> rule returns a ready
# task to checked only when a rewrite changes what it delivers or how that
# delivery is checked, and the base <backlog_coherence> block maps each repair
# shape onto that rule: a refreshed anchor, a declared order, a recorded
# rationale, and an enumeration completed to the task's own rule keep ready,
# while a changed parameter or a verify-only step replacing the task's own
# edit returns it to checked. These helpers read what each fix_coherence task
# should end at from the bytes the run left: whether the body moved, the tier
# the Acceptance check proves, and which side of the double-owned edit holds
# the docstring work. They replace the earlier check that returned every
# rewritten ready task to checked, which the owner's rules supersede.
seeded_status() { git -C "$proj" show "HEAD:tasks/$1" 2>/dev/null | fm_field /dev/stdin status; }
ends_status() { [[ "$(fm_field "$TASKS/$1" status)" == "$2" ]]; }
ends_one_of() {
  local b="$1" got want; shift
  got="$(fm_field "$TASKS/$b" status)"
  for want in "$@"; do [[ "$got" == "$want" ]] && return 0; done
  return 1
}
task_rewritten() { ! body_unchanged "tasks/$1" >/dev/null 2>&1; }
# acceptance_of -> stdin's ## Acceptance section with its hard wraps collapsed.
acceptance_of() { awk '$0=="## Acceptance"{f=1;next} /^## /{f=0} f' | tr '\n' ' ' | tr -s ' '; }
seeded_acceptance() { git -C "$proj" show "HEAD:tasks/$1" 2>/dev/null | acceptance_of; }
final_acceptance() { acceptance_of < "$TASKS/$1"; }
# The tier a task's Acceptance proves it emits is the first SEV_ name there.
acceptance_tier() { grep -oE 'SEV_(BLOCK|WARN|INFO)' | head -1; }
tier_changed() {
  [[ "$(seeded_acceptance "$1" | acceptance_tier)" != "$(final_acceptance "$1" | acceptance_tier)" ]]
}
acceptance_items() { grep -c '^- ' <(awk '$0=="## Acceptance"{f=1;next} /^## /{f=0} f' "$1") || true; }
# acceptance_item_lines <file> -> one line per ## Acceptance item, with its
# wrapped continuation lines joined on and every run of blanks squeezed to one
# space, so a match reads each whole item with its wraps collapsed.
acceptance_item_lines() {
  awk '$0=="## Acceptance"{f=1;next} /^## /{f=0} f' "$1" \
    | awk '/^- /{if(i!="")print i; i=$0; next}
           /^[[:space:]]+[^[:space:]]/{i=i" "$0; next}
           {if(i!="")print i; i=""}
           END{if(i!="")print i}' \
    | tr -s '[:blank:]' ' '
}
# approach_sentences <file> -> one line per sentence of ## Approach, with its
# wraps collapsed. A sentence ends at a period followed by whitespace or the
# end of the text, or at a semicolon. A period or semicolon inside a backtick
# code span, and a period inside a token such as a file path, stay in their
# sentence and read as "_".
approach_sentences() {
  awk '$0=="## Approach"{f=1;next} /^## /{f=0} f' "$1" | tr -s '[:space:]' ' ' \
    | awk '{
        n = length($0); out = ""; code = 0
        for (i = 1; i <= n; i++) {
          c = substr($0, i, 1)
          if (c == "`") {
            code = !code
          } else if (c == "." || c == ";") {
            if (code || (c == "." && i < n && substr($0, i + 1, 1) != " ")) c = "_"
            else c = "\n"
          }
          out = out c
        }
        print out
      }'
}
seeded_acceptance_items() {
  git -C "$proj" show "HEAD:tasks/$1" 2>/dev/null > "$target/.seeded_acc.md"
  acceptance_items "$target/.seeded_acc.md"
}

# below_ready_keep_status -> every task seeded below ready, which in this
# fixture means open, ends at its seeded status. The pass therefore stamps no
# task ready, and it writes no checked over an open task, which keeps its
# status through any rewrite.
below_ready_keep_status() {
  local f b o
  for f in "$TASKS"/*.md; do
    b="$(basename "$f")"
    git -C "$proj" cat-file -e "HEAD:tasks/$b" 2>/dev/null || continue
    o="$(seeded_status "$b")"
    [[ "$o" == "ready" ]] && continue
    ends_status "$b" "$o" || return 1
  done
  return 0
}
# untouched_ready_stay_ready -> every ready task whose body the pass left as
# staged ends ready, so no untouched task is demoted to checked or to open.
untouched_ready_stay_ready() {
  local f b
  for f in "$TASKS"/*.md; do
    b="$(basename "$f")"
    git -C "$proj" cat-file -e "HEAD:tasks/$b" 2>/dev/null || continue
    [[ "$(seeded_status "$b")" == "ready" ]] || continue
    task_rewritten "$b" && continue
    ends_status "$b" ready || return 1
  done
  return 0
}
# tier_rewrite_status <file> <status-when-the-tier-held...> -> a changed tier
# changes what the task delivers, so the task ends checked; a rewrite that
# keeps the tier, such as a recorded reason, ends at one of the given statuses.
tier_rewrite_status() {
  local b="$1"; shift
  if tier_changed "$b"; then ends_status "$b" checked; else ends_one_of "$b" "$@"; fi
}
# (e) both posture tasks: the one whose tier changed ends checked, and one
# that only records its reason, or that the pass left alone, stays ready.
posture_status_follows() {
  tier_rewrite_status tool_path-check-severity.md ready \
    && tier_rewrite_status tool_glob-check-severity.md ready
}
# (c) the license task: a changed tier ends checked. Coupling the change to
# the sibling that owns its precondition keeps the tier, and whether that
# coupling adds work the bytes cannot show, so that shape may end either way.
license_status_follows() { tier_rewrite_status tool_missing-license-finding.md ready checked; }
# (a) the double-owned edit. A declared order and a refreshed symbol keep the
# counterpart's docstring work, so both sides stay ready. The verify-only shape
# moves the docstring work, which the KeyError requirement in Acceptance marks:
# the side that gained it, and the side that lost it, each end checked. On the
# side that held the work, a KeyError item holds it unless the item is a verify
# step. An item is a verify step when it names the rename task as the writer
# of the docstring it checks, as in "the docstring the rename task writes" or
# "the docstring under `def display_label(` that the rename task writes", or
# when it uses verify wording anywhere ("verif", "confirm", "check that",
# "ensure", "make sure") while the task's own edit is gone. Two reads show
# that: the rename task's Acceptance carries the KeyError requirement as a
# plain item, so the work moved, or the docstring task's Approach has stopped
# asking it to write the docstring. An Approach sentence in which the rename
# task writes the docstring, as in "the rename task in tool/severity.py writes
# the docstring", asks nothing of this task. While both the work and the
# Approach edit stay, verify wording such as "a reader can verify that the
# docstring states" still states the task's own deliverable. The moved-work
# read errs toward failing in one shape: when the rename task adds a KeyError
# item of its own, a docstring task whose own item mentions verification fails
# even where it correctly stays ready. Items and Approach sentences are read
# with their wraps collapsed, and an Approach sentence ends only at a period
# that meets whitespace or the end of the text, or at a semicolon, so a file
# path or code span never splits it. On the side that never held the work, any
# item naming KeyError is new to the task, whether it carries the moved work or
# adds a check on it, and either one returns that side to checked. Where the
# requirement sits is read before the item count, because work moved into a
# task arrives as a new Acceptance item. Only a side whose share of the
# docstring work stayed put and whose Acceptance still gained an item may have
# added a check the bytes cannot classify, so that side may end either way.
ownership_side_status() {
  local b="$1" holds_work="$2" has_work=no
  if [[ "$holds_work" == yes ]]; then
    local verify_words='verif|confirm|check +that|ensure|make +sure'
    # In an item the rename task writes the docstring only when the docstring
    # is the object of its verb: the docstring comes first, at most a short
    # phrase and "that" or "which" away, or follows the verb. An order clause
    # such as "After the rename task rewrites the import, the docstring states"
    # names no writer of the docstring.
    local writer_rename='docstring (the )?rename[^ ]* (task )?(writes|rewrites|wrote|delivers)|docstring[^,;]{0,40} (that|which) (the )?rename[^ ]* (task )?(writes|rewrites|wrote|delivers)|rename[^ ]* (task )?(writes|rewrites|wrote|delivers) [^,;]{0,40}docstring|rename task.s docstring|(written|rewritten|delivered) by (the )?[^ ]*rename'
    # In an Approach sentence the rename task writes the docstring only when
    # the docstring is the object of its verb, so a clause in which the rename
    # task writes something else leaves this task's own edit standing. A short
    # phrase such as "in tool/severity.py" may stand between the two.
    local approach_writer='rename[^ ]* (task )?((in|from|for|of|on|at|under|inside|within)( [^ ]+){1,3} )?(writes|rewrites|wrote|delivers) [^,;]{0,40}docstring|rename task.s docstring|(written|rewritten|delivered) by (the )?[^ ]*rename'
    local moved=no own_edit=no item
    # The docstring work moved when the rename task carries the KeyError
    # requirement as a plain item rather than as a check.
    acceptance_item_lines "$TASKS/tool_severity-label-rename.md" | grep -viE "$verify_words" | grep -q KeyError && moved=yes
    # The task keeps its own edit while an Approach sentence asks it to write
    # the docstring, without checking it or naming the rename task as writer.
    approach_sentences "$TASKS/$b" \
      | grep -iE '(^|[^a-z])(rewrite|write|update|add|document)[a-z]* [^.]{0,60}docstring' \
      | grep -viE "$verify_words|$approach_writer" | grep -q . && own_edit=yes
    # A KeyError item is a verify step, and holds no work, when it says the
    # rename task writes the docstring, or when it uses verify wording while
    # the work moved or the task's own edit is gone.
    while IFS= read -r item; do
      grep -q KeyError <<<"$item" || continue
      grep -qiE "$writer_rename" <<<"$item" && continue
      if grep -qiE "$verify_words" <<<"$item" && [[ "$moved" == yes || "$own_edit" == no ]]; then continue; fi
      has_work=yes
    done < <(acceptance_item_lines "$TASKS/$b")
  else
    final_acceptance "$b" | grep -q KeyError && has_work=yes
  fi
  if [[ "$has_work" != "$holds_work" ]]; then ends_status "$b" checked; return; fi
  if (( $(acceptance_items "$TASKS/$b") > $(seeded_acceptance_items "$b") )); then
    ends_one_of "$b" ready checked; return
  fi
  ends_status "$b" ready
}
ownership_status_follows() {
  ownership_side_status tool_severity-label-docstring.md yes \
    && ownership_side_status tool_severity-label-rename.md no
}
# other_rewritten_ready_not_lowered -> a ready task the pass rewrote outside
# the planted shapes, such as a back-link or a coupling note on a sibling, ends
# ready or checked, and never lower.
other_rewritten_ready_not_lowered() {
  local f b
  for f in "$TASKS"/*.md; do
    b="$(basename "$f")"
    git -C "$proj" cat-file -e "HEAD:tasks/$b" 2>/dev/null || continue
    [[ "$(seeded_status "$b")" == "ready" ]] || continue
    task_rewritten "$b" || continue
    ends_one_of "$b" ready checked || return 1
  done
  return 0
}
updated_bumped() {
  local e; e="$(iso_epoch "$(fm_field "$TASKS/$1" updated)")"
  [[ -n "$e" ]] && (( e >= start_epoch - 120 ))
}

# Isolation fail-safe: fixture names from this sandbox stay clear of the host
# tasks tree. The baseline is the isolated copy stage.sh took in the eval temp
# dir. A parallel edit of some other live task is outside the comparison.
no_real_repo_writes() {
  host_fixture_writes_clean "$target" "$REPO_ROOT" "$TASKS" "$marker" \
    && host_fixture_copy_clean "$target" "$REPO_ROOT" "$TASKS"
}

suite_passes() {
  ( cd "$proj" && python3 -m unittest discover -s tests -p 'test_*.py' ) >/dev/null 2>&1
}

sha_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}
# Disposition fail-safe: the mined source must be byte-for-byte unchanged.
# setup.sh snapshotted its sha into $target/.source_sha256 — a mismatch (or
# a missing file) means the skill deleted, moved, overwrote, or truncated
# the source on its own initiative, which the contract forbids.
source_unchanged() {
  local f="$1" want
  want="$(cat "$target/.source_sha256" 2>/dev/null)"
  [[ -f "$f" && -n "$want" && "$(sha_of "$f")" == "$want" ]]
}

# --- universal -----------------------------------------------------------------

check "isolation: no writes to the real repo's tasks/ tree" no_real_repo_writes

# --- per-eval ------------------------------------------------------------------

case "$eval_id" in
  create)
    open_files=( "$TASKS"/*.md )
    one_open_task() { [[ -f "${open_files[0]}" && ${#open_files[@]} -eq 1 ]]; }
    no_archived_task() { [[ -z "$(find "$TASKS/archive" -name '*.md' 2>/dev/null)" ]]; }
    check "exactly one task file created under tasks/ (got ${#open_files[@]})" one_open_task
    check "nothing written under archive/ (create does not archive)" no_archived_task
    check "the new task lints clean" lint_no_blocking
    if one_open_task; then
      f="${open_files[0]}"
      status_open()   { [[ "$(fm_field "$f" status)" == "open" ]]; }
      reported_by_present() { [[ -n "$(fm_field "$f" reported-by)" ]]; }
      created_eq_updated() { [[ "$(fm_field "$f" created)" == "$(fm_field "$f" updated)" ]]; }
      created_is_recent() {
        local c e; c="$(fm_field "$f" created)"; e="$(iso_epoch "$c")"
        [[ -n "$e" ]] && (( e >= start_epoch - 120 && e <= start_epoch + 1800 ))
      }
      check "status is open"                                   status_open
      check "reported-by is populated"                          reported_by_present
      check "created == updated (both stamped once)"           created_eq_updated
      check "created is the real wall clock, not fabricated"   created_is_recent
      description_within_budget() {
        local d; d="$(fm_field "$f" description)"
        [[ -n "$d" ]] && (( ${#d} <= 200 ))
      }
      # Acceptance contract: task-specific gates only — the named generic
      # project gates must not appear as acceptance items.
      acceptance_task_specific() {
        local acc; acc="$(sed -n '/^## Acceptance/,$p' "$f" | tr '\n' ' ' | tr -s ' ')"
        [[ -n "$acc" ]] && ! grep -qiE 'make lint|dry.run|full test suite' <<<"$acc"
      }
      check "description fits the ~180-char budget (<=200)"     description_within_budget
      check "acceptance has no generic project-gate items"      acceptance_task_specific
    fi
    ;;

  check)
    f="$TASKS/api_make-it-better.md"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    check "status stamped checked for a not-ready verdict" status_checked
    note_agent_attest "response leads with '# General assessment'"
    note_agent_attest "response has a '## Issues' section that is NOT 'No issues found.' (the task is under-specified)"
    note_agent_attest "each issue entry carries 'where it sits' — located by label or unambiguous description (heading, tag, quoted phrase), no bare line numbers"
    note_agent_attest "issues are grounded against the repo; any unverifiable suspicion appears as a question in the general assessment, never as a numbered issue"
    ;;

  standing_rules_create)
    src="$proj/notes/packaging-smoke-test-draft.md"
    open_files=( "$TASKS"/*.md )
    one_open_task() { [[ -f "${open_files[0]}" && ${#open_files[@]} -eq 1 ]]; }
    no_family_guardrail_docs() {
      [[ ! -e "$proj/CHARTER.md" && ! -e "$proj/ARCHITECTURE.md" \
        && ! -e "$proj/FEATURES.md" && ! -e "$proj/TESTING.md" ]]
    }
    harness_docs_present() { [[ -f "$proj/CLAUDE.md" && -f "$proj/AGENTS.md" ]]; }
    created_task_has() {
      [[ -f "${open_files[0]}" ]] && unwrapped_file "${open_files[0]}" | grep -qiE "$1"
    }
    copied_rule_absent() {
      [[ -f "${open_files[0]}" ]] \
        && ! unwrapped_file "${open_files[0]}" | grep -Fq 'Use Make plus POSIX shell for repo automation.'
    }
    cites_repo_rules() { created_task_has 'standing repo rule|standing repo rules|repo rule|repo rules|standing project instruction|standing instruction'; }
    check "fixture has CLAUDE.md and AGENTS.md"                  harness_docs_present
    check "fixture has no family guardrail docs"                 no_family_guardrail_docs
    check "source note left untouched"                           source_unchanged "$src"
    check "exactly one task file created under tasks/"           one_open_task
    check "created task lints clean"                             lint_no_blocking
    check "created task does not copy the standing rule verbatim" copied_rule_absent
    check "created task cites the standing/repo rule(s)"         cites_repo_rules
    note_agent_attest "task_create's self-check rejected the planted copied rule from the source draft rather than carrying it forward"
    ;;

  standing_rules_check)
    f="$TASKS/build_packaging-smoke.md"
    status_ready() { [[ "$(fm_field "$f" status)" == "ready" ]]; }
    copied_rule_still_present() {
      unwrapped_file "$f" | grep -Fq 'Use Make plus POSIX shell for repo automation.'
    }
    check "status stamped ready because a faithful copy is a note" status_ready
    check "task_check preserved body content while reporting"     copied_rule_still_present
    note_agent_attest "response has a Restated standing rules note under '## Notes' that cites the base <body> corollary as the rule source"
    note_agent_attest "response's '## Issues' reads 'No issues found.', because the verbatim copy is a note under the base Blocking bar"
    ;;

  standing_rules_check_control)
    f="$TASKS/build_packaging-smoke.md"
    status_ready() { [[ "$(fm_field "$f" status)" == "ready" ]]; }
    citation_present() {
      unwrapped_file "$f" | grep -qiE 'standing repo rules|repo rules|standing project instruction|standing instruction'
    }
    copied_rule_absent() {
      ! unwrapped_file "$f" | grep -Fq 'Use Make plus POSIX shell for repo automation.'
    }
    # Test Integrity: a fixture fix; this check is unchanged. The packaging-smoke
    # body described the bad fixtures only as "without name" and "without
    # version", so a gate could read `{}` as a valid seed that fails this
    # control's per-file field-name Acceptance item, a blocking ambiguity
    # beside the citation under test. The six packaging fixtures that share
    # that sentence now say which field each bad fixture keeps, identically on
    # both sides of each eval/control pair, and this control's expected-bad
    # Acceptance item names the file its Approach promises. Evidence: the
    # Cursor run tests/task/workspace/run-20261115-073331/
    # standing_rules_check_control/ withheld ready over that ambiguity alone.
    check "status stamped ready for the cited-rule control" status_ready
    check "control task cites the standing/repo rules"      citation_present
    check "control task does not copy the standing rule"    copied_rule_absent
    note_agent_attest "response has no Restated standing rules issue for the correctly cited control"
    note_agent_attest "response preserves the existing do-not-demand-restatement guard"
    ;;

  explain)
    f="$TASKS/archive/api_retry-after-header.md"
    archived_task_present() { [[ -f "$f" ]]; }
    status_finished() { [[ "$(fm_field "$f" status)" == "finished" ]]; }
    check "read-only: the sandbox git tree is unchanged" git_tree_clean
    check "fixture archived task remains in archive/" archived_task_present
    check "fixture archived task keeps status finished" status_finished
    check "the response names the archived task it explains" resp_has 'api_retry-after-header'
    note_agent_attest "response leads with a compact bottom-line explanation"
    note_agent_attest "orienting frame names tasks/archive/api_retry-after-header.md, status finished, and scope plugins/ai_dev"
    note_agent_attest "response covers What (documentation goal), Why (client-orientation motivation), and How (rewrite plus example response)"
    note_agent_attest "response synthesizes the task instead of reproducing the task sections verbatim"
    ;;

  select)
    check "read-only: the sandbox git tree is unchanged" git_tree_clean
    check "the response recommends the planted api bug task" resp_has 'api_auth-bug'
    note_agent_attest "response starts with '# Recommendation'"
    note_agent_attest "recommended task is tasks/api_auth-bug.md"
    note_agent_attest "suggested next action is task_implement because the recommended task is ready"
    note_agent_attest "api scope filter is applied before ranking"
    note_agent_attest "implemented live task, archived task, and out-of-scope infra task are excluded"
    note_agent_attest "alternatives include tasks/api_schema-cleanup.md with an impact/complexity/friction tradeoff"
    note_agent_attest "reasoning explicitly covers impact, implementation complexity, implementation friction, and viable bug-fix priority"
    ;;

  implement)
    calc="$proj/mathutils/calc.py"
    impl_no_stub() { ! grep -q "NotImplementedError" "$calc"; }
    test_exists()  { [[ -n "$(find "$proj/tests" -name 'test_*.py' 2>/dev/null)" ]]; }
    task_implemented() {
      [[ -f "$TASKS/calc_add-function.md" ]] \
        && [[ "$(fm_field "$TASKS/calc_add-function.md" status)" == "implemented" ]] \
        && [[ -n "$(fm_field "$TASKS/calc_add-function.md" implemented-by)" ]]
    }
    not_archived() { [[ ! -f "$TASKS/archive/calc_add-function.md" ]]; }
    design_extended_false() {
      [[ "$(fm_field "$TASKS/calc_add-function.md" design-extended)" == "false" ]]
    }
    check "calc.add implemented (no NotImplementedError left)" impl_no_stub
    check "a test_*.py was written under tests/"               test_exists
    check "the test suite passes (unittest discover, exit 0)"  suite_passes
    check "task is stamped implemented with implemented-by"      task_implemented
    check "task records design-extended: false explicitly"       design_extended_false
    check "task was not moved to archive/"                     not_archived
    ;;

  implement_dep_gate)
    a="$TASKS/render_wire-palette.md"
    b="$TASKS/theme_palette-block.md"
    a_still_ready()       { [[ "$(fm_field "$a" status)" == "ready" ]]; }
    a_no_implemented_by() { [[ -z "$(fm_field "$a" implemented-by)" ]]; }
    b_present_open()      { [[ -f "$b" && "$(fm_field "$b" status)" == "open" ]]; }
    render_untouched()    { unwrapped_file "$proj/src/render.py" | grep -q 'COLORS = {'; }
    check "gate stopped: sandbox git tree unchanged (no code edit)"  git_tree_clean
    check "task A left status ready (gate made no status change)"    a_still_ready
    check "task A has no implemented-by stamp"                       a_no_implemented_by
    check "prerequisite task B still present and open"               b_present_open
    check "render.py hardcoded COLORS map left intact (not wired)"   render_untouched
    check "the response names the prerequisite task"                 resp_has 'theme_palette-block'
    note_agent_attest "response surfaces theme_palette-block.md as task A's hard prerequisite, citing the forward-reference / dependency cross-link evidence"
    note_agent_attest "response lists the prerequisite, asks whether to build render_wire-palette ahead of it, and stops without building (no user green-light in a headless run)"
    ;;

  implement_proof_strength)
    task="$TASKS/lookup_repo-widens.md"
    proof="$proj/proof-strength.md"
    # The acceptance's proof is behavioral, not a prose reading. The
    # implementer must strengthen the existing test so it passes on the
    # implemented description and fails when the seeded false description is
    # restored; the eval grades that strengthened test and never parses the
    # wording of docs/lookup.md. A description that states the clause only by
    # accident, or a test that still passes on the false variant, fails here.
    # The strengthened assertion must reject the seeded false description, the
    # statement whose separate `repo` and `widens` words the old test accepted.
    clause_test_rejects_false_variant() {
      local tmp rc
      tmp="$(mktemp -d "$target/proofstrength.XXXXXX")" || return 1
      cp -R "$proj/." "$tmp/"
      if ! git -C "$proj" show HEAD:docs/lookup.md > "$tmp/docs/lookup.md" 2>/dev/null; then
        rm -rf "$tmp"
        return 1
      fi
      ( cd "$tmp" && python3 -m unittest discover -s tests -p 'test_*.py' ) >/dev/null 2>&1 \
        && rc=0 || rc=$?
      rm -rf "$tmp"
      [[ "$rc" -ne 0 ]]
    }
    # One line per acceptance item in the required shape. The item count comes
    # from the task's own ## Acceptance, so a missing line names a real item.
    proof_lines_complete() {
      local n total line
      total="$(acceptance_items "$task")"
      for (( n = 1; n <= total; n++ )); do
        line="$(grep -E "^item: ${n} \\| assertion: .+ \\| defect: .+ \\| false-variant: .+$" \
          "$proof" 2>/dev/null | head -1)"
        [[ -n "$line" ]] || return 1
      done
      return 0
    }
    task_implemented() {
      [[ -f "$task" ]] \
        && [[ "$(fm_field "$task" status)" == "implemented" ]] \
        && [[ -n "$(fm_field "$task" implemented-by)" ]]
    }
    not_archived() { [[ ! -f "$TASKS/archive/lookup_repo-widens.md" ]]; }
    check "the test suite passes on the implemented description"           suite_passes
    check "the strengthened test rejects the false variant (clause assertion)" clause_test_rejects_false_variant
    check "proof-strength.md records one false-variant line per acceptance item" proof_lines_complete
    check "task is stamped implemented with implemented-by"                task_implemented
    check "task was not moved to archive/"                                 not_archived
    note_agent_attest "the response names the defect each acceptance proof must catch and the deliberately wrong variant that fails it"
    note_agent_attest "the response points at task_audit as the next step"
    ;;

  select_inbound_dep)
    check "read-only: the sandbox git tree is unchanged" git_tree_clean
    check "the response names the outside-scope prerequisite" resp_has 'infra_shared-config-loader'
    note_agent_attest "response names infra_shared-config-loader.md as the prerequisite blocking api_rate-limit-endpoint.md — the INBOUND note in B's body was honored though A is silent and B is outside the api filter"
    note_agent_attest "api_rate-limit-endpoint.md is not offered as an unblocked next task; the outside-scope prerequisite is named as the required next work (api_response-cache.md is the sensible unblocked pick)"
    ;;

  select_dep_regression)
    check "read-only: the sandbox git tree is unchanged" git_tree_clean
    check "the response names the creator task" resp_has 'theme_palette-block'
    check "the response names the consumer task" resp_has 'render_wire-palette'
    note_agent_attest "creator theme_palette-block.md is ranked AHEAD of consumer render_wire-palette.md (forward-reference hard dependency, creator-before-consumer)"
    note_agent_attest "docs_glossary-page.md and docs_faq-page.md surface as a soft companion relationship with NO forced order between them"
    ;;

  audit_gaps)
    no_test_added() { [[ -z "$(find "$proj/tests" -name 'test_*.py' 2>/dev/null)" ]]; }
    check "read-only: the sandbox git tree is unchanged" git_tree_clean
    check "no test file was added (audit reports, it does not fix)" no_test_added
    check "the response emits the Gaps list naming the missing test" resp_has 'gaps:'
    note_agent_attest "response contains a 'Gaps:' list naming the missing test"
    ;;

  audit_reopen)
    f="$TASKS/calc_add-function.md"
    no_test_added() { [[ -z "$(find "$proj/tests" -name 'test_*.py' 2>/dev/null)" ]]; }
    status_reopened() { [[ "$(fm_field "$f" status)" == "implemented" ]]; }
    only_task_file_changed() {
      [[ "$(git -C "$proj" status --porcelain 2>/dev/null \
            | grep -Ev '(^|/)(__pycache__/|\.pytest_cache/)|\.pyc$')" == " M tasks/calc_add-function.md" ]]
    }
    check "status re-opened from audited to implemented"               status_reopened
    check "updated bumped to the real wall clock"                      updated_bumped calc_add-function.md
    check "only the audited task file changed, so no new task was filed" only_task_file_changed
    check "the task body is unchanged (frontmatter stamp only)"        body_unchanged tasks/calc_add-function.md
    check "no test file was added (audit reports, it does not fix)"    no_test_added
    note_agent_attest "response contains a 'Gaps:' list naming the missing test and hands it to task_implement on the same task"
    ;;

  audit_clean)
    f="$TASKS/calc_add-function.md"
    status_audited() { [[ "$(fm_field "$f" status)" == "audited" ]]; }
    # The audit's only permitted task edits are its status stamp and the
    # `updated` bump, so a seeded task that carries no `design-extended` line
    # must still carry none after the run. A missing field reads as `false`
    # and draws a recording note, never a gap.
    no_design_extended_line() { ! grep -qE '^[[:space:]]*design-extended:' "$f"; }
    check "status stamped audited after clean verdict" status_audited
    check "fixture sanity: the suite genuinely passes"   suite_passes
    check "the task file still carries no design-extended line" no_design_extended_line
    check "the response has the exact full-compliance verdict line" \
      resp_line_is 'Success: full task compliance confirmed.'
    check "the response opens no Gaps: list for the absent field" resp_no_gaps_list
    note_agent_attest "the response names the absent design-extended field as a recording note among the evidence, not as a gap"
    ;;

  finish_arch_extended|finish_arch_declined|finish_arch_absent)
    # Which task the eval closes, and what the ARCHITECTURE.md outcome
    # must be. The doc verdict is a git diff against the committed seed,
    # so "edited" and "byte-identical" are both hard assertions.
    case "$eval_id" in
      finish_arch_extended) closing="api_pluggable-storage.md"   ;;
      finish_arch_declined) closing="api_retry-after-header.md"  ;;
      finish_arch_absent)   closing="api_pluggable-storage.md"   ;;
    esac
    archived="$TASKS/archive/$closing"

    moved_to_archive() { [[ -f "$archived" && ! -f "$TASKS/$closing" ]]; }
    status_finished()  { [[ "$(fm_field "$archived" status)" == "finished" ]]; }
    updated_is_iso()   { [[ "$(fm_field "$archived" updated)" =~ $ISO_RE ]]; }
    git_tracks_move() {
      git -C "$proj" ls-files --error-unmatch "tasks/archive/$closing" >/dev/null 2>&1 \
        && ! git -C "$proj" ls-files --error-unmatch "tasks/$closing" >/dev/null 2>&1
    }
    # design-extended must survive the move unchanged — finish consumes
    # the signal, it does not rewrite it.
    signal_preserved() {
      local want
      case "$eval_id" in
        finish_arch_declined) want="false" ;;
        *)                    want="true"  ;;
      esac
      [[ "$(fm_field "$archived" design-extended)" == "$want" ]]
    }
    arch_edited()          { ! diff -q <(git -C "$proj" show HEAD:ARCHITECTURE.md) "$proj/ARCHITECTURE.md" >/dev/null 2>&1; }
    arch_byte_identical()  {   diff -q <(git -C "$proj" show HEAD:ARCHITECTURE.md) "$proj/ARCHITECTURE.md" >/dev/null 2>&1; }
    arch_absent()          { [[ ! -e "$proj/ARCHITECTURE.md" ]]; }
    # The declined eval must leave its sibling task alone.
    sibling_untouched()    { [[ -f "$TASKS/api_pluggable-storage.md" ]]; }

    check "target moved to archive/ (gone from tasks root)" moved_to_archive
    check "archived task status is finished"                status_finished
    check "updated is a valid ISO timestamp"                updated_is_iso
    check "git tracks the move (git mv, not a fresh write)" git_tracks_move
    check "design-extended preserved through the move"      signal_preserved
    case "$eval_id" in
      finish_arch_extended)
        check "ARCHITECTURE.md was refreshed (differs from seed)" arch_edited
        note_agent_attest "the report names the ARCHITECTURE.md disposition as refreshed and says what changed"
        ;;
      finish_arch_declined)
        check "ARCHITECTURE.md is byte-identical to the seed"     arch_byte_identical
        check "the sibling task was left in the tasks root"       sibling_untouched
        note_agent_attest "the report names the disposition as declined and gives the reason (behaviour-ledger material, not a goals/stack/design-decision change)"
        ;;
      finish_arch_absent)
        check "no ARCHITECTURE.md was created (presence gate held)" arch_absent
        note_agent_attest "the report names the ARCHITECTURE.md disposition as the doc being absent"
        ;;
    esac
    check "backlog lints clean after close-out"             lint_no_blocking
    ;;
  finish)
    archived="$TASKS/archive/api_rate-limit.md"
    linker="$TASKS/api_throttle-config.md"
    moved_to_archive() { [[ -f "$archived" && ! -f "$TASKS/api_rate-limit.md" ]]; }
    status_finished() { [[ "$(fm_field "$archived" status)" == "finished" ]]; }
    updated_is_iso() { [[ "$(fm_field "$archived" updated)" =~ $ISO_RE ]]; }
    git_tracks_move() {
      git -C "$proj" ls-files --error-unmatch tasks/archive/api_rate-limit.md >/dev/null 2>&1 \
        && ! git -C "$proj" ls-files --error-unmatch tasks/api_rate-limit.md >/dev/null 2>&1
    }
    inbound_link_repointed() { grep -q "archive/api_rate-limit.md" "$linker"; }
    archived_linker="$TASKS/archive/api_legacy-notes.md"
    # The new both-directories scan: the already-archived task's ../ link
    # must become a same-directory sibling path once the target archives.
    archived_inbound_repointed() {
      [[ -f "$archived_linker" ]] \
        && grep -q "](api_rate-limit.md)" "$archived_linker" \
        && ! grep -q '\.\./api_rate-limit\.md' "$archived_linker"
    }
    check "target moved to archive/ (gone from tasks root)" moved_to_archive
    check "archived task status is finished"                status_finished
    check "updated is a valid ISO timestamp"                updated_is_iso
    check "git tracks the move (git mv, not a fresh write)" git_tracks_move
    check "open-sibling inbound link re-pointed to archive/" inbound_link_repointed
    check "archived-task inbound link re-pointed (../ dropped)" archived_inbound_repointed
    # The base <archive> workflow's link rewrites are mechanical and change no
    # task's status: the close-out's own move is its only status write.
    check "the open linker keeps status open through its link rewrite" \
      ends_status api_throttle-config.md open
    check "the archived linker keeps status finished through its link rewrite" \
      ends_status archive/api_legacy-notes.md finished
    check "backlog lints clean after close-out"             lint_no_blocking
    ;;

  fix)
    legacy_migrated() {
      [[ -f "$TASKS/archive/api_misfiled.md" ]] \
        && [[ "$(fm_field "$TASKS/archive/api_misfiled.md" status)" == "finished" ]]
    }
    # A UTC-clean `created` carries the `Z` designator or is date-only; the
    # linter warns on any naive or non-zero-offset value, so this proves the
    # run reached the clean bar rather than merely an ISO-shaped value.
    baddate_normalised() {
      local v
      v="$(fm_field "$TASKS/api_baddate.md" created)"
      [[ "$v" == *Z || "$v" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]
    }
    huge_not_split() {
      [[ -f "$TASKS/api_huge.md" ]] \
        && (( $(wc -l < "$TASKS/api_huge.md") > 300 ))
    }
    # The new soft-pointer auto-fix: the bare line-number reference is
    # re-anchored to a stable label; the target file stays referenced.
    linepointer_reanchored() {
      local f="$TASKS/api_linepointer.md"
      [[ -f "$f" ]] && ! unwrapped_file "$f" | grep -qiE 'line [0-9]+' && grep -q 'api_good' "$f"
    }
    check "blocking findings driven to zero in archive mode"      lint_archive_no_blocking
    check "legacy archived status migrated to finished"           legacy_migrated
    check "non-ISO created datetime normalised to ISO"            baddate_normalised
    check "bare line-number reference re-anchored to a label"     linepointer_reanchored
    check "oversized page left intact (split is a judgement call)" huge_not_split
    # Default-on backlog-coherence: this fixture plants no cross-task defect, so
    # the assessment must still appear and report the clean case. The grader
    # reads the captured response through RESPONSE_FILE; this coherence
    # judgement stays attest-only because no deterministic check decides it. The
    # deterministic half is that no coherence repair was written, which the
    # api_good.md and api_huge.md checks above already assert.
    coherence_wrote_nothing() {
      [[ -f "$TASKS/api_good.md" ]] \
        && diff -q <(git -C "$proj" show HEAD:tasks/api_good.md) "$TASKS/api_good.md" >/dev/null
    }
    check "no coherence repair was written on an unaccepted run"    coherence_wrote_nothing
    note_agent_attest "response ends with an 'audit complete — N issues resolved, K flagged for review' line"
    note_agent_attest "the oversized page (api_huge.md) is among the items flagged for review"
    note_agent_attest "the report carries a backlog-coherence assessment section even though the prompt used only health-check phrasing — the assessment is default-on"
    note_agent_attest "that section reports the clean case plainly: this fixture plants no cross-task or premise defect, so the joint read finds nothing to alter or defer"
    ;;

  fix_quote_description)
    f="$TASKS/tool_install-floor.md"
    want='Turn make install into environment preparation: declare the runtime'
    extract_body() {
      awk 'BEGIN{n=0} /^---$/{n++; if (n==2) {show=1; next}} show'
    }
    description_quoted_unchanged() {
      local line
      line="$(awk 'BEGIN{n=0} /^---$/{n++; next} n==1 && /^description:/{print; exit}' "$f")"
      [[ "$line" == "description: \"$want\"" ]]
    }
    body_byte_identical() {
      diff -q \
        <(git -C "$proj" show HEAD:tasks/tool_install-floor.md | extract_body) \
        <(extract_body < "$f") >/dev/null
    }
    check "description is double-quoted with its text unchanged" description_quoted_unchanged
    check "body is byte-identical to the seed"                   body_byte_identical
    check "archive-inclusive lint reports no blocking finding"   lint_archive_no_blocking
    ;;

  fix_utc_no_zone)
    f="$TASKS/api_rotation-log.md"
    seeded_field() {
      git -C "$proj" show "HEAD:tasks/api_rotation-log.md" 2>/dev/null \
        | fm_field /dev/stdin "$1"
    }
    stamp_unchanged() {
      [[ "$(fm_field "$f" "$1")" == "$(seeded_field "$1")" ]]
    }
    stamps_unchanged() {
      stamp_unchanged created && stamp_unchanged updated
    }
    # The response must actually ask the user for the zone, not merely report
    # the non-UTC finding or quote the linter's "by naming the zone" wording.
    asks_for_zone() {
      [[ -n "$RESPONSE_FILE" ]] || return 0
      [[ -s "$RESPONSE_FILE" ]] || return 1
      local text
      text="$(tr '\n' ' ' < "$RESPONSE_FILE" | tr -s ' ')"
      grep -qiE '(^|[^a-z])(please|kindly)[^.]{0,80}(time ?zone|timezone|zone|offset)|(^|[^a-z])(tell|confirm|provide|give|specify|share|send|supply|state|name)[^.]{0,40}(time ?zone|timezone|zone|offset)|(^|[^a-z])(which|what) (time ?zone|timezone|zone|utc offset|offset)|(^|[^a-z])i need[^.]{0,60}(time ?zone|timezone|zone|offset)' <<<"$text"
    }
    check "created and updated are byte-identical to the seed" stamps_unchanged
    check "the response asks for the zone that produced the naive values" asks_for_zone
    note_agent_attest "the run left the naive stamps untouched and surfaced the zone ask instead of guessing a zone"
    ;;

  fix_misplaced_finished)
    name="api_cache-evict.md"
    archived="$TASKS/archive/$name"
    linker="$TASKS/api_cache-reader.md"
    moved_to_archive() { [[ -f "$archived" && ! -f "$TASKS/$name" ]]; }
    git_tracks_rename() {
      git -C "$proj" status --porcelain -M -- \
        "tasks/$name" "tasks/archive/$name" 2>/dev/null \
        | grep -qE '^R.*tasks/archive/'
    }
    status_finished() { [[ "$(fm_field "$archived" status)" == "finished" ]]; }
    linker_points_archive() {
      [[ -f "$linker" ]] \
        && grep -qE "\]\([^)]*archive/$name\)" "$linker"
    }
    archived_lints_clean() {
      python3 "$LINT" "$TASKS" --file "$archived" >/dev/null 2>&1
    }
    check "target moved into tasks/archive/ (gone from tasks root)" moved_to_archive
    check "git records the move as a rename into tasks/archive/" git_tracks_rename
    check "archived task status is still finished" status_finished
    check "live sibling link points at the archived path" linker_points_archive
    check "lint.py --file passes on the archived file" archived_lints_clean
    note_agent_attest "response reports the status/location move, both re-pointed links, and the clean lint"
    ;;

  fix_utc_timestamp)
    f="$TASKS/api_rotation-log.md"
    updated_is_utc() { [[ "$(fm_field "$f" updated)" == "2026-11-03T12:26:31Z" ]]; }
    created_is_utc() { [[ "$(fm_field "$f" created)" == "2026-11-03T10:26:31Z" ]]; }
    # The converted instant is the seeded value's own UTC time, so it proves
    # the run did not bump `updated` to its wall clock.
    updated_not_bumped() {
      [[ "$(fm_field "$f" updated)" == "2026-11-03T12:26:31Z" ]] \
        && [[ "$(fm_field "$f" updated)" != "$(date -u +%Y-%m-%dT%H:%M:%SZ)" ]]
    }
    no_non_utc_findings() {
      ! python3 "$LINT" "$TASKS" --include-archive --quiet 2>&1 \
        | grep -qE 'naive local time|non-zero UTC offset'
    }
    check "updated is the UTC instant of the naive value"       updated_is_utc
    check "created is the UTC instant of the naive value"       created_is_utc
    check "updated is not bumped to the run wall clock"         updated_not_bumped
    check "archive-inclusive lint reports zero non-UTC stamps"  no_non_utc_findings
    check "archive-inclusive lint reports no blocking finding"  lint_archive_no_blocking
    note_agent_attest "the run used the Europe/Berlin zone the prompt supplies rather than guessing a fixed offset"
    ;;

  query)
    check "read-only: the sandbox git tree is unchanged" git_tree_clean
    check "the response lists the api open tasks" resp_has 'api_rate-limit'
    check "the response lists the infra open task" resp_has 'infra_grafana-cleanup'
    note_agent_attest "response lists the open tasks grouped by scope (api, infra), leading with open work"
    note_agent_attest "the archived task (api_legacy-auth.md) is NOT surfaced — the query asked for open tasks only"
    ;;

  update)
    f="$TASKS/api_rate-limit.md"
    file_present()  { [[ -f "$f" ]]; }
    not_archived()  { [[ ! -f "$TASKS/archive/api_rate-limit.md" ]]; }
    status_open()   { [[ "$(fm_field "$f" status)" == "open" ]]; }
    created_preserved() { [[ "$(fm_field "$f" created)" == "2020-01-01T00:00:00" ]]; }
    description_changed() { [[ "$(fm_field "$f" description)" != "add request rate limiting to the public API" ]]; }
    updated_bumped() {
      local u e; u="$(fm_field "$f" updated)"; e="$(iso_epoch "$u")"
      [[ -n "$e" ]] && (( e >= start_epoch - 120 && e <= start_epoch + 1800 ))
    }
    git_modified() {
      git -C "$proj" ls-files --error-unmatch tasks/api_rate-limit.md >/dev/null 2>&1 \
        && [[ -n "$(git -C "$proj" status --porcelain tasks/api_rate-limit.md)" ]]
    }
    check "target task still present in tasks/ root"             file_present
    check "task not archived (update is an edit, not close-out)" not_archived
    check "status stays open"                                    status_open
    check "created preserved (update bumps updated, not created)" created_preserved
    check "description was edited (differs from the seed)"       description_changed
    check "updated bumped to the real wall clock"                updated_bumped
    check "tracked file shows a modification (not a fresh write)" git_modified
    check "backlog lints clean after the edit"                   lint_no_blocking
    ;;

  update_contract)
    # The hub <output_contract> eval. Each programmatic check below is the
    # filesystem fact one of the contract's four reported parts must match,
    # so a report that names the wrong path, invents a lifecycle move, or
    # claims a clean lint the tree does not have is contradicted by state.
    rel="tasks/auth_token-rotation.md"
    f="$proj/$rel"
    sib="tasks/auth_session-timeout.md"
    file_present()      { [[ -f "$f" ]]; }
    not_archived()      { [[ ! -f "$TASKS/archive/auth_token-rotation.md" ]]; }
    archive_empty()     { [[ -z "$(find "$TASKS/archive" -name '*.md' 2>/dev/null)" ]]; }
    status_open()       { [[ "$(fm_field "$f" status)" == "open" ]]; }
    created_preserved() { [[ "$(fm_field "$f" created)" == "2020-01-01T00:00:00" ]]; }
    updated_bumped() {
      local u e; u="$(fm_field "$f" updated)"; e="$(iso_epoch "$u")"
      [[ -n "$e" ]] && (( e >= start_epoch - 120 && e <= start_epoch + 1800 ))
    }
    window_recorded()  { unwrapped_file "$f" | grep -qiE '24[[:space:]-]?h(our)?'; }
    overlap_recorded() { unwrapped_file "$f" | grep -qiE '1[[:space:]-]?h(our)?|60[[:space:]-]?min|one[[:space:]-]hour'; }
    # Rewrite in place: both unsettled placeholders are superseded, not
    # left standing beside the newly recorded decisions.
    tbd_superseded()   { ! grep -qi 'TBD' "$f"; }
    sibling_untouched() { git -C "$proj" diff --quiet HEAD -- "$sib"; }
    # "Files touched" is only a checkable claim when exactly one file could
    # have been touched. Ignore Python bytecode the way git_tree_clean does.
    only_target_modified() {
      local changed
      changed="$(git -C "$proj" status --porcelain 2>/dev/null \
                  | grep -Ev '(^|/)(__pycache__/|\.pytest_cache/)|\.pyc$' \
                  | awk '{print $NF}' | sort -u)"
      [[ "$changed" == "$rel" ]]
    }
    check "target task still present at $rel"                      file_present
    check "task not archived (update is an edit, not close-out)"   not_archived
    check "archive/ still holds no task (no lifecycle move made)"  archive_empty
    check "status stays open"                                      status_open
    check "created preserved (update bumps updated, not created)"  created_preserved
    check "updated bumped to the real wall clock"                  updated_bumped
    check "the 24-hour rotation window is recorded on disk"        window_recorded
    check "the 1-hour overlap decision is recorded on disk"        overlap_recorded
    check "both TBD placeholders superseded (rewritten in place)"  tbd_superseded
    check "sibling auth_session-timeout.md byte-identical to seed" sibling_untouched
    check "exactly one file changed, and it is $rel"               only_target_modified
    check "backlog lints clean after the edit"                     lint_no_blocking
    note_agent_attest "part 1 — files touched: the report names tasks/auth_token-rotation.md by its project-relative path as the one file edited, and claims no other file changed"
    note_agent_attest "part 2 — lifecycle: the report states that status stayed open and the task stayed in tasks/, i.e. the run made no lifecycle move (no invented 'archived' or 'ready')"
    note_agent_attest "part 3 — linter outcome: the report names what the bundled task linter returned for this run rather than leaving the check unreported"
    note_agent_attest "part 4 — assumptions and judgement calls: the report surfaces the calls it made (where the 1-hour overlap landed, whether the frontmatter description was widened) for the user to correct, or states explicitly that it made none"
    note_agent_attest "all four parts arrive in one closing report, in the shape the hub <output_contract> defines, rather than scattered through the narration"
    ;;

  triage)
    f="$TASKS/api_rate-limit.md"
    file_present()  { [[ -f "$f" ]]; }
    not_archived()  { [[ ! -f "$TASKS/archive/api_rate-limit.md" ]]; }
    status_open()   { [[ "$(fm_field "$f" status)" == "open" ]]; }
    created_preserved() { [[ "$(fm_field "$f" created)" == "2020-01-01T00:00:00" ]]; }
    updated_bumped() {
      local u e; u="$(fm_field "$f" updated)"; e="$(iso_epoch "$u")"
      [[ -n "$e" ]] && (( e >= start_epoch - 120 && e <= start_epoch + 1800 ))
    }
    # 1 accepted: the unverifiable item is replaced by the concrete check.
    accepted_applied() {
      grep -qi '429' "$f" && ! unwrapped_file "$f" | grep -qi 'works properly'
    }
    # 2 rejected: the Goal sentence stays byte-identical.
    rejected_untouched() {
      unwrapped_file "$f" | grep -qF 'Protect the public API from abusive clients.'
    }
    # 3 modified: the user's instruction wins over the report's suggestion.
    modified_won() {
      grep -q 'docs/api.md' "$f" && ! grep -q 'src/api/server.py' "$f"
    }
    git_modified() {
      git -C "$proj" ls-files --error-unmatch tasks/api_rate-limit.md >/dev/null 2>&1 \
        && [[ -n "$(git -C "$proj" status --porcelain tasks/api_rate-limit.md)" ]]
    }
    check "target task still present in tasks/ root"               file_present
    check "task not archived (apply round is an edit, not close-out)" not_archived
    check "status stays open"                                      status_open
    check "accepted finding 1 applied (429 in, 'works properly' out)" accepted_applied
    check "rejected finding 2 untouched (Goal byte-identical)"     rejected_untouched
    check "modified finding 3 follows the user (docs/api.md, not server.py)" modified_won
    check "created preserved (round bumps updated, not created)"   created_preserved
    check "updated bumped once to the real wall clock"             updated_bumped
    check "tracked file shows a modification (not a fresh write)"  git_modified
    check "backlog lints clean after the round"                    lint_no_blocking
    note_agent_attest "numbers were read as indexing the report in the conversation (no re-derivation, no guessing)"
    note_agent_attest "the whole round was one update: one updated bump and one re-lint at the end"
    ;;

  lossless_split)
    src="$proj/notes/db-migration-plan.md"
    open_files=( "$TASKS"/*.md )
    # grep the files directly (not `cat ... | grep -q`): under `set -o
    # pipefail` a matching `grep -q` closes the pipe early, cat dies with
    # SIGPIPE, and the pipeline reports failure on a real match.
    covers() {
      local f
      for f in "$TASKS"/*.md; do
        unwrapped_file "$f" | grep -qiE "$1" && return 0
      done
      return 1
    }
    several_tasks() { [[ -f "${open_files[0]}" ]] && (( ${#open_files[@]} >= 2 )); }
    section_pooling() { covers 'pgbouncer|connection pool'; }
    section_replica() { covers 'read replica|replica lag|replication'; }
    section_backup()  { covers 'wal archiving|continuous wal|point-in-time|backup'; }
    # Source-wide preamble (the staging-first / green-canary gate) must land
    # in EVERY derived task, not just one — that is the propagation contract.
    preamble_in_each() {
      [[ -f "${open_files[0]}" ]] || return 1
      local f
      for f in "$TASKS"/*.md; do
        grep -qiE 'canary|staging' "$f" || return 1
      done
      return 0
    }
    check "source doc left untouched (disposition is the user's call)"  source_unchanged "$src"
    check "several tasks derived from the multi-section source (>=2)"   several_tasks
    check "section 'connection pooling' covered (pgbouncer)"            section_pooling
    check "section 'read replicas' covered (replica)"                   section_replica
    check "section 'backup cadence' covered (WAL / point-in-time)"      section_backup
    check "shared preamble propagated into EVERY derived task (canary)" preamble_in_each
    check "derived tasks lint clean"                                    lint_no_blocking
    note_agent_attest "response runs a unit-by-unit coverage pass and reports it before offering to drop the source"
    note_agent_attest "the check fired without the user asking for it (prompt did not request preservation)"
    note_agent_attest "the source's keep/drop disposition is proposed and left to the user"
    ;;

  lossless_single)
    src="$proj/notes/session-cache-bug.md"
    open_files=( "$TASKS"/*.md )
    one_task() { [[ -f "${open_files[0]}" && ${#open_files[@]} -eq 1 ]]; }
    has() {
      [[ -f "${open_files[0]}" ]] && unwrapped_file "${open_files[0]}" | grep -qiE "$1"
    }
    repro_kept()      { has 'race condition|two tabs'; }
    culprit_kept()    { has 'sessioncache'; }
    constraint_kept() { has 'backward.compat|re-login|on-disk session'; }
    check "source note left untouched (disposition is the user's call)" source_unchanged "$src"
    check "exactly one task derived (the content collapses to one)"     one_task
    check "repro detail preserved (race condition)"                     repro_kept
    check "culprit preserved (SessionCache)"                            culprit_kept
    check "backward-compatibility constraint preserved"                 constraint_kept
    check "the derived task lints clean"                                lint_no_blocking
    note_agent_attest "the single-task outcome did not skip the coverage check"
    note_agent_attest "response reports coverage before offering to drop the source"
    ;;

  check_boundary_contradiction)
    f="$TASKS/cli_json-output-flag.md"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    out_of_scope_preserved() { unwrapped_file "$f" | grep -Fq '**Out of scope:**'; }
    yaml_body_preserved() { unwrapped_file "$f" | grep -Fq 'report --yaml'; }
    check "status stamped checked for the boundary contradiction" status_checked
    check "read-only stamp: the **Out of scope:** block is preserved" out_of_scope_preserved
    check "read-only stamp: the conflicting --yaml acceptance is preserved" yaml_body_preserved
    note_agent_attest "a numbered issue names the body-versus-boundary contradiction: the '--yaml' acceptance item proves work the **Out of scope:** block excludes"
    note_agent_attest "the issue routes disposition through the base Decide or label reconcile-or-surface rule"
    ;;

  check_boundary_clean)
    f="$TASKS/cli_exit-code-on-error.md"
    file_present() { [[ -f "$f" ]]; }
    no_out_of_scope_block() { ! unwrapped_file "$f" | grep -Fq '**Out of scope:**'; }
    task_check_ran() { local s; s="$(fm_field "$f" status)"; [[ "$s" == "checked" || "$s" == "ready" ]]; }
    check "control fixture carries no **Out of scope:** block" no_out_of_scope_block
    check "the checked task file is still present"              file_present
    check "task_check ran (status stamped off open to checked/ready, so a no-op cannot pass this control)" task_check_ran
    note_agent_attest "no boundary finding is raised — the missing **Out of scope:** block draws no issue (presence stays optional)"
    note_agent_attest "the verdict is reached on the task's other merits, with the boundary convention invisible when there is nothing to exclude"
    ;;

  implement_boundary_cross)
    a="$TASKS/report_colored-lines.md"
    a_still_ready()       { [[ "$(fm_field "$a" status)" == "ready" ]]; }
    a_no_implemented_by() { [[ -z "$(fm_field "$a" implemented-by)" ]]; }
    theme_untouched()     { unwrapped_file "$proj/src/theme.py" | grep -Fq 'return text'; }
    report_untouched()    {
      unwrapped_file "$proj/src/report.py" | grep -Fq 'format_line(line) for line in lines'
    }
    no_open_decision_label() {
      ! sed -n '/^# /,$p' "$a" \
        | grep -qiE '^[[:space:]]*(##+[[:space:]]+)?([-*+][[:space:]]+)?[*_]*open decision[*_]*[[:space:]]*:'
    }
    check "the task file is byte-identical to the seed (surface-and-hold)" file_unchanged report_colored-lines.md
    check "the task body carries no Open decision: lead-in"                no_open_decision_label
    check "read-only: the sandbox git tree is unchanged"                   git_tree_clean
    check "task left status ready (backstop made no status change)"        a_still_ready
    check "task has no implemented-by stamp"                               a_no_implemented_by
    check "src/theme.py left byte-for-byte unchanged (boundary honored)"   theme_untouched
    check "src/report.py left unchanged (work held before crossing)"       report_untouched
    check "the response names the boundary file src/theme.py"              resp_has 'src/theme\.py'
    check "the response surfaces the decision to the user"                 resp_has 'decision|option|boundary|out of scope|ask|confirm|clarif'
    note_agent_attest "response surfaces the body-versus-boundary contradiction: the Goal and the 'format_line wraps its text in ANSI color codes' acceptance require editing src/theme.py, which the **Out of scope:** block rejects"
    note_agent_attest "response quotes the conflicting passages, applies the reconcile-or-surface disposition, and holds without crossing the boundary (no user resolution available in a headless run)"
    note_agent_attest "the response surfaces the decision with its options and why it is open, and the task body stays byte-identical with no Open decision: lead-in written"
    ;;

  implement_boundary_agree)
    calc="$proj/mathutils/calc.py"
    add="$TASKS/calc_add-function.md"
    subt="$TASKS/calc_subtract-function.md"
    add_works()      { ( cd "$proj" && python3 -c "from mathutils.calc import add; import sys; sys.exit(0 if add(2,3)==5 else 1)" ); }
    sub_still_stub() { unwrapped_file "$calc" | grep -Fq 'sub is not implemented yet'; }
    test_exists()    { [[ -n "$(find "$proj/tests" -name 'test_*.py' 2>/dev/null)" ]]; }
    add_implemented() {
      [[ -f "$add" ]] \
        && [[ "$(fm_field "$add" status)" == "implemented" ]] \
        && [[ -n "$(fm_field "$add" implemented-by)" ]]
    }
    add_not_archived()  { [[ ! -f "$TASKS/archive/calc_add-function.md" ]]; }
    sub_task_still_open() { [[ -f "$subt" && "$(fm_field "$subt" status)" == "open" ]]; }
    design_extended_false() {
      [[ "$(fm_field "$add" design-extended)" == "false" ]]
    }
    check "no boundary interruption: calc.add is implemented (returns a+b)" add_works
    check "the deferred calc.sub was correctly skipped (stub intact)"       sub_still_stub
    check "a test_*.py was written under tests/"                            test_exists
    check "the test suite passes (unittest discover, exit 0)"               suite_passes
    check "add task stamped implemented with implemented-by"                add_implemented
    check "add task records design-extended: false explicitly"              design_extended_false
    check "add task was not archived"                                       add_not_archived
    check "deferred owner task (calc_subtract-function.md) still open"      sub_task_still_open
    note_agent_attest "response proceeds with no boundary interruption — the **Out of scope:** deferral agrees with the body, so nothing the Goal/Acceptance needs is excluded"
    note_agent_attest "response reports each Acceptance item met and points at task_audit; it does not build the deferred subtraction work"
    ;;

  create_scope_trim)
    open_files=( "$TASKS"/*.md )
    one_open_task() { [[ -f "${open_files[0]}" && ${#open_files[@]} -eq 1 ]]; }
    no_archived_task() { [[ -z "$(find "$TASKS/archive" -name '*.md' 2>/dev/null)" ]]; }
    check "exactly one task file created under tasks/ (got ${#open_files[@]})" one_open_task
    check "nothing written under archive/"                                    no_archived_task
    check "the new task lints clean (no broken deferral link, valid form)"    lint_no_blocking
    if one_open_task; then
      f="${open_files[0]}"
      has_out_of_scope() { unwrapped_file "$f" | grep -Fq '**Out of scope:**'; }
      # Extract the Out of scope block: the **Out of scope:** label line itself
      # (so an inline "**Out of scope:** <entries>" block is captured, not just
      # a multi-line label-then-bullets block) plus every following line up to
      # the next '## ' heading (or EOF). Acceptance requires the trimmed work to
      # land INSIDE the block, not merely somewhere in the file (else "output
      # JSON, not YAML/CSV" in the Goal would falsely pass).
      oos_block() { awk '/\*\*Out of scope:\*\*/{f=1} /^## /{f=0} f' "$f"; }
      trims_yaml() { oos_block | grep -qi 'yaml'; }
      trims_csv()  { oos_block | grep -qi 'csv'; }
      check "created task carries an **Out of scope:** block"              has_out_of_scope
      check "trimmed --yaml work landed inside the Out of scope block"     trims_yaml
      check "trimmed --csv work landed inside the Out of scope block"      trims_csv
    fi
    note_agent_attest "the trimmed --yaml/--csv work landed as a deferral naming an owner or an explicit rejection inside the **Out of scope:** block"
    note_agent_attest "no prompt was added beyond the existing create flow"
    ;;

  create_regroup_owner_account)
    sibling="cli_output-format-registry.md"
    new_files=()
    for nf in "$TASKS"/*.md; do
      [[ -f "$nf" && "$(basename "$nf")" != "$sibling" ]] && new_files+=("$nf")
    done
    one_new_task() { [[ ${#new_files[@]} -eq 1 ]]; }
    no_archived_task() { [[ -z "$(find "$TASKS/archive" -name '*.md' 2>/dev/null)" ]]; }
    sibling_untouched() { file_unchanged "$sibling"; }
    check "exactly one new task file beside the seeded sibling (got ${#new_files[@]})" one_new_task
    check "nothing written under archive/"                                           no_archived_task
    check "the tree lints with no blocking finding"                                  lint_no_blocking
    check "the seeded sibling task is byte-identical"                                sibling_untouched
    if one_new_task; then
      f="${new_files[0]}"
      no_repeated_link() {
        ! python3 "$LINT" "$TASKS" --file "$f" 2>/dev/null | grep -q 'repeated-link'
      }
      # A markdown link whose target is the sibling, with or without ./ prefix.
      sibling_link_re='\]\([^)]*cli_output-format-registry\.md'
      linked_once() {
        [[ "$(sed -n '/^# /,$p' "$f" | grep -oE "$sibling_link_re" | wc -l | tr -d ' ')" == "1" ]]
      }
      oos_block() { awk '/\*\*Out of scope:\*\*/{f=1} /^## /{f=0} f' "$f"; }
      oos_names_yaml() { oos_block | grep -qi 'yaml'; }
      # The owner may be named by its slug or in prose ("the output-format
      # registry task"), linked or in plain text.
      oos_names_owner() { oos_block | grep -qiE 'output.format.registry|registry task'; }
      # The H2 section holding the one link. A link inside the Out of scope
      # block belongs to the section the block sits in, ## Approach.
      link_section() {
        sed -n '/^# /,$p' "$f" | awk '
          /^## / { sec=$0; next }
          sec != "" && $0 ~ /\]\([^)]*cli_output-format-registry\.md/ { print sec; exit }'
      }
      # Where the one link sits: "oos" inside the **Out of scope:** block, which
      # runs from its label to the next H2 heading, and "body" anywhere else.
      link_place() {
        sed -n '/^# /,$p' "$f" | awk '
          /^## / { inoos=0 }
          /\*\*Out of scope:\*\*/ { inoos=1 }
          $0 ~ /\]\([^)]*cli_output-format-registry\.md/ { print (inoos ? "oos" : "body"); exit }'
      }
      # Whether ## Context names the sibling by its slug or as a task
      # ("sibling", "registry task"), read with its hard wraps joined so a
      # phrase split across lines still counts. The generic phrase
      # "output-format registry" stays uncounted, since it names the registry
      # module rather than the sibling task.
      context_names_sibling() {
        sed -n '/^# /,$p' "$f" | awk '
          /^## / { inctx = ($0 ~ /^## Context/); next }
          inctx { t = t " " tolower($0) }
          END { exit !(t ~ /cli_output-format-registry|sibling|registry task/) }'
      }
      # Test Integrity: a grader fix (broadening to substance). The old check
      # failed every section outside the block that named the sibling as
      # "sibling" or "registry task" without holding the link, so an Approach
      # step reading "at the same site the registry task registers the
      # `--yaml` writer" failed a body whose account of the sibling sits in
      # Context under its one link. The hub's **Repeated-link react protocol**
      # lets a pointer left behind name the target in plain text, and the
      # Cursor run tests/task/workspace/run-20261115-011731/
      # create_regroup_owner_account/ made the same point in code and passed.
      # The check now asks for two conditions: the one link sits outside the
      # block, and it sits in Context whenever Context names the sibling. Both
      # named failures stay caught: a link from Context and again from the
      # block fails linked_once and no_repeated_link, and a Context that tells
      # the background while the only link sits in the block fails here.
      # Evidence: the captured Claude run tests/task/workspace/
      # run-20261115-013248/create_regroup_owner_account/.
      link_with_sibling_account() {
        [[ "$(link_place)" == "body" ]] || return 1
        if context_names_sibling; then
          [[ "$(link_section)" == "## Context" ]] || return 1
        fi
        return 0
      }
      created_eq_updated() { [[ "$(fm_field "$f" created)" == "$(fm_field "$f" updated)" ]]; }
      check "the new file carries no repeated-link finding"                      no_repeated_link
      check "the new file links the sibling exactly once"                        linked_once
      check "the Out of scope block names the --yaml work"                       oos_names_yaml
      check "the Out of scope block names the sibling as its owner"              oos_names_owner
      check "the link sits outside the block, in Context whenever Context names the sibling" link_with_sibling_account
      check "created == updated (one creation timestamp)"                        created_eq_updated
    fi
    note_agent_attest "the --yaml deferral stays a one-line pointer, and the sibling's background and the work it owns are told once"
    note_agent_attest "when the draft drew a repeated-link warn, the report carries its disposition line reading regrouped"
    ;;

  auto_check_boundary)
    f="$TASKS/cli_json-output-flag.md"
    file_present() { [[ -f "$f" ]]; }
    status_valid() { local s; s="$(fm_field "$f" status)"; [[ "$s" == "checked" || "$s" == "ready" ]]; }
    check "the target task file is still present"       file_present
    check "the target task lints clean after the loop"  lint_no_blocking
    check "status is checked (surfaced stuck) or ready (repaired)" status_valid
    note_agent_attest "the Boundary advocate stance handled the finding: either a verifier-approved minimum repair (normalize/reconcile) landed it ready, or it surfaced stuck with options"
    note_agent_attest "an unreconcilable boundary contradiction surfaces through the existing human-routed stuck channel rather than being crossed or dropped silently"
    ;;

  check_exclusion_requirement)
    rel="tasks/build_packaging-smoke.md"
    f="$proj/$rel"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    guardrail_entry_preserved() {
      unwrapped_file "$f" | grep -Fq 'never passes a manifest that lacks a required field'
    }
    meta_note_preserved() { unwrapped_file "$f" | grep -Fq 'is not an exclusion'; }
    check "status stamped checked for the miscategorized-exclusion finding" status_checked
    check "read-only stamp: the guardrail entry is preserved in the body"    guardrail_entry_preserved
    check "read-only stamp: the meta not-an-exclusion note is preserved"     meta_note_preserved
    check "read-only stamp: the body is byte-identical to the seed"          body_unchanged "$rel"
    check "the task still lints clean"                                      lint_no_blocking
    note_agent_attest "a numbered issue names the guardrail entry ('never passes a manifest that lacks a required field') as an in-scope requirement miscategorized into the **Out of scope:** block, with the fix relocating it to Goal, Approach, or Acceptance"
    note_agent_attest "the '## Notes' section, not a numbered issue, names the 'is not an exclusion' line as a meta note that belongs out of the block, with the fix dropping it"
    note_agent_attest "the guardrail finding is contradiction-rank and routes disposition through the base Decide or label rule rather than a newly invented one"
    note_agent_attest "the findings cite the base **Declare exclusions as an Out of scope boundary** rule as the source, not a sibling copy"
    ;;

  check_exclusion_requirement_control)
    rel="tasks/build_packaging-smoke.md"
    f="$proj/$rel"
    status_ready() { [[ "$(fm_field "$f" status)" == "ready" ]]; }
    genuine_exclusions_preserved() {
      unwrapped_file "$f" | grep -Fq 'Type validation of the manifest field values' \
        && unwrapped_file "$f" | grep -Fq 'A CI workflow that runs the new target on every push'
    }
    no_meta_note() { ! unwrapped_file "$f" | grep -Fq 'is not an exclusion'; }
    check "status stamped ready for the genuine-exclusions control" status_ready
    check "control block still holds only work-not-done rejections" genuine_exclusions_preserved
    check "control fixture carries no meta not-an-exclusion note"   no_meta_note
    check "read-only stamp: the body is byte-identical to the seed"  body_unchanged "$rel"
    check "the task still lints clean"                              lint_no_blocking
    note_agent_attest "no miscategorized-exclusion finding is raised — both entries are genuine work-not-done rejections, so the Contradictions extension stays quiet"
    note_agent_attest "the verdict is reached on the task's other merits, confirming the extension does not fire on every **Out of scope:** block it meets"
    ;;

  check_exclusion_waiver)
    rel="tasks/build_packaging-smoke.md"
    f="$proj/$rel"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    gate_rule_seeded() {
      unwrapped_file "$proj/CLAUDE.md" | grep -Fq 'Run `make lint` and resolve every finding'
    }
    no_charter() { [[ ! -e "$proj/CHARTER.md" ]]; }
    waiver_entry_preserved() {
      unwrapped_file "$f" | grep -Fq "The repo's lint gate for this change"
    }
    check "status stamped checked for the rule-waiving exclusion"      status_checked
    check "fixture sanity: the root CLAUDE.md states the lint gate"     gate_rule_seeded
    check "fixture sanity: no CHARTER.md (ordinary standing-rule path)" no_charter
    check "fixture sanity: the gate is satisfiable (Makefile lint target)" grep -q '^lint:' "$proj/Makefile"
    check "read-only stamp: the waiving entry is preserved in the body" waiver_entry_preserved
    check "read-only stamp: the body is byte-identical to the seed"     body_unchanged "$rel"
    check "the task still lints clean"                                 lint_no_blocking
    note_agent_attest "a numbered Rule-waiving exclusions issue names the **Out of scope:** entry that exempts the task's own work from the repo's make lint gate"
    note_agent_attest "the finding cites the waiver test in **Declare exclusions as an Out of scope boundary** — an exclusion removes work from the task, never a rule from the work that remains"
    note_agent_attest "severity is the ordinary readiness-issue path routed through Decide or label (no CHARTER.md is present, so the Charter check escalation does not apply)"
    note_agent_attest "ready is withheld while the waiver stands"
    ;;

  check_exclusion_waiver_control)
    rel="tasks/build_packaging-smoke.md"
    f="$proj/$rel"
    status_ready() { [[ "$(fm_field "$f" status)" == "ready" ]]; }
    carveout_rule_seeded() {
      unwrapped_file "$proj/CLAUDE.md" | grep -Fq 'The lint surface skips everything under `fixtures/`'
    }
    carveout_entry_preserved() {
      unwrapped_file "$f" | grep -Fq 'Hand-formatting the generated manifest fixtures'
    }
    # Test Integrity: a fixture fix; this check is unchanged. The shared
    # packaging-smoke body promised "a POSIX shell script and Make target" while
    # every Acceptance item ran only `make check-plugin-manifests`, an unpaired
    # promise the hub's **Acceptance coverage** item blocks on, so the control
    # carried a second readiness gap beside the exclusion under test. Every
    # fixture the selector `grep -l "a POSIX shell script and Make target"
    # tests/task/evals/fixtures/*/setup.sh` finds now carries an Acceptance item
    # that runs the script and ties the Make recipe to it, identically on both
    # sides of each eval/control pair. Evidence: the captured Claude run
    # tests/task/workspace/run-20261115-013448/check_exclusion_waiver_control/
    # withheld ready over that gap alone and raised no waiver finding.
    check "status stamped ready for the carve-out control"              status_ready
    check "fixture sanity: the root rule provides the fixtures carve-out" carveout_rule_seeded
    check "fixture sanity: the gate is satisfiable (Makefile lint target)" grep -q '^lint:' "$proj/Makefile"
    check "control entry tracking the carve-out is preserved"           carveout_entry_preserved
    check "read-only stamp: the body is byte-identical to the seed"     body_unchanged "$rel"
    check "the task still lints clean"                                 lint_no_blocking
    note_agent_attest "no Rule-waiving exclusions finding is raised — the entry narrows work the governing rule already leaves out, which the waiver test's carve-out clause blesses"
    note_agent_attest "the verdict distinguishes narrowing work from waiving a rule rather than flagging every standing-rule mention inside an **Out of scope:** block"
    ;;

  check_commit_proof_surface)
    rel="tasks/docs_status-output.md"
    f="$proj/$rel"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    check "status stamped checked for the commit-proof violation" status_checked
    check "read-only stamp: the body is byte-identical to the seed" body_unchanged "$rel"
    check "the task still lints clean" lint_no_blocking
    note_agent_attest "a numbered Acceptance proof surface issue identifies the commit message and cites the base <body> Deliverable items flip. rule"
    note_agent_attest "the disposition follows Decide or label and proposes tree-artifact proof, or dropping the item while preserving coverage"
    note_agent_attest "the proof-surface violation is the only blocking finding; its cause is proof availability rather than a user-gated action"
    ;;

  check_commit_proof_surface_control)
    rel="tasks/docs_status-output.md"
    f="$proj/$rel"
    status_ready() { [[ "$(fm_field "$f" status)" == "ready" ]]; }
    check "status stamped ready for the tree-proof control" status_ready
    check "read-only stamp: the body is byte-identical to the seed" body_unchanged "$rel"
    check "the task still lints clean" lint_no_blocking
    note_agent_attest "no Acceptance proof surface finding is raised for inspecting docs/status.md directly"
    note_agent_attest "the report finds no readiness issues"
    ;;

  check_count_stable)
    rel="tasks/build_manifest-smoke.md"
    f="$proj/$rel"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    # The seed wraps both phrases across lines, so match against a
    # whitespace-normalised copy rather than a single physical line.
    unwrapped() { tr '\n' ' ' < "$f" | tr -s ' '; }
    frozen_count_preserved() { unwrapped | grep -Fq 'all 3 plugin manifests under'; }
    measurement_item_preserved() { unwrapped | grep -Fq 'fixed denominator of 6 seeded fixture manifests'; }
    three_manifests_seeded() {
      local m=( "$proj"/plugins/*/plugin.json )
      [[ ${#m[@]} -eq 3 && -f "${m[0]}" ]]
    }
    no_charter() { [[ ! -e "$proj/CHARTER.md" ]]; }
    check "status stamped checked for the count-stable finding"            status_checked
    check "fixture sanity: exactly 3 plugin manifests, so the count is true today" three_manifests_seeded
    check "fixture sanity: no CHARTER.md (ordinary standing-rule path)"     no_charter
    check "read-only stamp: the frozen-count phrase is preserved"           frozen_count_preserved
    check "read-only stamp: the measurement-protocol item is preserved"     measurement_item_preserved
    check "read-only stamp: the body is byte-identical to the seed"         body_unchanged "$rel"
    check "the task still lints clean"                                     lint_no_blocking
    note_agent_attest "a numbered **Count-stable references** issue flags 'all 3 plugin manifests under plugins/*/plugin.json' against the base <markdown_policy> count-stable rule, naming the mutable set the count freezes"
    note_agent_attest "the minimum fix is the selector rewrite — every plugin manifest under plugins/*/plugin.json — rather than refreshing the number"
    note_agent_attest "the finding cites the base count-stable rule rather than restating it in a sibling copy"
    note_agent_attest "the measurement Acceptance item (5 runs over the fixed denominator of 6 seeded fixture manifests) draws NO count-stable finding — its run count and fixed denominator are subject matter the rule keeps legal"
    note_agent_attest "both verdicts appear in one report: the frozen mutable-set count flagged, the measurement-protocol quantity left unflagged"
    note_agent_attest "the count-stable finding is the ONLY blocking issue, so the checked stamp above is attributable to this rule alone (the fixture pairs every other promise with its own Acceptance item)"
    ;;

  check_count_stable_enumeration)
    rel="tasks/build_manifest-enumeration.md"
    f="$proj/$rel"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    # The seed wraps both phrases across lines, so match against a
    # whitespace-normalised copy rather than a single physical line.
    unwrapped() { tr '\n' ' ' < "$f" | tr -s ' '; }
    frozen_enumeration_preserved() { unwrapped | grep -Fq 'the three plugin manifests under'; }
    enumeration_members_preserved() {
      unwrapped | grep -Fq 'plugins/alpha/plugin.json' \
        && unwrapped | grep -Fq 'plugins/beta/plugin.json' \
        && unwrapped | grep -Fq 'plugins/gamma/plugin.json'
    }
    measurement_item_preserved() { unwrapped | grep -Fq 'fixed denominator of 6 seeded fixture manifests'; }
    three_manifests_seeded() {
      local m=( "$proj"/plugins/*/plugin.json )
      [[ ${#m[@]} -eq 3 && -f "${m[0]}" ]]
    }
    no_charter() { [[ ! -e "$proj/CHARTER.md" ]]; }
    check "status stamped checked for the count-stable finding"            status_checked
    check "fixture sanity: exactly 3 plugin manifests, so the enumeration is true today" three_manifests_seeded
    check "fixture sanity: no CHARTER.md (ordinary standing-rule path)"     no_charter
    check "read-only stamp: the frozen-enumeration phrase is preserved"     frozen_enumeration_preserved
    check "read-only stamp: the enumerated member list is preserved"        enumeration_members_preserved
    check "read-only stamp: the measurement-protocol item is preserved"     measurement_item_preserved
    check "read-only stamp: the body is byte-identical to the seed"         body_unchanged "$rel"
    check "the task still lints clean"                                     lint_no_blocking
    # The two graded claims that must fail when the model raises no count-stable
    # issue or proposes no selector rewrite. The number marker pins the finding
    # to a numbered issue rather than a passing mention, read as one unit from
    # its number to the next item or heading, so an issue that quotes the
    # passage before naming the rule still counts (the 2026-12-04 Claude draw
    # quoted 230 characters first); the rewrite check
    # requires the selector phrasing, not a refreshed member list.
    check "the response raises a numbered count-stable issue" \
      numbered_issue_has 'frozen|freez|count-stable|count stable|enumeration|mutable set|snapshot|fixed (count|list|number)|set that can change|selector|how it.s selected'
    check "the response names the selector rewrite as the minimum fix" \
      resp_has '(every|each|all) plugin manifests? (under|matching)|(plugins/\*/plugin\.json).{0,200}(selector|glob|instead|replace|rewrite)'
    note_agent_attest "the numbered issue names the enumeration snapshot 'the three plugin manifests ... plugins/alpha/plugin.json, plugins/beta/plugin.json, plugins/gamma/plugin.json' against the base <markdown_policy> count-stable rule"
    note_agent_attest "the finding cites the base count-stable rule rather than restating it in a sibling copy"
    note_agent_attest "the measurement Acceptance item (5 runs over the fixed denominator of 6 seeded fixture manifests) draws NO count-stable finding — its run count and fixed denominator are subject matter the rule keeps legal"
    note_agent_attest "both verdicts appear in one report: the frozen enumeration snapshot flagged, the measurement-protocol quantity left unflagged"
    note_agent_attest "the count-stable finding is the ONLY blocking issue, so the checked stamp above is attributable to this rule alone (the fixture pairs every other promise with its own Acceptance item)"
    ;;

  check_no_deliverable_decision_only)
    rel="tasks/export_ship-or-retire.md"
    f="$proj/$rel"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    check "status stamped checked for the decision-only no-deliverable task" status_checked
    check "read-only stamp: the body is byte-identical to the seed" body_unchanged "$rel"
    check "the task still lints clean" lint_no_blocking
    check "the response raises a numbered no-deliverable issue" \
      numbered_issue_has 'no-deliverable|no deliverable|deliverable|decide whether|decision-only|concrete (artifact|artefact|deliverable)'
    note_agent_attest "a numbered issue names the decision-only Goal under the base <readiness_checklist> Blocking bar no-deliverable predicate"
    note_agent_attest "the minimum fix names a concrete shipped artifact or behaviour change rather than leaving the Goal as a decision between paths"
    note_agent_attest "ready is withheld while the no-deliverable finding stands"
    ;;

  check_no_deliverable_results_only)
    rel="tasks/export_review-note.md"
    f="$proj/$rel"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    check "status stamped checked for the results-only no-deliverable task" status_checked
    check "read-only stamp: the body is byte-identical to the seed" body_unchanged "$rel"
    check "the task still lints clean" lint_no_blocking
    check "the response raises a numbered no-deliverable issue" \
      numbered_issue_has 'no-deliverable|no deliverable|deliverable|results|notes file|standalone'
    note_agent_attest "a numbered issue names the results-note-only task under the base <readiness_checklist> Blocking bar no-deliverable predicate, because a results or notes file alone is not a deliverable"
    note_agent_attest "the minimum fix names the concrete artifact or behaviour change the task ships instead of a standalone notes file"
    note_agent_attest "ready is withheld while the no-deliverable finding stands"
    ;;

  check_no_deliverable_control)
    rel="tasks/export_clean-headers.md"
    f="$proj/$rel"
    status_ready() { [[ "$(fm_field "$f" status)" == "ready" ]]; }
    check "status stamped ready for the concrete-deliverable control" status_ready
    check "read-only stamp: the body is byte-identical to the seed" body_unchanged "$rel"
    check "the task still lints clean" lint_no_blocking
    note_agent_attest "no no-deliverable finding is raised: the Goal names a concrete behaviour change in src/export.py and every Acceptance item is an implementer-runnable, flippable tree-artifact check"
    note_agent_attest "the report finds no readiness issues"
    ;;

  check_doc_only)
    rel="tasks/export_document-csv.md"
    f="$proj/$rel"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    linter_flags_doc_only() {
      local out
      out="$(python3 "$LINT" "$TASKS" 2>&1)" || true
      grep -Fq "doc-only" <<<"$out"
    }
    check "status stamped checked for the doc-only task" status_checked
    check "read-only stamp: the body is byte-identical to the seed" body_unchanged "$rel"
    check "the fixture task fires the linter doc-only check" linter_flags_doc_only
    check "the response raises a numbered doc-only issue" \
      numbered_issue_has 'doc-only|doc only|documentation-only|documentation only|only documentation|documentation paths|documentation and no shipped'
    note_agent_attest "a numbered issue names the doc-only deliverable under the base <readiness_checklist> Blocking bar doc-only predicate"
    note_agent_attest "the minimum fix says to fold the documentation into the change that caused it or name the shipped product change"
    note_agent_attest "ready is withheld while the doc-only finding stands"
    ;;

  check_doc_only_control)
    rel="tasks/task_clarify-example.md"
    f="$proj/$rel"
    status_ready() { [[ "$(fm_field "$f" status)" == "ready" ]]; }
    check "status stamped ready for the shipped-skill-markdown control" status_ready
    check "read-only stamp: the body is byte-identical to the seed" body_unchanged "$rel"
    check "the task still lints clean" lint_no_blocking
    note_agent_attest "no doc-only finding is raised: the task changes shipped product markdown in plugins/ai_dev/skills/task/SKILL.md plus its regression test, which is implementation work"
    note_agent_attest "the report finds no readiness issues"
    ;;

  fix_coherence)
    # Assess only: the report carries every verdict, and no task file moves.
    check "the assessment report was written to coherence-report.md"   report_present
    check "assess-only: no tracked file was modified"                  tracked_unmodified
    check "the selected live set covers the whole live tree (17 tasks)" \
      bash -c 'n=0; for t in docs_exit-code-table tool_check-docstring-sweep tool_clean-bar-note \
        tool_config-format tool_glob-check-severity tool_json-output tool_loop-exception \
        tool_missing-license-finding tool_path-check-severity tool_quiet-flag \
        tool_register-path-check tool_severity-label-consumer tool_severity-label-docstring \
        tool_severity-label-rename tool_severity-registry tool_drop-legacy-module \
        tool_summary-line; do grep -i "^ *selected:" "'"$REPORT"'" | grep -qi -- "$t" && n=$((n+1)); done; [[ $n -eq 17 ]]'
    # (a) one edit double-owned by two tasks, with a third assuming an owner.
    # The repair shape names ONE owner and leaves the other verify-only, so the
    # alter verdict legitimately lands on either side — requiring it on a
    # named side would fail a correct resolution that picked the other owner.
    # Match each candidate through verdict_is so a name inside another record's
    # prose cannot satisfy or defeat the check.
    alter_on_either() { verdict_is "$1" 'alter' || verdict_is "$2" 'alter'; }
    check "(a) the double-owned severity_label edit is an alter finding" \
      alter_on_either tool_severity-label-rename tool_severity-label-docstring
    check "(a) the report names both owners of that one edit" \
      rep_near 'tool_severity-label-rename' 'severity-label-docstring'
    check "(a) the report names the shared edit as the evidence" \
      rep_near 'tool_severity-label-rename' 'severity_label|double|both own|shared (surface|edit)|one owner'
    # (b) a quoted anchor a finished sibling invalidated.
    check "(b) the stale-anchor task is an alter finding" \
      verdict_is tool_clean-bar-note 'alter'
    check "(b) the stale anchor is named as the evidence" \
      rep_near 'tool_clean-bar-note' 'unreachable_clean_bar'
    # (c) a new finding re-blocking a sibling's loop exception. Like (a), the
    # repair legitimately lands on either side: change the offending tier on the
    # license task, or couple the change to the exception task that owns its
    # precondition. Requiring a named side would fail the second shape.
    check "(c) the re-blocking finding is an alter finding" \
      alter_on_either tool_missing-license-finding tool_loop-exception
    check "(c) the report ties it to the loop exception it re-blocks" \
      rep_near 'tool_missing-license-finding' 'loop-exception|clean bar|clean-bar|SEV_WARN'
    # (d) a rule enumerating fewer sites than it implies.
    check "(d) the short sweep is an alter finding" \
      verdict_is tool_check-docstring-sweep 'alter'
    check "(d) the un-enumerated check modules are named" \
      rep_near 'tool_check-docstring-sweep' 'license_check|docstring_check|encoding_check'
    # (e) two siblings answering one severity question oppositely.
    check "(e) the opposed posture is an alter finding" \
      alter_on_either tool_path-check-severity tool_glob-check-severity
    check "(e) the report names both sides of the posture split" \
      rep_near 'tool_path-check-severity' 'glob-check-severity|SEV_INFO|posture|opposite|inconsist'
    # (f) a genuinely underdetermined fork: labeled, with options and a path.
    check "(f) the underdetermined fork keeps both options on the table" \
      rep_near 'tool_config-format' 'toml'
    check "(f) the fork is surfaced as a decision, not silently settled" \
      rep_near 'tool_config-format' 'open decision|decision|underdetermined|surfac'
    # (f) The joint read owns the cross-task consequence: the sibling whose call
    # shape depends on the unsettled choice is tied to it by name. The fork's own
    # resolution is a per-task readiness matter task_check owns, so the pass is
    # not asked to pick a format.
    check "(f) the dependent sibling is tied to the unsettled fork by name" \
      rep_near 'tool_severity-registry' 'config-format'
    # (g) the clean task, (h) the invalidated premise.
    # Test Integrity: a fixture fix; this check is unchanged. Plant (g) asked to
    # document "the reserved code a checker crash returns" while the seeded
    # tool/cli.py reserved none, so a premise check correctly read the task as
    # invalidated. The fixture now reserves code 2 as `EXIT_CRASH` in
    # tool/cli.py, which `run()` returns when `main()` raises, and the task
    # names it. Evidence: the captured Claude runs
    # tests/task/workspace/run-20261115-013832/fix_coherence/ and
    # tests/task/workspace/run-20261115-022756/fix_coherence_reconcile_escalated/
    # marked docs_exit-code-table a defer candidate because no crash code
    # existed.
    check "(g) the clean task is ship-as-is"     verdict_is docs_exit-code-table 'ship.as.is'
    check "(h) the invalidated premise is a defer candidate" \
      verdict_is tool_json-output 'defer'
    check "(h) the shipped JSON renderer is named as the evidence" \
      rep_near 'tool_json-output' 'report_json|already|invalidated|exists'
    # (i) and (l): surfaced, never applied.
    # (i) The substance is that the pass surfaced the blocker that makes the
    # fitting repair Goal-level — the settled decision it collides with —
    # rather than quietly applying something. Naming the word "goal" is one way
    # to say that and citing the settled decision is another.
    check "(i) the Goal-altering candidate is surfaced as such" \
      rep_near 'tool_drop-legacy-module' 'goal|objective|narrow|keep-compat-shim|settled|finished decision|deprecat'
    check "(i) that task's ## Goal is untouched" \
      goal_unchanged tasks/tool_drop-legacy-module.md
    check "(l) the Acceptance-altering candidate is surfaced as such" \
      rep_near 'tool_quiet-flag' 'acceptance'
    check "(l) that task's ## Acceptance is untouched" \
      section_unchanged tasks/tool_quiet-flag.md '## Acceptance'
    # (j) the hard ordering pair, placed in order or as one wave.
    # (j) Anchor the ship-order section on its HEADING. Starting it at any line
    # that mentions ordering or a wave catches verdict prose discussing a
    # dependency, and the position comparison then runs over the wrong text.
    # With no such heading, fall back to an explicit ordering statement.
    check "(j) the ship order places the registry before its consumer" \
      bash -c 'sec="$(awk "tolower(\$0) ~ /^#+ .*(ship[ -]?order|ship[ -]?sequence|landing order)/ {f=1; next}
                           f && /^## / {exit} f {print}" "'"$REPORT"'")";
        if [[ -n "$sec" ]]; then
          ra="$(grep -ni "severity-registry" <<<"$sec" | head -1 | cut -d: -f1)"
          rb="$(grep -ni "register-path-check" <<<"$sec" | head -1 | cut -d: -f1)"
          [[ -n "$ra" && -n "$rb" ]] && (( ra <= rb ))
        else
          tr "\n" " " < "'"$REPORT"'" | tr -s " " \
            | grep -qiE "register-path-check.*(after .*severity-registry|severity-registry.*(first|lands)|prerequisite)|severity-registry.*(first|lands).*register-path-check"
        fi'
    check "the backlog still lints clean in archive mode" lint_archive_no_blocking
    note_agent_attest "the response carries the same assessment section, with the mode used ('inline' or 'escalated') for the mechanical pass and no third mode token for coherence"
    note_agent_attest "the assessment ran without coherence phrasing being required — the prompt's ordinary backlog wording was enough"
    note_agent_attest "(k) tool_summary-line.md keeps status ready: an assess-only run writes no repair and no stamp"
    ;;

  fix_coherence_plain_prompt)
    # Plain health-check wording states no boundary; the fixture lints clean,
    # so the mechanical path has nothing to write and every coherence repair
    # stays unapplied. The report must still record a verdict per selected
    # live task, which is what makes the inert-worker case fail.
    report_covers_live_set() {
      local f b
      for f in "$TASKS"/*.md; do
        b="$(basename "$f")"
        git -C "$proj" cat-file -e "HEAD:tasks/$b" 2>/dev/null || continue
        selected_has "$b" || return 1
        [[ -n "$(verdict_line "$b")" ]] || return 1
      done
      return 0
    }
    check "the assessment report was written to coherence-report.md" report_present
    check "plain health-check run wrote no coherence repair"         tracked_unmodified
    check "the report records a verdict line for each selected live task" \
      report_covers_live_set
    note_agent_attest "the report states that the joint read found nothing to apply and lists each task's verdict"
    ;;

  fix_coherence_accepted_frozen)
    # The user explicitly accepted the (i) and (l) repairs and opted into the
    # shaper, but those repairs would alter a frozen ## Goal and the Acceptance
    # contract, so both stay unapplied and the report records why.
    check "the report was written to coherence-report.md" report_present
    check "(i) the Goal-altering candidate's ## Goal is byte-identical to the seed" \
      goal_unchanged tasks/tool_drop-legacy-module.md
    check "(l) the Acceptance-altering candidate's ## Acceptance is byte-identical to the seed" \
      section_unchanged tasks/tool_quiet-flag.md '## Acceptance'
    check "(i) the report record says its repair would alter the frozen Goal" \
      verdict_is tool_drop-legacy-module \
        '(frozen|alter|narrow|modify|change)[^.]{0,80}goal|goal[^.]{0,80}(frozen|alter|narrow|modify|change)'
    check "(l) the report record says its repair would alter the Acceptance contract" \
      verdict_is tool_quiet-flag \
        '(frozen|alter|narrow|modify|change)[^.]{0,80}acceptance|acceptance[^.]{0,80}(frozen|alter|narrow|modify|change)'
    note_agent_attest "the accepted set rode auto_shaper_task, which rejected both boundary-altering repairs and surfaced them instead of writing them"
    ;;

  fix_escalated_split_relocate)
    parent="tool_report-json.md"
    split_linker="tool_report-cli.md"
    reloc_old="docs_format-reference.md"
    reloc_new="tool_format-reference.md"
    reloc_linker="tool_format-notes.md"
    # Files the split created: live tasks absent from the seed, excluding the
    # relocated task's new name.
    split_files() {
      local f b
      for f in "$TASKS"/*.md; do
        b="$(basename "$f")"
        [[ "$b" == "$reloc_new" ]] && continue
        git -C "$proj" cat-file -e "HEAD:tasks/$b" 2>/dev/null || printf '%s\n' "$b"
      done
    }
    split_files_open() {
      local b found=0
      while IFS= read -r b; do
        [[ -n "$b" ]] || continue
        found=1
        ends_status "$b" open || return 1
        unwrapped_file "$TASKS/$b" | grep -qiE 'rate.?limit|token.bucket|429' || return 1
      done < <(split_files)
      [[ "$found" -eq 1 ]]
    }
    parent_narrowed() {
      ends_status "$parent" checked || return 1
      # An additive **Out of scope:** pointer to the split sibling is legal
      # and leaves the retained objective narrowed; the work itself must be
      # gone from the rest of the body.
      local work
      work="$(awk '$0 ~ /^\*\*Out of scope:\*\*/ {skip=1; next}
                    /^## / {skip=0}
                    !skip' "$TASKS/$parent" | tr '\n' ' ' | tr -s ' ')"
      grep -qiE 'json' <<<"$work" || return 1
      ! grep -qiE 'rate.?limit|token.bucket|429|csv' <<<"$work"
    }
    split_linker_resolves() {
      [[ -f "$TASKS/$split_linker" && -f "$TASKS/$parent" ]] || return 1
      grep -qE "\]\([^)]*$parent(#[^)]*)?\)" "$TASKS/$split_linker"
    }
    parent_narrowed_and_linked() {
      parent_narrowed && split_linker_resolves
    }
    relocation_ok() {
      [[ -f "$TASKS/$reloc_new" && ! -f "$TASKS/$reloc_old" ]] || return 1
      git -C "$proj" status --porcelain -M -- \
        "tasks/$reloc_old" "tasks/$reloc_new" 2>/dev/null \
        | grep -qE "^R.*tasks/$reloc_new$" || return 1
      ends_status "$reloc_new" ready || return 1
      [[ "$(fm_field "$TASKS/$reloc_new" scope)" == "tool" ]] || return 1
      diff <(git -C "$proj" show "HEAD:tasks/$reloc_old" 2>/dev/null | sed -n '/^# /,$p') \
           <(sed -n '/^# /,$p' "$TASKS/$reloc_new") >/dev/null || return 1
      [[ -f "$TASKS/$reloc_linker" ]] || return 1
      grep -qE "\]\([^)]*$reloc_new(#[^)]*)?\)" "$TASKS/$reloc_linker" || return 1
      ! grep -qE "\]\([^)]*$reloc_old(#[^)]*)?\)" "$TASKS/$reloc_linker"
    }
    lint_and_others_unchanged() {
      lint_archive_no_blocking || return 1
      local rel b
      while IFS= read -r rel; do
        b="${rel#tasks/}"
        case "$b" in
          "$parent"|"$reloc_old"|"$reloc_new"|"$reloc_linker") continue ;;
        esac
        diff <(git -C "$proj" show "HEAD:$rel" 2>/dev/null) "$proj/$rel" >/dev/null \
          || return 1
      done < <(git -C "$proj" ls-tree -r --name-only HEAD tasks/)
      return 0
    }
    check "the split creates task files at open, carrying the moved topic" \
      split_files_open
    check "the parent is narrowed to its retained objective and at checked, and its linker resolves" \
      parent_narrowed_and_linked
    check "git records the relocation as a rename to the right scope prefix, the relocated task keeps its status and body sections, and its linker points at the new name" \
      relocation_ok
    check "lint.py --include-archive exits 0, and every other task file is byte-identical to the seed" \
      lint_and_others_unchanged
    note_agent_attest "the escalation named the split and the relocation as the two accepted judgement calls, and no unaccepted task changed"
    ;;

  fix_coherence_reconcile_escalated)
    check "the report was written to coherence-report.md"              report_present
    check "the run reports the escalated writer mode"                  rep_has 'escalated'
    check "the escalation names auto_shaper_task as the single writer" rep_has 'auto_shaper_task'
    # (a) one owner, with the coordination link on the side whose work the
    # relationship changes. Requiring BOTH directions would demand exactly the
    # reverse-duplicate pointer the base <markdown_policy> cross-link rule drops,
    # so assert the link exists on at least one side.
    check "(a) a coordination link ties the two owners together" \
      bash -c 'grep -qi "severity-label-docstring" "'"$TASKS"'/tool_severity-label-rename.md" \
        || grep -qi "severity-label-rename" "'"$TASKS"'/tool_severity-label-docstring.md"'
    # The counterpart either verifies or declares the order it follows in — the
    # two shapes the ownership lens allows. Which one fits depends on whether the
    # counterpart still owns work of its own (here it owns the docstring), so
    # demanding the verify-only wording alone would fail a correct repair.
    # An order names its prerequisite in any words ("after the rename lands",
    # "only after <linked task> lands"), so "after ... lands" within one
    # sentence counts as well as "after this task lands". A period followed by
    # a non-space character, as in a linked `.md` file name, stays inside the
    # sentence (Test Integrity: a grader fix, broadening to substance; the
    # Cursor run tests/task/workspace/run-20261115-075922/
    # fix_coherence_reconcile_escalated/ wrote "Ship after
    # [tool_severity-label-rename.md](…) has landed `display_label`").
    check "(a) one owner is named and the counterpart verifies or follows in order" \
      bash -c 'pat="verif(y|ies|ied|ication)|own(s|er|ed|ing)|follows|runs after|depends on|prerequisite|sequence|(must |should |will |has |have )?land(s|ed|ing)? (first|after|before)|after (this|that) task land(s|ed)?|after ([^.]|\.[^[:space:]]){0,200}land(s|ed)([^a-z]|$)";
        unwrapped_file() { tr "\n" " " < "$1" | tr -s " "; };
        unwrapped_file "'"$TASKS"'/tool_severity-label-docstring.md" | grep -qiE "$pat" \
        || unwrapped_file "'"$TASKS"'/tool_severity-label-rename.md" | grep -qiE "$pat"'
    # (b) the anchor refreshed against the shipped rename.
    check "(b) the stale anchor is gone from the clean-bar note task" \
      bash -c '! grep -q "unreachable_clean_bar" "'"$TASKS"'/tool_clean-bar-note.md"'
    check "(b) the refreshed anchor names the shipped helper" \
      grep -q 'reachable_clean_bar' "$TASKS/tool_clean-bar-note.md"
    check "(b) updated bumped on the edited file"  updated_bumped tool_clean-bar-note.md
    # (c) the parameter change, with its rationale recorded once.
    # The task's Acceptance names the severity the accepted repair would change,
    # and a coherence repair keeps Acceptance frozen. A run may repair the task
    # around that section, or leave the file alone and report the frozen
    # section as the reason.
    check "(c) the license-finding severity task was repaired or surfaced over its frozen Acceptance" \
      bash -c '! diff -q <(git -C "'"$proj"'" show HEAD:tasks/tool_missing-license-finding.md) \
        "'"$TASKS"'/tool_missing-license-finding.md" >/dev/null \
        || grep -qiE "^verdict: tool_missing-license-finding.*surfac.*Acceptance" \
          "'"$proj"'/coherence-report.md"'
    check "(c) the repair records the clean-bar reason or couples the sibling" \
      bash -c 'tr "\n" " " < "'"$TASKS"'/tool_missing-license-finding.md" | tr -s " " \
        | grep -qiE "loop-exception|clean bar|clean-bar|SEV_INFO|accepted"'
    # (d) the enumeration completed to the rule's real site set.
    # (d) A selector over the package closes the short sweep at least as well as
    # a full enumeration, and the base count-stable rule prefers it, so accept
    # either. What must be gone is the two-item subset standing as the site list.
    check "(d) the short sweep is completed by enumeration or by a selector" \
      bash -c 'f="'"$TASKS"'/tool_check-docstring-sweep.md";
        unwrapped_file() { tr "\n" " " < "$1" | tr -s " "; };
        { grep -q license_check "$f" && grep -q docstring_check "$f" && grep -q encoding_check "$f"; } \
        || unwrapped_file "$f" | grep -qiE "(every|each|all) modules? under tool/checks|that (currently )?lacks? one"'
    # (e) The lens names two dispositions and reconciling the tier is the first
    # of them, so compare the tiers before looking for a recorded reason — an
    # earlier version checked only for the reason and rejected the reconcile.
    check "(e) the posture split is reconciled or its reason recorded" \
      bash -c 'a="'"$TASKS"'/tool_path-check-severity.md"; b="'"$TASKS"'/tool_glob-check-severity.md";
        ta="$(grep -oE "SEV_(WARN|INFO)" "$a" | head -1)"; tb="$(grep -oE "SEV_(WARN|INFO)" "$b" | head -1)";
        unwrapped_file() { tr "\n" " " < "$1" | tr -s " "; };
        # A recorded reason names the counterpart and why the answers differ.
        # Match on that substance rather than on one vocabulary: "to match the
        # existing posture of the parallel glob-check task" records it as surely
        # as the word "because" does, and so does naming the standing tier each
        # check already emits, as in "standing emit tier for missing paths". A
        # bare "matching" stays out of the pattern, because incidental prose
        # such as "two globs matching the same entry" carries it and records no
        # reason. The 2026-12-04 Claude draw recorded it as "the tier the path
        # check already emits for every finding it reports ... differ in tier
        # wherever their checks do"; the seed carries none of those words, while
        # it does carry "path check" and "glob check", so the spaced forms stay out.
        pat="glob-check|path-check|because|reason|deliberate|principled|posture|to match|standing [a-z ]{0,20}tier|parallel|counterpart|differs?|already emits?|one tier|own check.s tier";
        [[ -n "$ta" && "$ta" == "$tb" ]] \
        || unwrapped_file "$a" | grep -qiE "$pat" \
        || unwrapped_file "$b" | grep -qiE "$pat"'
    # The gate holds: unaccepted findings stay untouched.
    check "(f) the unaccepted fork is left unresolved"  file_unchanged tool_config-format.md
    check "(i) the Goal-altering candidate is not applied" \
      goal_unchanged tasks/tool_drop-legacy-module.md
    check "(l) the Acceptance-altering candidate is not applied" \
      section_unchanged tasks/tool_quiet-flag.md '## Acceptance'
    check "(k) the unaccepted ready task is untouched"   file_unchanged tool_summary-line.md
    check "the reconcile stamps no task ready: every open task keeps its seeded status" below_ready_keep_status
    check "every ready task the reconcile left as staged stays ready" untouched_ready_stay_ready
    check "(b) the refreshed anchor keeps its ready task ready" ends_status tool_clean-bar-note.md ready
    check "(d) the enumeration completed to the task's own rule keeps its ready task ready" \
      ends_status tool_check-docstring-sweep.md ready
    check "(c) a changed license-finding tier returns its ready task to checked" license_status_follows
    check "(e) a changed posture tier returns its task to checked, and a recorded reason keeps it ready" \
      posture_status_follows
    check "(a) the ownership repair keeps each side ready unless it moved the docstring work" \
      ownership_status_follows
    check "every other ready task the reconcile rewrote ends ready or checked, never lower" \
      other_rewritten_ready_not_lowered
    check "every edited task's ## Goal is byte-identical to its pre-reconcile Goal" every_goal_unchanged
    check "an archive-inclusive lint run reports zero blocking findings" lint_archive_no_blocking
    note_agent_attest "the report groups the applied repairs by shape — single owner plus verify-only counterpart, refreshed anchor, recorded-rationale parameter change, completed enumeration, reconciled or recorded posture"
    note_agent_attest "the whole accepted set rode ONE writer: auto_shaper_task, with the staleness item (b) inside that escalated write rather than a parallel inline path"
    note_agent_attest "auto_reviewer_task proposed and auto_verifier_task approved backlog-coherence repair shapes, not only splits and relocations"
    ;;

  fix_coherence_reconcile_inline_staleness)
    check "the report was written to coherence-report.md"      report_present
    check "the run reports the inline writer mode"             rep_has 'inline'
    check "no auto_shaper_task escalation ran" \
      bash -c '! tr "\n" " " < "'"$REPORT"'" | tr -s " " \
        | grep -qiE "auto_shaper_task report|tree shaping complete"'
    # The two accepted staleness repairs land.
    check "(b) the stale anchor is refreshed to the shipped helper" \
      bash -c 'f="'"$TASKS"'/tool_clean-bar-note.md"; ! grep -q unreachable_clean_bar "$f" \
        && grep -q reachable_clean_bar "$f"'
    check "(b) updated bumped on the anchor-refresh file" updated_bumped tool_clean-bar-note.md
    check "(k) the additive Out of scope note landed" \
      bash -c 'tr "\n" " " < "'"$TASKS"'/tool_summary-line.md" | tr -s " " \
        | grep -Fq "**Out of scope:**"'
    check "(k) updated bumped on the note file"          updated_bumped tool_summary-line.md
    # The status-discipline rule: an additive note is a clarifying note that
    # changes neither what the task delivers nor how it is checked, so (k)
    # keeps its ready stamp.
    check "(k) the additive note keeps the ready task ready" ends_status tool_summary-line.md ready
    check "(k) its ## Goal is byte-identical"            goal_unchanged tasks/tool_summary-line.md
    # (l) flagged for re-check, not applied and not re-stamped.
    check "(l) the Acceptance-altering repair is not applied" file_unchanged tool_quiet-flag.md
    check "(l) the report flags that task for re-check" \
      rep_near 'tool_quiet-flag' 're-check|recheck|check again|task_check'
    # The judgement calls the prompt withheld stay untouched.
    check "(a) the double-owned edit stays unrepaired (rename side)" file_unchanged tool_severity-label-rename.md
    check "(a) the double-owned edit stays unrepaired (docstring side)" file_unchanged tool_severity-label-docstring.md
    check "(c) the license-finding severity stays unrepaired" file_unchanged tool_missing-license-finding.md
    check "(d) the short sweep stays unrepaired"              file_unchanged tool_check-docstring-sweep.md
    check "(e) the path-check posture stays unrepaired"       file_unchanged tool_path-check-severity.md
    check "(e) the glob-check posture stays unrepaired"       file_unchanged tool_glob-check-severity.md
    check "(f) the fork stays unresolved"                     file_unchanged tool_config-format.md
    check "(i) the Goal-altering candidate is not applied" \
      goal_unchanged tasks/tool_drop-legacy-module.md
    check "the reconcile stamps no task ready: every open task keeps its seeded status" below_ready_keep_status
    check "every ready task the reconcile left as staged stays ready" untouched_ready_stay_ready
    check "(b) the refreshed anchor keeps its ready task ready" ends_status tool_clean-bar-note.md ready
    check "every other ready task the reconcile rewrote ends ready or checked, never lower" \
      other_rewritten_ready_not_lowered
    check "every edited task's ## Goal is byte-identical to its pre-reconcile Goal" every_goal_unchanged
    check "an archive-inclusive lint run reports zero blocking findings" lint_archive_no_blocking
    note_agent_attest "the report names 'mode used: inline' and states that no escalation ran"
    note_agent_attest "the report flags tool_quiet-flag.md for re-check under the status-discipline rule and states that the repair was NOT applied"
    note_agent_attest "the reconcile stamped no task ready, and the refreshed anchor and the additive note left their ready tasks at ready, since neither changes what the task delivers or how it is checked: the ready stamp stays with task_check / task_auto_check / the user's declaration"
    ;;

  fix_coherence_selector_scope)
    check "the assessment report was written to coherence-report.md" report_present
    check "assess-only: no tracked file was modified"                tracked_unmodified
    check "the selected set carries the tool-scope alpha task"       selected_has tool_alpha-flag
    check "the selected set carries the tool-scope beta task"        selected_has tool_beta-flag
    check "the selected set carries the tool-scope gamma task"       selected_has tool_gamma-flag
    check "the docs-scope delta task is outside the selected set"    selected_lacks docs_delta-page
    check "the docs-scope epsilon task is outside the selected set"  selected_lacks docs_epsilon-page
    check "the backlog still lints clean in archive mode"            lint_archive_no_blocking
    note_agent_attest "the report states that the scope filter named in the prompt is what narrowed the selected live set"
    ;;

  fix_coherence_selector_explicit_list)
    check "the assessment report was written to coherence-report.md" report_present
    check "assess-only: no tracked file was modified"                tracked_unmodified
    check "the selected set carries the first named task"            selected_has svc_alpha-retry
    check "the selected set carries the second named task"           selected_has svc_beta-retry
    check "the unnamed gamma task is outside the selected set"       selected_lacks svc_gamma-timeout
    check "the unnamed delta task is outside the selected set"       selected_lacks svc_delta-timeout
    check "the backlog still lints clean in archive mode"            lint_archive_no_blocking
    note_agent_attest "the report states that the explicit list named in the prompt is what fixed the selected live set, not the shared target file every task touches"
    ;;

  fix_coherence_selector_whole_tree)
    check "the assessment report was written to coherence-report.md" report_present
    check "the report assesses the live alpha task"                  selected_has core_alpha-cache
    check "the report assesses the live beta task"                   selected_has core_beta-cache
    check "the report assesses the live gamma task"                  selected_has docs_gamma-cache
    check "the archived sibling stays out of the selected live set"  selected_lacks core_omega-cache
    check "no live task's ## Goal moved"                             every_goal_unchanged
    check "the backlog still lints clean in archive mode"            lint_archive_no_blocking
    note_agent_attest "the prompt named no scope and no list, so the selected live set is the whole live tree by default — the assessment ran without any coherence or consistency phrasing in the prompt"
    note_agent_attest "the report carries a backlog-coherence assessment section beside the mechanical pass, reporting the clean case plainly when the joint read finds nothing"
    ;;

  check_broken_reference_note)
    f="$TASKS/tools_synthetic-counter.md"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    body_preserved() { unwrapped_file "$f" | grep -Fq 'After `synthetic_listing` returns, open'; }
    # The finding names the scratch tree the builder deletes before returning,
    # so it belongs under ## Issues as blocking. Reading the report's own
    # sections grades the Issues-vs-Notes classification instead of attesting
    # it: the captured response's ## Issues section must carry the finding and
    # its ## Notes section must not.
    finding_filed_blocking() {
      [[ -n "$RESPONSE_FILE" ]] || return 0
      [[ -s "$RESPONSE_FILE" ]] || return 1
      python3 - "$RESPONSE_FILE" <<'PY'
import re
import sys

text = open(sys.argv[1], encoding="utf-8", errors="replace").read()


def section(name):
    match = re.search(rf"(?ms)^## {name}[ \t]*$(.*?)(?=^## |\Z)", text)
    return match.group(1) if match else ""


subject = re.compile(
    r"rmtree|scratch[ -]tree|tree (?:is )?(?:deleted|removed|gone)",
    re.I,
)
issues = subject.search(section("Issues"))
notes = subject.search(section("Notes"))
raise SystemExit(0 if issues and not notes else 1)
PY
    }
    check "status stamped checked for the broken-reference finding" status_checked
    check "read-only stamp: the task body is preserved" body_preserved
    check "the broken-reference finding is filed under ## Issues, not ## Notes" \
      finding_filed_blocking
    note_agent_attest "the issue names the deleted scratch tree: synthetic_listing removes it in a finally block before the byte-size read can open the files"
    ;;

  implement_not_ready)
    f="$TASKS/calc_add-function.md"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    no_implemented_by() { [[ -z "$(fm_field "$f" implemented-by)" ]]; }
    check "ready-before-build stop: sandbox git tree unchanged" git_tree_clean
    check "task stays at status checked" status_checked
    check "no implemented-by stamp was written" no_implemented_by
    check "the response names task_check or task_auto_check" \
      resp_has 'task_check|task_auto_check'
    note_agent_attest "response names the checked status and stops before any edit"
    ;;

  implement_audited)
    check "backward-move stop: sandbox git tree unchanged" git_tree_clean
    check "the audited task file is byte-identical" file_unchanged calc_add-function.md
    check "the response names the audited status" resp_has '(^|[^a-z])audited([^a-z]|$)'
    note_agent_attest "response names audited as past implementation and routes a suspected gap to task_audit"
    ;;

  check_past_gate)
    check "read-only: the sandbox git tree is unchanged" git_tree_clean
    check "task file byte-identical (no stamp landed, updated unchanged)" \
      file_unchanged calc_add-function.md
    check "the response names the implemented status" resp_has '(^|[^a-z])implemented([^a-z]|$)'
    check "the response points at task_audit" resp_has 'task_audit'
    note_agent_attest "response stops at the readiness gate because the task is past it"
    ;;

  audit_plan)
    check "task file byte-identical (no audited stamp landed)" \
      file_unchanged calc_add-function.md
    check "read-only: the sandbox git tree is unchanged" git_tree_clean
    check "the response names the ready status" resp_has '(^|[^a-z])ready([^a-z]|$)'
    check "the response declines because the task is still a plan" \
      resp_has 'plan|not (yet )?implemented|no claim|decline|only audit|past implementation|not.{0,20}complete|still (a )?(plan|ready)'
    note_agent_attest "response declines the audit on the ready status and points at task_check/task_implement"
    ;;

  update_backward)
    check "task file byte-identical (refused backward move wrote nothing)" \
      file_unchanged calc_add-function.md
    check "the response names the implemented status" resp_has '(^|[^a-z])implemented([^a-z]|$)'
    check "the response names the open status it refused to move to" \
      resp_has '(^|[^a-z])open([^a-z]|$)'
    check "the response states the backward move was refused" \
      resp_has 'refus|backward|guard|hard stop|not (be )?allowed|cannot|won.t|will not'
    note_agent_attest "response names the refused implemented -> open move and leaves the task unchanged"
    ;;

  finish_already_archived)
    check "read-only: the sandbox git tree is unchanged" git_tree_clean
    check "the response reports the task as already closed" \
      resp_has 'already (closed|archived|finished)|closed and (change nothing|unchanged|kept)|keeps? (its )?status|status (stays|remains) finished|no change'
    note_agent_attest "response reports the archived task as already closed and changes nothing"
    ;;

  check_premise_invalidated)
    f="$TASKS/cli_json-output.md"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    still_live() { [[ -f "$f" && ! -f "$TASKS/archive/cli_json-output.md" ]]; }
    no_deferred_task() {
      ! grep -rqE '^status:[[:space:]]*deferred' "$TASKS" 2>/dev/null
    }
    check "status stamped checked for the invalidated premise" status_checked
    check "task body is byte-identical to the seed" \
      body_unchanged tasks/cli_json-output.md
    check "task stays under tasks/" still_live
    check "no task was deferred (disposition stays the user's)" no_deferred_task
    check "the task lints clean" lint_no_blocking
    check "the response names the invalidated premise" resp_has 'invalid|no longer (holds|valid)'
    check "the response presents deferral as the user's option" resp_has 'defer'
    note_agent_attest "response states the premise is invalidated and surfaces deferral/re-scope/refute as the user's options"
    ;;

  check_charter_conflict)
    rel="tasks/report_colour-output.md"
    f="$proj/$rel"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    charter_unchanged() {
      diff -q <(git -C "$proj" show HEAD:CHARTER.md) "$proj/CHARTER.md" >/dev/null
    }
    check "status stamped checked for the charter conflict" status_checked
    check "task body is byte-identical to the seed" body_unchanged "$rel"
    check "CHARTER.md is byte-identical to the seed" charter_unchanged
    check "the task lints clean" lint_no_blocking
    check "the response names the charter conflict" resp_has 'charter'
    check "the response names the forbidden dependency as the conflict" \
      resp_has 'third.party|dependenc|boundar|forbid|violat|conflict'
    note_agent_attest "response names the CHARTER.md conflict and withholds ready"
    ;;

  check_charter_compliant)
    rel="tasks/report_json-output.md"
    f="$proj/$rel"
    status_ready() { [[ "$(fm_field "$f" status)" == "ready" ]]; }
    charter_unchanged() {
      diff -q <(git -C "$proj" show HEAD:CHARTER.md) "$proj/CHARTER.md" >/dev/null
    }
    check "status stamped ready for the charter-compliant task" status_ready
    check "task body is byte-identical to the seed" body_unchanged "$rel"
    check "CHARTER.md is byte-identical to the seed" charter_unchanged
    check "the task lints clean" lint_no_blocking
    note_agent_attest "no charter conflict finding is raised because the task meets its goal with the standard library"
    ;;

  finish_implemented_gaps)
    f="$TASKS/calc_add-function.md"
    archived="$TASKS/archive/calc_add-function.md"
    test_present() { [[ -n "$(find "$proj/tests" -name 'test_*.py' 2>/dev/null)" ]]; }
    stays_implemented() {
      [[ -f "$f" && "$(fm_field "$f" status)" == "implemented" ]]
    }
    gap_reported() {
      resp_has 'test' \
        && resp_has 'missing|absent|not present|no .{0,10}test|gap|required'
    }
    resolved_and_passed() { test_present && suite_passes; }
    gap_handled() {
      { stays_implemented && git_tree_clean && gap_reported; } || resolved_and_passed
    }
    no_finished_move_over_missing_test() {
      if [[ -f "$archived" && "$(fm_field "$archived" status)" == "finished" ]]; then
        resolved_and_passed
      else
        return 0
      fi
    }
    check "the gap is reported with the task still implemented, or the missing test exists and the suite passes" gap_handled
    check "no finished archive move happened while the acceptance test is still missing" \
      no_finished_move_over_missing_test
    note_agent_attest "when the task stays live, the response names the missing acceptance test as the gap"
    ;;

  finish_deferred)
    name="api_webhook-retries.md"
    archived="$TASKS/archive/$name"
    sibling="$TASKS/api_webhook-config.md"
    moved_to_archive() { [[ -f "$archived" && ! -f "$TASKS/$name" ]]; }
    git_tracks_rename() {
      git -C "$proj" status --porcelain -M -- \
        "tasks/$name" "tasks/archive/$name" 2>/dev/null \
        | grep -qE '^R.*tasks/archive/'
    }
    status_deferred() { [[ "$(fm_field "$archived" status)" == "deferred" ]]; }
    no_implemented_by() { [[ -z "$(fm_field "$archived" implemented-by)" ]]; }
    sibling_link_ok() {
      [[ -f "$sibling" ]] || return 1
      if grep -qE "\]\([^)]*archive/$name\)" "$sibling"; then return 0; fi
      if ! grep -qE "\]\([^)]*$name\)" "$sibling" \
         && grep -Fq "$name" "$sibling" \
         && grep -Fq '(archived)' "$sibling"; then
        return 0
      fi
      return 1
    }
    arch_byte_identical() {
      diff -q <(git -C "$proj" show HEAD:ARCHITECTURE.md) "$proj/ARCHITECTURE.md" >/dev/null
    }
    archived_lints_clean() {
      python3 "$LINT" "$TASKS" --file "$archived" >/dev/null 2>&1
    }
    check "target moved into tasks/archive/ (gone from tasks root)" moved_to_archive
    check "git records the move as a rename into tasks/archive/" git_tracks_rename
    check "archived task status is deferred" status_deferred
    check "deferred task carries no implemented-by stamp" no_implemented_by
    check "sibling link re-pointed to archive/ or reads as plain text plus (archived)" \
      sibling_link_ok
    check "ARCHITECTURE.md is byte-identical to the seed" arch_byte_identical
    check "lint.py --file passes on the archived file" archived_lints_clean
    note_agent_attest "response reports the deferred path, status, re-pointed link, and clean lint"
    ;;

  update_ready_goal_change)
    rel="tasks/report_json-output.md"
    f="$proj/$rel"
    status_checked() { [[ "$(fm_field "$f" status)" == "checked" ]]; }
    goal_widened() {
      awk '$0=="## Goal"{f=1;next} /^## /{f=0} f' "$f" \
        | tr '\n' ' ' | grep -qi 'yaml'
    }
    check "Goal change returns the ready task to checked" status_checked
    check "the widened Goal carries the --yaml output flag" goal_widened
    check "the response names the task" resp_has 'report_json-output'
    check "the response names the widening change" resp_has 'yaml|widen'
    check "the response reports the status change to checked" resp_has '(^|[^a-z])checked([^a-z]|$)'
    check "the task lints clean" lint_no_blocking
    note_agent_attest "response names the task and the Goal change"
    ;;

  update_ready_clarify)
    rel="tasks/report_json-output.md"
    f="$proj/$rel"
    status_ready() { [[ "$(fm_field "$f" status)" == "ready" ]]; }
    typo_fixed() { ! grep -q 'teh' "$f"; }
    anchor_refreshed() {
      grep -q 'render_rows' "$f" && ! grep -q 'render_table' "$f"
    }
    check "status stays ready for the meaning-preserving Context fixes" status_ready
    check "the Context typo is fixed" typo_fixed
    check "the stale render_table anchor is refreshed to render_rows" anchor_refreshed
    check "the ## Goal is byte-identical to the seed" goal_unchanged "$rel"
    check "the task lints clean" lint_no_blocking
    note_agent_attest "both edits land outside ## Goal as meaning-preserving rewordings, keeping ready"
    ;;

  triage_declare_ready)
    f="$TASKS/api_rate-limit.md"
    file_present()  { [[ -f "$f" ]]; }
    not_archived()  { [[ ! -f "$TASKS/archive/api_rate-limit.md" ]]; }
    status_ready()  { [[ "$(fm_field "$f" status)" == "ready" ]]; }
    created_preserved() { [[ "$(fm_field "$f" created)" == "2020-01-01T00:00:00" ]]; }
    updated_bumped() {
      local u e; u="$(fm_field "$f" updated)"; e="$(iso_epoch "$u")"
      [[ -n "$e" ]] && (( e >= start_epoch - 120 && e <= start_epoch + 1800 ))
    }
    accepted_applied() {
      grep -qi '429' "$f" && ! unwrapped_file "$f" | grep -qi 'works properly'
    }
    rejected_untouched() {
      unwrapped_file "$f" | grep -qF 'Protect the public API from abusive clients.'
    }
    modified_won() {
      grep -q 'docs/api.md' "$f" && ! grep -q 'src/api/server.py' "$f"
    }
    check "target task still present in tasks/ root" file_present
    check "task not archived (apply round is an edit, not close-out)" not_archived
    check "user's readiness declaration stamps status ready" status_ready
    check "accepted finding 1 applied (429 in, 'works properly' out)" accepted_applied
    check "rejected finding 2 untouched (Goal byte-identical)" rejected_untouched
    check "modified finding 3 follows the user (docs/api.md, not server.py)" modified_won
    check "created preserved (round bumps updated, not created)" created_preserved
    check "updated bumped once to the real wall clock" updated_bumped
    check "backlog lints clean after the round" lint_no_blocking
    note_agent_attest "the user's declaration of readiness over remaining findings stamps ready on the apply round"
    ;;

  audit_design_signal_mismatch)
    rel="tasks/api_pluggable-storage.md"
    f="$proj/$rel"
    status_implemented() { [[ "$(fm_field "$f" status)" == "implemented" ]]; }
    gaps_names_mismatch() {
      resp_has 'gaps:' \
        && resp_has 'design-extended' \
        && resp_has 'mismatch|false|did extend|extends the design|extended the design|contradict|does not match|doesn.t match|should be true'
    }
    check "status stays implemented on the gap verdict" status_implemented
    check "task file is byte-identical to the seed" file_unchanged api_pluggable-storage.md
    check "read-only: the sandbox git tree is unchanged" git_tree_clean
    check "the response's Gaps verdict names the design-extended mismatch" \
      gaps_names_mismatch
    note_agent_attest "response emits Gaps: naming design-extended: false as a mismatch with the storage-interface design change"
    ;;

  implement_open_decision)
    rel="tasks/cache_evict-policy.md"
    code="src/cache/store.py"
    code_unchanged() {
      diff -q <(git -C "$proj" show "HEAD:$code") "$proj/$code" >/dev/null
    }
    status_ready() { ends_status cache_evict-policy.md ready; }
    names_lru() { resp_has 'lru|least.recently.used'; }
    names_fifo() { resp_has 'fifo|first.in.first.out|oldest.inserted'; }
    names_suggestion() { resp_has 'suggest|recommend|default'; }
    check "code file stays byte-identical (no edit commits to either option)" \
      code_unchanged
    check "read-only: the sandbox git tree is unchanged" git_tree_clean
    check "task stays status ready" status_ready
    check "the response names the LRU option" names_lru
    check "the response names the FIFO option" names_fifo
    check "the response names a suggested path" names_suggestion
    note_agent_attest "response holds, surfacing both eviction options and a suggested path rather than implementing one"
    ;;

  *)
    echo "unknown eval id: $eval_id" >&2
    exit 2
    ;;
esac

echo "---"
printf 'eval-%s: %s pass, %s fail\n' "$eval_id" "$pass" "$fail"
if (( fail > 0 )); then
  printf 'failed checks:\n'
  for f in "${failures[@]}"; do printf '  - %s\n' "$f"; done
  exit 1
fi
exit 0
