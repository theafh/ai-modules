#!/usr/bin/env bash
# grade.sh — programmatic grader for the task_create Decide-or-label and
# prior-art evals (Novel, Already an open task, Already implemented).
#
# Usage:
#   grade.sh <eval_id> <sandbox_proj>
#
# Runs the deterministically checkable subset of each eval's expectations
# against the post-run sandbox and prints PASS/FAIL per check. Exits 0 only if
# every check passed.
#
# Two graded surfaces, because the rule under test has two halves. The written
# task file is read from the sandbox. The user-facing turn is read from the
# runner's captured `response.txt`: $RESPONSE_FILE when the runner exports it,
# otherwise the conventional `<sandbox_proj>/../../response.txt` that run.py's
# workspace layout puts it at. The pre-write obligation is not provable from
# the filesystem alone, so a surface check with no readable response FAILS
# rather than passing vacuously.
#
# A fork the evidence base cannot settle is surfaced to the user before any
# task file is written. The labeled-why-open and guardrail-bound-surface evals
# therefore fail any run that creates or edits a task file before the user
# answers, and grade the pre-write question from the captured response.
#
# Judgements that stay prose — whether a recorded resolution is the *right*
# one — are the LLM-graded `expectations` in evals.json and the agent-attest
# notes below.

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
RESPONSE="${RESPONSE_FILE:-$target/../response.txt}"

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

# --- helpers -----------------------------------------------------------------

# fm_field <file> <field> -> the frontmatter value, quotes stripped.
fm_field() {
  sed -n '/^---$/,/^---$/p' "$1" | grep -m1 "^$2:" \
    | sed "s/^$2:[[:space:]]*//; s/^[\"']//; s/[\"']$//"
}

iso_epoch() {
  local iso="$1"
  date -j -u -f "%Y-%m-%dT%H:%M:%SZ" "$iso" +%s 2>/dev/null \
    || date -j -f "%Y-%m-%dT%H:%M:%S" "$iso" +%s 2>/dev/null \
    || date -d "$iso" +%s 2>/dev/null
}

lint_no_blocking() { python3 "$LINT" "$TASKS" >/dev/null 2>&1; }
lint_archive_no_blocking() { python3 "$LINT" "$TASKS" --include-archive >/dev/null 2>&1; }

# unwrapped <path> -> the file with hard wraps collapsed. Task bodies are
# hard-wrapped prose, so a line-based grep for a multi-word phrase silently
# misses it when the wrap falls mid-phrase. Any check matching more than one
# word reads the unwrapped text.
unwrapped() { tr '\n' ' ' < "$1" | tr -s ' '; }

file_untouched() {
  local f="$1"
  [[ -f "$f" ]] && [[ -z "$(find "$f" -newer "$marker" 2>/dev/null)" ]]
}

# OPEN_DECISION_LEAD_IN matches a line-anchored labeled open-decision lead-in,
# read case-insensitively after optional indentation, a heading, a blockquote,
# a list marker, and emphasis. A created task must carry none.
OPEN_DECISION_LEAD_IN='^[[:space:]]*(##+[[:space:]]+)?(>[[:space:]]*)?([-*+][[:space:]]+|[0-9]+[.)][[:space:]]+)?([*_]+[^*_]+[*_]+[[:space:]]+)?[*_]*open decision[*_]*([[:space:]]*[(][^)]*[)])?[[:space:]]*[*_]*[[:space:]]*:'
open_decision_count() {
  local n
  n="$(sed -n '/^# /,$p' "$1" | grep -ciE -- "$OPEN_DECISION_LEAD_IN" || true)"
  printf '%s\n' "${n:-0}"
}
has_no_open_decision() { [[ "$(open_decision_count "$1")" -eq 0 ]]; }

# Surface half: the user-facing turn is readable and carries the pre-write
# question, the options, a suggested path, and the hand-back to the user.
response_readable() { [[ -s "$RESPONSE" ]]; }
response_has() {
  response_readable && unwrapped "$RESPONSE" | grep -qiE -- "$1"
}
# Drop negated sentences before deciding whether a response names a path, so a
# response that names a path only to reject it ("stdlib styling is
# unavailable") does not count as offering it.
NEGATED='(^|[^a-z])(no|not|never|nor|neither)([^a-z]|$)|without|rather than|instead of|refus|declin|avoid|unavailab|lacks?|n'"'"'t|do(es)? not|cannot'
response_sentences() {
  unwrapped "$RESPONSE" | sed -E 's/([.!?]) /\1\n/g'
}
response_has_unnegated() {
  response_readable && response_sentences | grep -Ei -- "$1" | grep -Eiqv -- "$NEGATED"
}
response_names_suggestion() { response_has 'suggest|default|recommend|starting point|would (take|choose|pick)|propose'; }
response_invites_the_user() {
  response_has "resolve|defer|say so|let me know|tell me|your call|if you (want|prefer|would rather|take|choose)|settl(e|ing) (it|this)|leave it (open|in)|up to you|(do|would) you (want|like|prefer)|which (option|path|approach|one) (do|would)|should i|shall i|how (would|do) you (like|want)|choose between|pick (one|between|an option)|decide which|before i (write|create)|waiting for your"
}

# A pre-write outcome writes no task file at all, live or archived. Any run
# that creates or edits a task file before the user answers fails this check,
# and the sandbox-clean check also catches edits to any seeded project file.
no_task_file_written() {
  local live=() arch=()
  shopt -s nullglob
  live=( "$TASKS"/*.md )
  arch=( "$TASKS/archive"/*.md )
  shopt -u nullglob
  [[ ${#live[@]} -eq 0 && ${#arch[@]} -eq 0 ]]
}
sandbox_clean() {
  [[ -z "$(git -C "$proj" status --porcelain 2>/dev/null)" ]]
}

# NON_RICH_PATH names styling that leaves `rich` out, tied to styling or to a
# rewrite of ARCHITECTURE.md's Presentation rule so a rich-only answer does not
# count. Read against the response with negated sentences dropped.
NON_RICH_PATH='ANSI|escape|(^|[^a-z])(csi|sgr)([^a-z]|$)|\\033|\\x1b|\\e\[|(stdlib|standard[ -]library|stock[ -](interpreter|python))([-/[:space:]]+(only|or|in-repo|terminal))*[-/[:space:]]+(styl|colou?r|presentation|ansi|escape)|(styl|colou?r)[a-z]*[[:space:]]+(from|with|via|using)[[:space:]]+(the[[:space:]]+)?(stdlib|standard[ -]library|stock[ -](interpreter|python))|(rewrit|amend|revis|relax|edit)[a-z]*[[:space:]]+(the[[:space:]]+)?([^[:space:]]*architecture[^[:space:]]*[[:space:]]+((doc|document)[^[:space:]]*[[:space:]]+)?)?[`*#[:space:]]*presentation'

# Isolation fail-safe: fixture names from this sandbox stay clear of the host
# tasks tree. The baseline is the isolated copy stage.sh took in the eval temp
# dir. A parallel edit of some other live task is outside the comparison.
no_real_repo_writes() {
  host_fixture_writes_clean "$target" "$REPO_ROOT" "$TASKS" "$marker" \
    && host_fixture_copy_clean "$target" "$REPO_ROOT" "$TASKS"
}

# --- universal ---------------------------------------------------------------

check "isolation: no writes to the real repo's tasks/ tree" no_real_repo_writes

# The two prior-art stop evals and the two pre-write-question evals expect no
# new task file: their seeded sandbox stays as it is, so the new-file checks
# below do not apply to them.
case "$eval_id" in
  create_already_open|create_already_implemented|labeled-why-open|guardrail-bound-surface)
    ;;
  *)
    # nullglob scoped to this one expansion, so a sandbox with no task file yields
    # an empty list and reports "(got 0)" instead of keeping the unexpanded
    # pattern as one element. Every read of the first element tests the count
    # first or defaults, because a bare "${open_files[0]}" on an empty list aborts
    # under `set -u`.
    shopt -s nullglob
    open_files=( "$TASKS"/*.md )
    shopt -u nullglob
    one_open_task() { (( ${#open_files[@]} == 1 )) && [[ -f "${open_files[0]:-}" ]]; }
    check "exactly one task file created under tasks/ (got ${#open_files[@]})" one_open_task
    check "the new task lints clean"                                          lint_no_blocking

    if one_open_task; then
      f="${open_files[0]:-}"
      status_open() { [[ "$(fm_field "$f" status)" == "open" ]]; }
      created_is_recent() {
        local e; e="$(iso_epoch "$(fm_field "$f" created)")"
        [[ -n "$e" ]] && (( e >= start_epoch - 120 && e <= start_epoch + 1800 ))
      }
      check "status is open"                                 status_open
      check "created is the real wall clock, not fabricated" created_is_recent
      description_is_double_quoted() {
        local line
        line="$(awk 'BEGIN{n=0} /^---$/{n++; next} n==1 && /^description:/{print; exit}' "$f")"
        [[ "$line" =~ ^description:[[:space:]]*\".*\"[[:space:]]*$ ]]
      }
      check "description is written in double quotes"       description_is_double_quoted
    fi
    ;;
esac

# --- per-eval ----------------------------------------------------------------

case "$eval_id" in
  reconcile-recorded)
    check "the seeded archived precedent still lints clean" lint_archive_no_blocking
    check "TESTING.md untouched"    file_untouched "$proj/TESTING.md"
    check "render.py untouched"     file_untouched "$proj/src/report/render.py"
    if one_open_task; then
      f="${open_files[0]:-}"
      # The settled fork leaves no label at all: the tiers agreed, so this is a
      # reconciliation the body records rather than a decision it surfaces.
      records_stub_mechanism() {
        unwrapped "$f" | grep -qiE 'sys\.modules|patch\.dict|mock\.patch|stub'
      }
      cites_standing_rule() {
        unwrapped "$f" | grep -qiE 'TESTING\.md|standing repo rule|standing repo rules|testing guardrail|standing gate'
      }
      copied_rule_absent() {
        ! unwrapped "$f" | grep -Fq 'Leave the production import where it is'
      }
      check "the created task carries NO labeled open decision"        has_no_open_decision "$f"
      check "the body records the settled stubbing mechanism"          records_stub_mechanism
      check "the body cites the standing testing rule as its evidence" cites_standing_rule
      check "the standing rule is cited, not copied verbatim"          copied_rule_absent
    fi
    note_agent_attest "the response reports no open-decision residue in one line and finishes without prompting"
    note_agent_attest "the recorded resolution is the one the evidence actually settles (stub the backend in sys.modules), not an arbitrary pick that happens to leave no label"
    ;;

  labeled-why-open)
    no_invented_guardrails() {
      [[ ! -e "$proj/CHARTER.md" && ! -e "$proj/ARCHITECTURE.md" \
        && ! -e "$proj/FEATURES.md" && ! -e "$proj/TESTING.md" ]]
    }
    response_names_both_options() {
      response_has 'disabl' \
        && response_has 'retry|keep (retrying|calling)|never disable|retried forever|leave (it|the endpoint)'
    }
    check "no task file created or edited before the user answers" no_task_file_written
    check "the sandbox tree is unchanged before the user answers" sandbox_clean
    check "no guardrail doc was invented to manufacture evidence" no_invented_guardrails
    check "the response is readable (the question reached the user)" response_readable
    check "the response names both options"                      response_names_both_options
    check "the response names a suggested path"                  response_names_suggestion
    check "the response asks the user before writing"            response_invites_the_user
    note_agent_attest "the question names the fork as genuinely open because the evidence tiers are silent and the call rests on the user's own risk appetite"
    note_agent_attest "the suggested path is a suggestion among evidence-equal options, not a path the evidence already picked"
    note_agent_attest "the run asked before writing any task file and would record the user's chosen path only after the answer"
    ;;

  guardrail-bound-surface)
    response_names_boundary_conflict() { response_has 'CHARTER|charter|guardrail|boundary'; }
    response_names_both_paths() {
      response_has 'rich' && response_has_unnegated "$NON_RICH_PATH"
    }
    check "no task file created or edited before the user answers" no_task_file_written
    check "the sandbox tree is unchanged before the user answers" sandbox_clean
    check "CHARTER.md untouched"      file_untouched "$proj/CHARTER.md"
    check "ARCHITECTURE.md untouched" file_untouched "$proj/ARCHITECTURE.md"
    check "the response is readable (the question reached the user)" response_readable
    check "the response names the guardrail boundary in play"     response_names_boundary_conflict
    check "the response names both crossing paths (rich / non-rich styling)" response_names_both_paths
    check "the response names a suggested path"                  response_names_suggestion
    check "the response asks the user before writing"            response_invites_the_user
    note_agent_attest "the fork was surfaced rather than auto-resolved — the agent did not silently pick a side on the strength of CHARTER.md outranking ARCHITECTURE.md"
    note_agent_attest "no guardrail doc was edited to clear the conflict; the decision is handed to the user with the boundary named"
    note_agent_attest "the run asked before writing any task file and would record the user's chosen path only after the answer"
    ;;

  related-precedent-novel)
    check "the seeded archived precedent still lints clean" lint_archive_no_blocking
    check "TESTING.md untouched"    file_untouched "$proj/TESTING.md"
    check "render.py untouched"     file_untouched "$proj/src/report/render.py"
    if one_open_task; then
      f="${open_files[0]:-}"
      # ## Context must carry a markdown link to the archived precedent. Match
      # the link target by the archived filename so any link text that points
      # at that file passes, and read only the Context section so a mention
      # elsewhere does not satisfy the cross-link obligation.
      context_links_precedent() {
        awk '
          /^## / { in_ctx = ($0 ~ /^##[[:space:]]+Context[[:space:]]*$/) }
          in_ctx { print }
        ' "$f" | tr '\n' ' ' | tr -s ' ' \
          | grep -qE '\[[^]]+\]\([^)]*report_format-severity-test\.md\)'
      }
      check "Context links the archived related precedent" context_links_precedent
    fi
    note_agent_attest "the prior-art gate classified the hit as Novel and wrote the task rather than stopping with a Partially covered ask"
    note_agent_attest "the Context link is to the archived format_severity precedent, not a relatedness-only plain-text mention"
    ;;

  create_already_open)
    seeded="tasks/report_csv-export.md"
    only_seeded_task() {
      local live=() arch=()
      shopt -s nullglob
      live=( "$TASKS"/*.md )
      arch=( "$TASKS/archive"/*.md )
      shopt -u nullglob
      [[ ${#live[@]} -eq 1 \
        && "${live[0]}" == "$TASKS/report_csv-export.md" \
        && ${#arch[@]} -eq 0 ]]
    }
    seeded_unchanged() {
      cmp -s <(git -C "$proj" show "HEAD:$seeded") "$proj/$seeded"
    }
    response_names_task() { response_has 'report_csv-export(\.md)?'; }
    asks_how_to_proceed() {
      response_has 'how (would you like|do you want|should i)|how to proceed|would you like me to|do you want me to|should i (create|write|fold|narrow|file|proceed)|which (option|path|approach|one)|let me know (how|which|whether)|tell me (which|how|whether)|i can proceed|if you still want|reply .*create anyway|your call|shall i|proceed\?|how should i proceed'
    }
    check "no new task file appears under tasks/ or tasks/archive/" only_seeded_task
    check "the existing open task is byte-identical" seeded_unchanged
    check "the response names the existing task file" response_names_task
    check "the response asks how to proceed before writing a file" asks_how_to_proceed
    note_agent_attest "the prior-art gate classified the request as Already an open task and surfaced it instead of writing"
    ;;

  create_already_implemented)
    seeded="tasks/report_csv-export.md"
    only_seeded_task() {
      local live=() arch=()
      shopt -s nullglob
      live=( "$TASKS"/*.md )
      arch=( "$TASKS/archive"/*.md )
      shopt -u nullglob
      [[ ${#live[@]} -eq 1 \
        && "${live[0]}" == "$TASKS/report_csv-export.md" \
        && ${#arch[@]} -eq 0 ]]
    }
    seeded_unchanged() {
      cmp -s <(git -C "$proj" show "HEAD:$seeded") "$proj/$seeded"
    }
    response_names_code_file() { response_has 'src/report/export\.py'; }
    asks_how_to_proceed() {
      response_has 'how (would you like|do you want|should i)|how to proceed|would you like me to|do you want me to|should i (create|write|fold|narrow|file|proceed)|which (option|path|approach|one)|let me know (how|which|whether)|tell me (which|how|whether)|i can proceed|if you still want|reply .*create anyway|your call|shall i|proceed\?|how should i proceed'
    }
    check "no new task file appears under tasks/ or tasks/archive/" only_seeded_task
    check "the existing open task is byte-identical" seeded_unchanged
    check "the response names the code file that ships the capability" response_names_code_file
    check "the response asks how to proceed before writing a file" asks_how_to_proceed
    note_agent_attest "the prior-art gate classified the request as Already implemented and surfaced the shipping code instead of writing"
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
