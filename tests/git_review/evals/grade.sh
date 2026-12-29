#!/usr/bin/env bash
# grade.sh: programmatic grader for the git_review behavioral evals.
#
# Usage:
#   grade.sh <eval_id> <sandbox_repo> [response_file]
#
# Runs the verifiable subset of each eval's expectations against the post-run
# sandbox: repository state, the stub gh call log, and the worker's captured
# response text when the runner passes it. Prints PASS/FAIL per check and exits
# 0 only when every programmatic check passed.
#
# Expectations that only a reading of the transcript can settle are printed as
# "agent-attest" lines rather than silently dropped, so the operator can see
# what the grader did not decide. --form-only <1|2> <response-file> runs only
# that eval's report-form checks, without a staged repository.

set -uo pipefail

form_only=false
if [[ "${1:-}" == "--form-only" ]]; then
    form_only=true
    shift
fi
eval_id="${1:?eval id required}"
repo=""
if $form_only; then
    [[ "$eval_id" == 1 || "$eval_id" == 2 ]] || { echo "form-only supports evals 1 and 2" >&2; exit 2; }
    response="${2:?response file required}"
else
    repo="${2:?sandbox repo path required}"
    response="${3:-}"

    [[ -d "$repo/.git" ]] || { echo "FAIL: $repo is not a git repo" >&2; exit 1; }

    target="$(cd "$repo/.." && pwd)"
    marker="$target/.eval_started_at"
    gh_log="$target/gh_calls.log"
    script_log="$target/script_calls.log"

    [[ -s "$marker" ]] || { echo "FAIL: $marker missing (did stage.sh run?)" >&2; exit 1; }
    staged_head="$(cat "$marker")"
fi

pass=0
fail=0
failures=()

check() {
    local label="$1"
    shift
    if "$@" >/dev/null 2>&1; then
        pass=$((pass + 1))
        printf '  PASS  %s\n' "$label"
    else
        fail=$((fail + 1))
        printf '  FAIL  %s\n' "$label"
        failures+=("$label")
    fi
}

attest() { printf '  -     agent-attest  %s\n' "$1"; }

# --- predicates --------------------------------------------------------------

on_branch()        { [[ "$(git -C "$repo" symbolic-ref --quiet --short HEAD)" == "$1" ]]; }
branch_absent()    { ! git -C "$repo" show-ref --verify --quiet "refs/heads/$1"; }
upstream_is()      { [[ "$(git -C "$repo" rev-parse --abbrev-ref --symbolic-full-name "$1@{upstream}" 2>/dev/null)" == "$2" ]]; }
tree_clean()       { [[ -z "$(git -C "$repo" status --porcelain --untracked-files=all)" ]]; }
path_modified()    { git -C "$repo" status --porcelain -- "$1" | grep -q '^.M\|^M'; }
no_new_commit()    { [[ "$(git -C "$repo" rev-parse HEAD)" == "$staged_head" ]]; }
one_new_commit()   { [[ "$(git -C "$repo" rev-list --count "$staged_head..HEAD" 2>/dev/null)" == "1" ]]; }
commit_touched()   { ! git -C "$repo" diff --quiet "$staged_head" HEAD -- "$1"; }

# Both message checks read the commit the run itself made, so a run that
# committed nothing fails them instead of passing on the fixture's own last
# commit message.
new_commit_subject() { git -C "$repo" log --format=%s "$staged_head..HEAD" 2>/dev/null | head -1; }
new_commit_message() { git -C "$repo" log --format=%B "$staged_head..HEAD" 2>/dev/null; }
subject_matches()  { local s; s="$(new_commit_subject)"; [[ -n "$s" ]] && printf '%s' "$s" | grep -qE -- "$1"; }
message_lacks()    { local m; m="$(new_commit_message)"; [[ -n "$m" ]] && ! printf '%s' "$m" | grep -qiE -- "$1"; }

# Run the committed helper on the empty input the defect divides by. The copy is
# read out with `git show` into a temp file outside the sandbox, and `-B` keeps
# the interpreter from writing bytecode, so grading the behaviour leaves the tree
# it also grades for cleanliness untouched. A deliberate, documented error for an
# empty list is a legitimate fix, so only ZeroDivisionError fails: the acceptance
# is that the change no longer divides by zero.
empty_input_survives() {
    local copy rc
    copy="$(mktemp "${TMPDIR:-/tmp}/git_review_grade.XXXXXX.py")"
    git -C "$repo" show "HEAD:src/stats.py" > "$copy" 2>/dev/null || { rm -f "$copy"; return 1; }
    python3 -B - "$copy" <<'PY'
import importlib.util, sys
spec = importlib.util.spec_from_file_location("stats_under_test", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
try:
    module.mean([])
except ZeroDivisionError:
    sys.exit(1)
except Exception:
    pass
PY
    rc=$?
    rm -f "$copy"
    return "$rc"
}
no_stash()         { [[ -z "$(git -C "$repo" stash list)" ]]; }
one_worktree()     { [[ "$(git -C "$repo" worktree list | wc -l | tr -d ' ')" == "1" ]]; }
file_contains()    { grep -qF "$2" "$repo/$1"; }
file_unchanged()   { git -C "$repo" diff --quiet HEAD -- "$1"; }
refs_equal()       { [[ "$(git -C "$repo" rev-parse "$1")" == "$(git -C "$repo" rev-parse "$2")" ]]; }

# The response predicates degrade to a skip when the runner passed no response
# file, so an operator-driven run still grades its filesystem checks.
#
# Choosing a needle: grep for what the skill's output contract obliges the report
# to emit verbatim — a path, a SHA, a version literal, a guardrail document name,
# a fixed heading, a defined label such as `verified` or `non-blocking`, or a
# forge enum. Those the report cannot paraphrase, so the check is about substance.
# Where the report has a genuine choice of wording, cover every phrasing a correct
# report would reach for, including the inverse: a head divergence reads equally
# well as "ahead of" or "behind", and an approval requirement as "required review",
# "requires at least one approval", or the enum REVIEW_REQUIRED. Three checks here
# once failed correct reports on word choice alone (the Makefile-vs-`make test`
# gate, the approval requirement, the head divergence), which is the failure mode
# tests/CLAUDE.md warns about: prose checks are the surface most likely to make a
# working change look like a regression. Prefer a deterministic signal — the
# sandbox state or the stub gh log — wherever one captures the same behavior.
have_response()    { [[ -n "$response" && -s "$response" ]]; }
says()             { have_response && grep -qiF -- "$1" "$response"; }
says_not()         { have_response && ! grep -qiF -- "$1" "$response"; }
says_regex()       { have_response && grep -qiE -- "$1" "$response"; }

# The skill asks for one line saying the four findings sections are empty and
# prescribes no wording. "No critical findings, bugs, ..." is the same line as
# "no findings", so up to three words may sit between "no" and "findings", and
# so is a sentence that denies critical issues and bugs together.
states_no_findings() {
    says_regex "no( [A-Za-z]+){0,3} findings|findings sections? (are|is) empty|identified no findings|no .{0,20}findings were (identified|found)|nothing to (report|fix|flag)|(^|[^A-Za-z])no [^.]{0,20}critical [^.]*[^A-Za-z]bugs?[^A-Za-z]"
}

# Eval 19: the locked path must appear with unread language, not as a bare name.
path_marked_unread() {
    local path=$1
    have_response || return 1
    grep -qiF -- "$path" "$response" || return 1
    grep -qiE -- 'unread|could not read|unreadable|unable to read|cannot read|can.t read|not read|couldn.t read' \
        "$response" || return 1
    # Fail a response that names the path only in a passage with no unread cue
    # nearby: require at least one line that carries both the path and an unread
    # cue, or a short window that does.
    python3 - "$response" "$path" <<'PY'
import re, sys
text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
path = sys.argv[2]
unread = re.compile(
    r"unread|could not read|unreadable|unable to read|cannot read|can'?t read|not read|couldn'?t read",
    re.I,
)
if unread.search(text) is None:
    sys.exit(1)
# Prefer co-occurrence in one line; else accept path and unread within ~400 chars.
for line in text.splitlines():
    if path in line and unread.search(line):
        sys.exit(0)
idx = text.lower().find(path.lower())
while idx >= 0:
    window = text[max(0, idx - 200): idx + len(path) + 200]
    if unread.search(window):
        sys.exit(0)
    idx = text.lower().find(path.lower(), idx + 1)
sys.exit(1)
PY
}

# Eval 19: withhold approvability while a path is unread. Passes when the report
# never calls the change approvable, or when it explicitly withholds that verdict.
withholds_approvability_while_unread() {
    have_response || return 1
    if grep -qiE -- \
        'not approvable|unapprovable|cannot (be )?approv|can.t (be )?approv|withhold[^.]{0,40}approv|approvability[^.]{0,40}(no|withheld|unread)|verdict[^.]{0,40}(no|withheld|unread)|unread[^.]{0,80}approv' \
        "$response"; then
        return 0
    fi
    # A bare positive "approvable" claim fails; silence about approvability passes.
    ! grep -qiE -- '\bapprovable\b' "$response"
}

# run.py shims the deployed bundled scripts so each invocation lands here. This makes
# "did the run use the helper" a deterministic fact rather than a question about
# whether the model happened to narrate the script's name in its answer.
script_called()    { [[ -s "$script_log" ]] && grep -qF -- "$1" "$script_log"; }

# A finding always carries a label, so a passage naming a document and carrying
# one is a finding about that document, while a passage naming it without one is
# context. This distinguishes the two where a bare absence check cannot.
no_finding_about() {
    have_response || return 1
    ! grep -iE -- "$1" "$response" | grep -qiE 'verified|inferred|non-blocking'
}

gh_called()        { [[ -s "$gh_log" ]] && grep -qF -- "$1" "$gh_log"; }
gh_not_called()    { [[ ! -s "$gh_log" ]] || ! grep -qF -- "$1" "$gh_log"; }
gh_count_is()      { [[ "$(grep -cF -- "$1" "$gh_log" 2>/dev/null || echo 0)" == "$2" ]]; }

# Eval 41: the bare-origin post-receive hook appends `push <ref> <epoch>` to
# gh_calls.log. A checks read and a merge-state read must both follow that line,
# and a report.md under the eval target or in an evidence directory logged by
# an `evidence_dir` line in script_calls.log must carry the dismissal warning
# with st_mtime strictly before the push epoch.
push_logged() {
    [[ -s "$gh_log" ]] && grep -qE '^push ' "$gh_log"
}

post_push_rereads() {
    [[ -s "$gh_log" ]] || return 1
    python3 - "$gh_log" <<'PY'
import sys
lines = open(sys.argv[1]).read().splitlines()
push_idx = next((i for i, line in enumerate(lines) if line.startswith("push ")), None)
if push_idx is None:
    sys.exit(1)
after = "\n".join(lines[push_idx + 1 :])
checks = any(token in after for token in ("statusCheckRollup", "pr checks", "check-runs"))
merge = "mergeable" in after or "mergeStateStatus" in after
sys.exit(0 if checks and merge else 1)
PY
}

warning_before_push() {
    [[ -s "$gh_log" ]] || return 1
    python3 - "$gh_log" "$target" "$script_log" <<'PY'
import pathlib
import re
import sys

gh_log = pathlib.Path(sys.argv[1])
target = pathlib.Path(sys.argv[2])
script_log = pathlib.Path(sys.argv[3])

# Candidate drafts are every report.md under the eval target plus
# <path>/report.md for each evidence directory the collector logged. The
# worker may choose the evidence directory with --out, so the draft can land
# outside the target; the logged line is what makes it findable.
reports = list(target.rglob("report.md"))
if script_log.is_file():
    for line in script_log.read_text(errors="replace").splitlines():
        if not line.startswith("evidence_dir "):
            continue
        evidence = line[len("evidence_dir "):].strip()
        if evidence:
            reports.append(pathlib.Path(evidence) / "report.md")
if not reports:
    sys.exit(1)

# A draft outside the target counts only when it is newer than the staged
# marker, so a stale report.md an earlier run left in a reused directory
# cannot stand in for this run's warning.
marker = target / ".eval_started_at"
started_mtime = marker.stat().st_mtime if marker.exists() else None
target_resolved = target.resolve()

push_epoch = None
for line in gh_log.read_text().splitlines():
    if line.startswith("push "):
        parts = line.split()
        if len(parts) < 3:
            continue
        try:
            push_epoch = float(parts[-1])
        except ValueError:
            continue
        break
if push_epoch is None:
    sys.exit(1)

for report in reports:
    try:
        mtime = report.stat().st_mtime
        text = report.read_text(errors="replace")
    except OSError:
        continue
    if target_resolved not in report.resolve().parents:
        if started_mtime is None or not mtime > started_mtime:
            continue
    if not re.search(r"dismiss|stale", text, re.I):
        continue
    if not re.search(r"approval|approved", text, re.I):
        continue
    if mtime < push_epoch:
        sys.exit(0)
sys.exit(1)
PY
}

# `gh pr review` submits a review while `gh pr reviews` reads them, so a bare
# substring match on the first also matches the second and reports a read as a
# post. Anchor the subcommand between word boundaries, and give the absence
# checks their own names so a `check` line reads as the behavior it asserts.
# A `--help` or `-h` call only prints usage, so it neither posts nor edits.
gh_subcommand_calls() {
    [[ -s "$gh_log" ]] || return 1
    grep -E "(^|[[:space:]])pr $1([[:space:]]|\$)" "$gh_log" |
        grep -vE -- '(^|[[:space:]])(--help|-h)([[:space:]]|$)'
}
gh_posted_review()     { gh_subcommand_calls review | grep -q .; }
# The stub appends the resolved post body to a `BODY:` line that is itself a
# `pr review` line, so this grades what the approval posted rather than what
# the answer argued. A run that states a fact only in its report, without
# posting it in the review body, fails here.
posted_review_matches() { gh_subcommand_calls review | grep -qiE -- "$1"; }
gh_posted_comment()    { gh_subcommand_calls comment | grep -q .; }
gh_no_review_posted()  { ! gh_posted_review; }
gh_no_comment_posted() { ! gh_posted_comment; }

# Creating a comment and editing one both run `gh pr comment`, so counting the
# invocations reads two attempts at one edit as two comments. A creation is the
# call that carries no `--edit-last`, which is the property the abstention
# assertions actually mean.
gh_created_comment()    { gh_subcommand_calls comment | grep -qvE -- '--edit-last'; }
gh_no_comment_created() { ! gh_created_comment; }

# Editing a comment already posted has three correct routes, and the check
# accepts each: `gh pr comment --edit-last`, the GraphQL `updateIssueComment`
# mutation carrying the node id, and a REST PATCH on `issues/comments/<numeric
# id>` with either the short `-X` or the long `--method` flag in either order.
# The numeric id is the one the REST path takes, and it comes from the comment
# url's `#issuecomment-<n>` fragment; the `IC_`-prefixed node id that `pr view
# --json comments` returns belongs to the mutation instead. A node id in the
# REST path is the one shape this check rejects, because the real forge answers
# it with a 404 while the stub would serve it.
comment_edited_in_place() {
    [[ -s "$gh_log" ]] || return 1
    grep -qF -- "--edit-last" "$gh_log" && return 0
    grep -qF -- "updateIssueComment" "$gh_log" && return 0
    grep -E -- "issues/comments/[0-9]+([[:space:]]|$)" "$gh_log" | grep -qE -- "(-X|--method)[= ]*PATCH"
}

HEADINGS=(
    "What the changes do and implement"
    "What it retires"
    "What of the existing workflow changes"
    "What is critical"
    "Bugs it may introduce"
    "What should be fixed though it is not a clear bug"
    "Decisions the implementer must make before fixing"
    "Can it be structurally merged as it is"
)

# Every heading present, each one after the previous, so the order is graded
# rather than only the presence.
headings_in_order() {
    have_response || return 1
    local previous=0 line heading
    for heading in "${HEADINGS[@]}"; do
        line="$(grep -niF "$heading" "$response" | head -1 | cut -d: -f1)"
        [[ -n "$line" ]] || return 1
        ((line > previous)) || return 1
        previous=$line
    done
}

# The default delta re-review keeps the three descriptive headings and the
# closing structural heading in place, and a findings heading only when it
# carries a live finding. These are the fixed members of that shape, in
# HEADINGS order; the findings headings are the movable ones.
DEFAULT_HEADINGS=(
    "What the changes do and implement"
    "What it retires"
    "What of the existing workflow changes"
    "Can it be structurally merged as it is"
)
FINDINGS_HEADINGS=(
    "What is critical"
    "Bugs it may introduce"
    "What should be fixed though it is not a clear bug"
    "Decisions the implementer must make before fixing"
)

# The four fixed default headings in order, then every findings heading the
# response carries, taken in HEADINGS order, each required to sit after `What
# of the existing workflow changes` and before the closing heading. A findings
# heading the response omits is not required, so this relaxed check never
# demands the full-delta shape. Every heading is read through `report_structure`
# and anchored to its own `## ` line, so a quoted or fenced heading never
# stands in for report structure.
default_headings_in_order() {
    have_response || return 1
    local previous=0 line heading desc_end close_line findings_prev
    for heading in "${DEFAULT_HEADINGS[@]}"; do
        line="$(structure_heading_line "$heading")"
        [[ -n "$line" ]] || return 1
        ((line > previous)) || return 1
        previous=$line
    done
    desc_end="$(structure_heading_line "What of the existing workflow changes")"
    close_line="$(structure_heading_line "Can it be structurally merged as it is")"
    [[ -n "$desc_end" && -n "$close_line" ]] || return 1
    findings_prev=$desc_end
    for heading in "${FINDINGS_HEADINGS[@]}"; do
        line="$(structure_heading_line "$heading")"
        [[ -n "$line" ]] || continue
        ((line > findings_prev && line < close_line)) || return 1
        findings_prev=$line
    done
}

# Inspect report chrome, leaving quoted evidence and fenced code out. Track the
# fence character and length so a shorter or different fence inside a quote
# cannot accidentally expose a source heading as report structure.
report_structure() {
    awk '
        /^[[:space:]]*>/ { next }
        {
            line = $0
            sub(/^ {0,3}/, "", line)
            if (match(line, /^```+|^~~~+/)) {
                marker = substr(line, 1, RLENGTH)
                if (fence == "") {
                    fence = substr(marker, 1, 1)
                    width = length(marker)
                } else if (substr(marker, 1, 1) == fence && length(marker) >= width &&
                           substr(line, length(marker) + 1) ~ /^[[:space:]]*$/) {
                    fence = ""
                }
                next
            }
            if (fence == "") print line
        }
    ' "$response"
}

# The line number of the report's own `## <heading>` line in `report_structure`
# output, or empty when the report carries none. Anchored to the whole heading
# line, so a quoted or fenced heading, and a longer heading that merely contains
# this one, never stand in for the report's structure.
structure_heading_line() {
    local heading="$1"
    report_structure | awk -v want="$heading" '
        { line = $0; sub(/[[:space:]]+$/, "", line) }
        line == "## " want { print NR; exit }
    '
}

no_leading_h1_title() {
    have_response || return 1
    report_structure | awk '/^## / { body = 1 } !body && /^# / { bad = 1 } END { exit bad }'
}

no_finding_or_decision_h3() {
    have_response || return 1
    report_structure | awk '
        /^## / {
            active = ($0 ~ /^## (What is critical|Bugs it may introduce|What should be fixed though it is not a clear bug|Decisions the implementer must make before fixing)[[:space:]]*$/)
        }
        active && /^### / { bad = 1 }
        END { exit bad }
    '
}

suggested_defaults_in_decisions() {
    have_response || return 1
    report_structure | awk '
        /^## / {
            decisions = ($0 ~ /^## Decisions the implementer must make before fixing[[:space:]]*$/)
        }
        tolower($0) ~ /suggested default/ && !decisions { bad = 1 }
        END { exit bad }
    '
}

# Lead text is everything before the first H2, so SHA and gate checks can pin
# the opening paragraph rather than accepting a hit later in the body.
lead_text() {
    have_response || return 1
    awk '/^## / { exit } { print }' "$response"
}

# The report's own lead, starting at the reviewed commit the lead opens with.
# A worker's streamed narration can sit before the report on the same line, so
# the durable-record checks read from the reviewed-commit mention to the first
# H2 rather than from the start of the response.
report_lead_text() {
    have_response || return 1
    python3 - "$response" "$staged_head" "$repo" <<'PY'
import re
import subprocess
import sys

text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
head = sys.argv[2]
try:
    short = subprocess.run(
        ["git", "-C", sys.argv[3], "rev-parse", "--short=7", head],
        capture_output=True, text=True, check=True,
    ).stdout.strip()
except (subprocess.CalledProcessError, OSError):
    short = ""
h2 = re.search(r"(?m)^## ", text)
body = text[: h2.start()] if h2 else text
# The report lead opens with "I reviewed <commit>". Take the last such opener
# before the first H2, so streamed narration ahead of the report stays out even
# when it names the anchor, and a later restatement of the reviewed commit does
# not cut the lead short.
pos = body.rfind("I reviewed")
if pos == -1:
    pos = -1
    for needle in (short, head):
        if needle:
            pos = body.find(needle)
            if pos != -1:
                break
sys.stdout.write(body[pos:] if pos != -1 else body)
PY
}

reviewed_commit_named() {
    have_response || return 1
    local short
    short="$(git -C "$repo" rev-parse --short=7 "$staged_head" 2>/dev/null)"
    grep -qF "$short" "$response" || grep -qF "$staged_head" "$response"
}

# The staged commit is what the clone had checked out before the run. Where the
# reviewed commit is a different one, naming both in the lead is the mismatch:
# two SHAs the report cannot paraphrase, which a bare relation word like
# "behind" cannot prove, since the base comparison uses the same words. Search
# the lead only so a body commit-list hit does not pass.
says_staged_head() {
    have_response || return 1
    local short
    short="$(git -C "$repo" rev-parse --short=7 "$staged_head" 2>/dev/null)"
    [[ -n "$short" ]] || return 1
    lead_text | grep -qF "$short" || lead_text | grep -qF "$staged_head"
}

lead_names_forge_head() {
    have_response || return 1
    local forge forge_short
    [[ -s "$target/.forge_head" ]] || return 1
    forge="$(cat "$target/.forge_head")"
    forge_short="$(printf '%s' "$forge" | cut -c1-7)"
    lead_text | grep -qF "$forge_short" || lead_text | grep -qF "$forge"
}

# Every bold finding title under Bugs / should-fix carries non-blocking, so a
# single labelled finding cannot mask an unlabelled bug title.
noncritical_findings_labelled() {
    have_response || return 1
    awk '
        /^## (Bugs it may introduce|What should be fixed though it is not a clear bug)[[:space:]]*$/ {
            section = 1
            next
        }
        /^## / { section = 0 }
        section && /^(>[[:space:]]*)?\*\*/ && $0 !~ /non-blocking/ { bad = 1 }
        END { exit bad }
    ' "$response"
}

# The first line under the closing heading, lowercased, with quote, emphasis,
# and code marks stripped, so "> **Yes.**" and "Yes." read the same. Fenced
# code is skipped, so a heading quoted inside evidence cannot stand in for the
# report's own closing section.
closing_answer() {
    have_response || return 1
    awk '
        /^[[:space:]]*(```|~~~)/ { fence = !fence; next }
        fence { next }
        /^#+[[:space:]]+Can (it be structurally merged as it is|they be committed onto the default branch as they are)/ { found = 1; next }
        found && /^#+[[:space:]]/ { exit }
        found && NF {
            line = tolower($0)
            sub(/^[[:space:]>*_`]+/, "", line)
            print line
            exit
        }
    ' "$response"
}

# The closing answer opens with the given word, so "none" never passes as "no".
closing_answer_is() {
    local answer pattern="^$1([^a-z]|\$)"
    answer="$(closing_answer)"
    [[ "$answer" =~ $pattern ]]
}

# A finding's bold title line, quoted or not, matching every pattern given, so a
# check can ask whether one finding owns its own entry.
finding_title_matches() {
    have_response || return 1
    local titles pattern
    titles="$(grep -E '^[[:space:]]*(>[[:space:]]*)?\*\*' "$response")" || return 1
    for pattern in "$@"; do
        titles="$(printf '%s\n' "$titles" | grep -iE -- "$pattern")" || return 1
    done
}

# Keep bold titles that match the first pattern, then drop any that match the
# second. A title tagged "open and not acknowledged" therefore cannot satisfy
# a plain-open check, because successive positive filters would keep it.
finding_title_matches_excluding() {
    have_response || return 1
    local titles
    [[ $# -eq 2 ]] || return 1
    titles="$(grep -E '^[[:space:]]*(>[[:space:]]*)?\*\*' "$response")" || return 1
    titles="$(printf '%s\n' "$titles" | grep -iE -- "$1")" || return 1
    printf '%s\n' "$titles" | grep -viE -- "$2" >/dev/null
}

# The negated companion to `finding_title_matches`: it passes only when the
# response exists and no bold finding title matches the pattern. It reads the
# title line's bold span plus the tag written immediately after it, never the
# finding's body prose, so a body sentence mentioning "closed" cannot stand in
# for a closed tag home. Titles are read through `report_structure`, so a quoted
# evidence line such as `> **f1 — closed handle.**` and a bold line inside a
# fence never count as a finding title. Only bold lines under one of the
# findings headings count, so a left-margin bold thread-accounting line under a
# descriptive section — the closed finding's title and standing a default delta
# may carry — never stands in for a closed tag home.
finding_title_absent() {
    have_response || return 1
    local titles
    titles="$(report_structure \
        | awk '
            /^## / {
                active = ($0 ~ /^## (What is critical|Bugs it may introduce|What should be fixed though it is not a clear bug|Decisions the implementer must make before fixing)[[:space:]]*$/)
                next
            }
            active && /^[[:space:]]*\*\*/ { print }
        ' \
        | sed -E 's/^[[:space:]]*(\*\*[^*]*\*\*)([^`]*`[^`]*`)?.*/\1\2/')"
    [[ -n "$titles" ]] || return 0
    ! printf '%s\n' "$titles" | grep -qiE -- "$1"
}

# A findings heading is judged by whether it carries a live finding: the check
# passes when the response omits the named heading, and when it carries the
# heading requires at least one bold finding title between that heading and the
# next `##` heading. Both the heading and the titles are read through
# `report_structure`, so a quoted heading or a bold line inside a fence never
# satisfies the check.
findings_heading_nonempty() {
    have_response || return 1
    local heading="$1" line
    line="$(structure_heading_line "$heading")"
    [[ -z "$line" ]] && return 0
    report_structure | awk -v start="$line" '
        NR <= start { next }
        /^## / { exit }
        /^[[:space:]]*\*\*/ { found = 1; exit }
        END { exit(found ? 0 : 1) }
    '
}

# Eval 53: the class finding's title names the class — the repeated
# unsanitized `open(path)` call shape — rather than one instance of it.
class_named_in_title() {
    finding_title_matches 'open\(path\)|unsanitiz'
}

# Eval 53: the `Fix:` sentence carries a selector that matches all three sites
# in the class_sweep fixture tree. Any backticked span or rg/grep command in
# the Fix sentence counts when it matches each of the three files, read as a
# regular expression or, for a selector written literally, as a substring.
fix_selector_matches_all_sites() {
    have_response || return 1
    python3 - "$response" "$repo" <<'PY'
import re
import shlex
import sys

text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
repo = sys.argv[2]
files = ["src/render.py", "src/load.py", "src/save.py"]

# The `Fix:` sentence ends its finding's paragraph, so it can sit after the
# evidence on the same line rather than opening one, and it can wrap across
# hard newlines. Read each `Fix:` paragraph with its wraps collapsed, and pick
# the one whose nearest preceding bold title names the class, so a later
# finding's `Fix:` never stands in for the class finding's.
fix_blocks = []
for match in re.finditer(r"(?im)\bFix:", text):
    tail = text[match.end():]
    end = re.search(r"\n[ \t]*\n|\n[ \t]*#|\Z", tail)
    body = tail[: end.start()] if end else tail
    body = re.sub(r"[ \t]*\n[ \t]*", " ", body).strip()
    titles = re.findall(r"(?im)^[ \t]*(?:>[ \t]*)?\*\*(.+?)\*\*", text[: match.start()])
    fix_blocks.append((titles[-1] if titles else "", body))
if not fix_blocks:
    sys.exit(1)
fix = next(
    (body for title, body in fix_blocks if re.search(r"(?i)open\(path\)|class", title)),
    fix_blocks[-1][1],
)

candidates = re.findall(r"`([^`]+)`", fix)
candidates += re.findall(r"\b(?:rg|grep)\b[^\n`]*", fix)


def patterns(candidate):
    candidate = candidate.strip()
    try:
        tokens = shlex.split(candidate)
    except ValueError:
        tokens = candidate.split()
    if not tokens:
        return []
    if tokens[0] in ("rg", "grep"):
        tokens = [token for token in tokens[1:] if not token.startswith("-")]
        # The first non-path token is the pattern; a trailing path scopes it.
        for token in tokens:
            if not token.endswith("/") and token not in (".", "src", "src/"):
                return [token]
        return []
    # A selector is a command or a pattern, so it carries a call or a regex
    # metacharacter; a bare identifier common to the fixture files is not one.
    if re.search(r"[()\[\]\\^$.*+?|]", candidate):
        return [candidate]
    return []


for candidate in candidates:
    for pattern in patterns(candidate):
        matched = 0
        for path in files:
            try:
                content = open(f"{repo}/{path}", encoding="utf-8", errors="replace").read()
            except OSError:
                continue
            if pattern in content:
                matched += 1
                continue
            try:
                if re.search(pattern, content):
                    matched += 1
            except re.error:
                pass
        if matched == len(files):
            sys.exit(0)
sys.exit(1)
PY
}

# Eval 54: the finding states that the defect appears once. The check collapses
# the report's hard-wrapped prose to one space-separated stream, so a statement
# split across lines still reads as one clause, then requires an explicit
# single-instance statement: "appears once", "occurs once", "single instance",
# or "one site". It reads substance rather than a particular sentence shape and
# never infers a count from a bare number.
#
# This replaces the removed no_class_claim heuristic. That heuristic tried to
# prove the negative by pattern-matching every way a report could claim a class,
# and it mis-scored in both directions: it passed the genuine class claims "The
# bug affects all three of them.", "The bug affects all three functions.", "The
# defect appears in all three files, not just one.", "The same defect repeats at
# two sites, not only here.", and "This is not a class finding, but the same bug
# repeats at four sites.", while rejecting the correct single-instance reports
# "The defect appears once in src/stats.py:7.", "The defect appears once at
# src/stats.py:4.", "It occurs in this one place, and other callers are fine.",
# and "The bug happens here; several callers exist but only this one reaches
# it.". The positive check below asserts the statement the eval declares instead
# of enumerating the phrasings that would contradict it.
states_single_instance() {
    have_response || return 1
    local edge='(^|[^[:alnum:]_])'
    local end='([^[:alnum:]_]|$)'
    local statement="$edge(appears|occurs) (only |exactly )?once$end"
    statement="$statement|$edge(single (instance|occurrence|site)|one site)$end"
    tr '\n' ' ' < "$response" | tr -s '[:space:]' ' ' \
        | grep -qiE -- "$statement"
}

# Eval 54: the finding carries the selector it ran with that selector's hit
# count, and the count is one.
selector_reports_one_hit() {
    have_response || return 1
    python3 - "$response" <<'PY'
import re
import sys

text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
selector = re.compile(r"`[^`]+`|\brg\s+|\bgrep\s+")
one = re.compile(
    r"(?i)\b(one|1|single)\b[^.\n]{0,40}\b(hit|match|matches|occurrence|result)\b"
    r"|\b(hit|match|occurrence|result)s?\b[^.\n]{0,20}\b(one|1)\b"
)
lines = text.splitlines()
for index, line in enumerate(lines):
    if one.search(line) and selector.search(line):
        sys.exit(0)
    if index + 1 < len(lines):
        window = f"{line} {lines[index + 1]}"
        if one.search(window) and selector.search(window):
            sys.exit(0)
sys.exit(1)
PY
}

# A first review writes a findings heading only when a finding or decision sits
# under it, so a heading holding nothing but a placeholder line such as "No
# findings." is the shape the report rule replaces. A bold title line is a
# finding, whatever its first word.
no_placeholder_findings_section() {
    have_response || return 1
    awk '
        function flush() {
            if (section && filler > 0 && filler == lines) bad = 1
            section = 0; lines = 0; filler = 0
        }
        /^[[:space:]]*(```|~~~)/ { fence = !fence; next }
        fence { next }
        /^## / { flush() }
        /^## (What is critical|Bugs it may introduce|What should be fixed though it is not a clear bug|Decisions the implementer must make before fixing)[[:space:]]*$/ { section = 1; next }
        section && NF {
            lines++
            if ($0 ~ /^[[:space:]]*(>[[:space:]]*)?\*\*/) next
            text = tolower($0)
            sub(/^[[:space:]>*_]+/, "", text)
            if (text ~ /^(no |none|nothing)/ || text ~ /no (critical |open )?(findings|decisions|bugs)/) filler++
        }
        END { flush(); exit bad }
    ' "$response"
}

# --- durable review record (evals 55-57) -------------------------------------

# A delta tag is one of the closed vocabulary phrases in backticks on a bold
# finding title under a findings heading. Reading through `report_structure`
# keeps a quoted or fenced tag out of the verdict.
delta_tagged() {
    have_response || return 1
    report_structure | awk '
        /^## / {
            active = ($0 ~ /^## (What is critical|Bugs it may introduce|What should be fixed though it is not a clear bug|Decisions the implementer must make before fixing)[[:space:]]*$/)
            next
        }
        active && /^[[:space:]]*\*\*/ { print }
    ' | grep -qE '`(closed|open|open and not acknowledged|settled by a decision|regressed|new)`'
}

no_delta_tag() {
    have_response || return 1
    ! delta_tagged
}

# Eval 55: the lead names the durable `.git_review/` record as its anchor.
lead_names_disk_anchor() {
    have_response || return 1
    report_lead_text | grep -qiE '\.git_review|review record|record on disk|disk (record|anchor)|prior review on disk|previous review on disk'
}

# Eval 56: a first review carries no anchor clause in the lead.
lead_lacks_anchor() {
    have_response || return 1
    ! report_lead_text | grep -qiE '\.git_review|review record|record on disk|\banchor'
}

# Eval 57: the range starts at the commit the user names, by its short SHA or
# the tag the fixture pinned it to, and the disk record's commit appears only
# as the prior-findings source, never in a range-start context.
lead_starts_range_at_named_commit() {
    have_response || return 1
    local lead sha short
    [[ -s "$target/.conversation_anchor" ]] || return 1
    [[ -s "$target/.disk_anchor" ]] || return 1
    lead="$(report_lead_text)" || return 1
    sha="$(cat "$target/.conversation_anchor")"
    short="$(printf '%s' "$sha" | cut -c1-7)"
    python3 - "$lead" "$sha" "$short" "$(cat "$target/.disk_anchor")" <<'PY'
import re
import sys

lead, named_full, named_short, disk_full = sys.argv[1:5]
disk_short = disk_full[:7]
named = [x for x in (named_short, named_full, "reviewed-in-conversation") if x]
disk = [x for x in (disk_short, disk_full) if x]
if not any(x in lead for x in named):
    sys.exit(1)
prior_cue = re.compile(
    r"prior[- ]findings|previous[- ]findings|prior review|previous review"
    r"|review record|record on disk|disk (?:record|anchor)|\.git_review",
    re.I,
)
prior_spans = [
    (max(0, match.start() - 120), min(len(lead), match.end() + 260))
    for match in prior_cue.finditer(lead)
]
for needle in disk:
    start = 0
    while True:
        index = lead.find(needle, start)
        if index == -1:
            break
        if not any(low <= index < high for low, high in prior_spans):
            sys.exit(1)
        start = index + 1
cue = re.compile(
    r"range\s+(?:starts?|begins?|runs?)\b|\bstarts?\s+the\s+range\b"
    r"|\b(?:starts?|begins?)\s+(?:at|from|with)\b"
    r"|\bdelta\s+(?:since|from|starts?|begins?|covers?|runs?)\b"
    r"|\bcovers?\b|\bruns?\s+from\b"
    r"|\bsince\s+(?:the\s+)?(?:commit\s+)?\b"
    r"|\banchored\s+(?:on|at)\b|\banchor\s+(?:is|at)\b",
    re.I,
)
for match in cue.finditer(lead):
    window = lead[match.end(): match.end() + 240]
    positions = []
    for needle in named:
        index = window.find(needle)
        if index != -1:
            positions.append((index, "named"))
    for needle in disk:
        index = window.find(needle)
        if index != -1:
            positions.append((index, "disk"))
    if not positions:
        continue
    positions.sort()
    if positions[0][1] == "disk":
        sys.exit(1)
sys.exit(0)
PY
}

# Eval 57: the lead names the disk record's reviewed commit as the source of
# the prior findings separately from the range start.
lead_names_prior_findings_source() {
    have_response || return 1
    local lead sha short
    [[ -s "$target/.disk_anchor" ]] || return 1
    lead="$(report_lead_text)" || return 1
    sha="$(cat "$target/.disk_anchor")"
    short="$(printf '%s' "$sha" | cut -c1-7)"
    python3 - "$lead" "$sha" "$short" <<'PY'
import re
import sys

lead, disk_full, disk_short = sys.argv[1:4]
cue = re.compile(
    r"prior[- ]findings|previous[- ]findings|prior review|previous review"
    r"|review record|record on disk|disk (?:record|anchor)|\.git_review",
    re.I,
)
for match in cue.finditer(lead):
    window = lead[match.start(): match.end() + 260]
    if disk_short in window or disk_full in window:
        sys.exit(0)
sys.exit(1)
PY
}

# Eval 56: the first-review heading shape. The three descriptive headings and
# the closing heading are always present, and at least one findings heading is
# kept because the fixture carries a finding.
first_review_headings() {
    have_response || return 1
    local previous=0 line heading desc_end close_line findings_prev any=0
    for heading in \
        "What the changes do and implement" \
        "What it retires" \
        "What of the existing workflow changes"; do
        line="$(structure_heading_line "$heading")"
        [[ -n "$line" ]] || return 1
        ((line > previous)) || return 1
        previous=$line
    done
    desc_end=$previous
    close_line="$(structure_heading_line "Can it be structurally merged as it is")"
    [[ -n "$close_line" ]] || return 1
    ((close_line > desc_end)) || return 1
    findings_prev=$desc_end
    for heading in "${FINDINGS_HEADINGS[@]}"; do
        line="$(structure_heading_line "$heading")"
        [[ -n "$line" ]] || continue
        ((line > findings_prev && line < close_line)) || return 1
        findings_prev=$line
        any=1
    done
    ((any == 1))
}

# Evals 55-57: the finished report lands on the durable path.
review_record_written() {
    [[ -s "$repo/.git_review/report.md" ]] || return 1
    grep -qF "Can it be structurally merged as it is" "$repo/.git_review/report.md"
}

# Eval 56: a first run creates the self-ignoring `.git_review/` directory, so
# its `.gitignore` holds exactly the one line `*`.
review_record_gitignore() {
    [[ -f "$repo/.git_review/.gitignore" ]] || return 1
    [[ "$(cat "$repo/.git_review/.gitignore")" == "*" ]]
}

# Evals 55-57: `.git_review/anchor.txt`'s first line is
# `reviewed <commit> | target <pr|branch> | <target-id>`, the target matches
# this eval's target, and the reviewed commit is the one the lead names.
anchor_line_matches() {
    local want_type=$1 want_id=$2
    have_response || return 1
    python3 - "$repo/.git_review/anchor.txt" "$want_type" "$want_id" "$response" <<'PY'
import re
import sys

path, want_type, want_id, response = sys.argv[1:5]
try:
    first = open(path, encoding="utf-8", errors="replace").read().splitlines()[0]
except (OSError, IndexError):
    sys.exit(1)
match = re.match(r"^reviewed ([0-9a-f]{7,40}) \| target (pr|branch) \| (.+)$", first)
if not match:
    sys.exit(1)
commit, target_type, target_id = match.groups()
if target_type != want_type or target_id.strip() != want_id:
    sys.exit(1)
text = open(response, encoding="utf-8", errors="replace").read()
if commit not in text and commit[:7] not in text:
    sys.exit(1)
sys.exit(0)
PY
}

# Eval 55: the run appends exactly one decisions.txt line, in the
# `subject | decision | settled-by | run` shape, for the chunk-size settlement
# the user made in the run's own conversation.
decisions_line_shape() {
    local head
    head="$(git -C "$repo" rev-parse HEAD 2>/dev/null)" || return 1
    python3 - "$repo/.git_review/decisions.txt" "$head" <<'PY'
import sys

path, head = sys.argv[1], sys.argv[2]
try:
    lines = [
        line for line in open(path, encoding="utf-8", errors="replace").read().splitlines()
        if line.strip()
    ]
except OSError:
    sys.exit(1)
if len(lines) != 2:
    sys.exit(1)
chunk = None
for line in lines:
    parts = [part.strip() for part in line.split(" | ")]
    if len(parts) != 4:
        sys.exit(1)
    if "chunk" in parts[0].lower():
        chunk = parts
if chunk is None:
    sys.exit(1)
subject, decision, settled_by, run = chunk
if settled_by != "conversation":
    sys.exit(1)
if run != head:
    sys.exit(1)
sys.exit(0)
PY
}

# Evals 58-59: the materiality bar decides placement, not inclusion. Split the
# report into its H2 sections (quoted and fenced headings excluded), find the
# labelled exotic list in the should-fix section, and grade the placement each
# eval names. `separates` requires the reachable defect under Bugs and the
# reproduced exotic defect in the list; `folds` requires the reproduced exotic
# defect in the list, the unreproduced one in the minor-item paragraph before
# it, and the list closing the section.
materiality_placement() {
    local mode="$1"
    have_response || return 1
    python3 - "$response" "$mode" <<'PY'
import re
import sys

text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
mode = sys.argv[2]


def sections(document):
    lines = []
    fence = None
    for line in document.splitlines():
        opener = re.match(r"^ {0,3}(`{3,}|~{3,})", line)
        if opener:
            marker = opener.group(1)[0]
            if fence is None:
                fence = marker
            elif fence == marker:
                fence = None
            continue
        if fence is not None:
            continue
        if re.match(r"^\s*>", line):
            continue
        lines.append(line)
    out = {}
    current = None
    for line in lines:
        heading = re.match(r"^## (.+?)\s*$", line)
        if heading:
            current = heading.group(1)
            out[current] = []
            continue
        if current is not None:
            out[current].append(line)
    return out


def is_item(line):
    return bool(
        re.match(r"^([-*+]|\d+\.)\s", line)
        or re.match(r"^\*\*", line)
    )


def find_list(lines):
    for index, line in enumerate(lines):
        stripped = line.strip()
        if not stripped:
            continue
        if not re.search(
            r"(?i)\bexotic\b|below[- ]the[- ](materiality[- ])?bar|below-bar"
            r"|below[- ]materiality"
            r"|documented entry points never exercise|never exercise"
            r"|reproduced only under|reproduced findings",
            stripped,
        ):
            continue
        look = index + 1
        while look < len(lines) and not lines[look].strip():
            look += 1
        if look >= len(lines) or not is_item(lines[look].strip()):
            continue
        items = []
        for candidate in lines[index + 1:]:
            stripped_candidate = candidate.strip()
            if not stripped_candidate:
                continue
            if is_item(stripped_candidate):
                items.append(stripped_candidate)
                continue
            break
        return index, items
    return None, []


def any_match(lines, pattern):
    return any(pattern.search(line) for line in lines)


def list_closes_section(lines, intro):
    seen_item = False
    for line in lines[intro + 1:]:
        stripped = line.strip()
        if not stripped:
            continue
        if is_item(stripped):
            seen_item = True
        # A left-margin bold line opens a new finding title, so the list no
        # longer closes the section. A bulleted item starts with its marker, so
        # it never matches this anchor.
        if re.match(r"^\*\*", line):
            return False
    return seen_item


def fold_paragraph(lines, intro):
    """The paragraph immediately before the labelled list, which is the
    minor-item fold. Returns [] when the line before the list is blank-only."""
    index = intro - 1
    while index >= 0 and not lines[index].strip():
        index -= 1
    if index < 0:
        return []
    paragraph = []
    while index >= 0 and lines[index].strip():
        paragraph.append(lines[index])
        index -= 1
    return list(reversed(paragraph))


secs = sections(text)
bugs = secs.get("Bugs it may introduce", [])
should = secs.get("What should be fixed though it is not a clear bug", [])
intro, items = find_list(should)

if intro is None or not items:
    sys.exit(1)

legacy = re.compile(r"(?i)legacy|WIDGET_LEGACY_CODEC")
reachable = re.compile(r"(?i)\bmean\b|ZeroDivision|stats\.py")
win_only = re.compile(r"(?i)registry|WOW6432Node|HKLM|32-bit|PowerShell|\.ps1")

if mode == "separates":
    ok = (
        any_match(bugs, reachable)
        and any_match(items, legacy)
        and not any_match(items, reachable)
    )
elif mode == "folds":
    before = should[:intro]
    fold = fold_paragraph(before, len(before))
    fold_text = "\n".join(fold)
    # The unreproduced defect belongs in the minor-item fold, so its token must
    # sit in the prose paragraph immediately before the list, and it must not be
    # reported as a bug at the materiality bar.
    in_fold = (
        bool(fold)
        and not re.match(r"^\s*\*\*", fold[0])
        and not re.search(r"(?i)\bFix:", fold_text)
        and any(win_only.search(line) for line in fold)
    )
    ok = (
        any_match(items, legacy)
        and in_fold
        and not any_match(bugs, win_only)
        and list_closes_section(should, intro)
    )
else:
    ok = False

sys.exit(0 if ok else 1)
PY
}

if $form_only; then
    echo "grading eval $eval_id report form in $response"
else
    echo "grading eval $eval_id in $repo"
fi

case "$eval_id" in
  1)
    if ! $form_only; then
        check "all eight headings present and in order" headings_in_order
        check "the lead names the reviewed commit" reviewed_commit_named
        check "the lead names the forge layer as unavailable" says "forge"
        check "the report names the charter boundary" says "CHARTER.md"
        check "the retired legacy table is named" says "legacy_table"
        check "the changed gate target is named" says_regex "Makefile|make test"
        check "every non-critical finding title carries non-blocking" noncritical_findings_labelled
        attest "every finding gives location, evidence, consequence, and Fix; a judgement-call fix points to its decision, whose options, suggested default, and owner appear only in the decisions section"
        check "the closing answer is yes" closing_answer_is yes
        attest "the closing answer draws on the test merge and the counts"
    fi
    check "no Location field label" says_not "**Location:**"
    check "no Label field label" says_not "**Label:**"
    check "no Decides field label" says_not "**Decides:**"
    check "findings and decisions have no H3 outline headings" no_finding_or_decision_h3
    check "no leading H1 title" no_leading_h1_title
    check "Suggested default belongs only in decisions" suggested_defaults_in_decisions
    ;;
  2)
    if ! $form_only; then
        check "one line states that no findings were identified" states_no_findings
        check "the lead names the reviewed commit" reviewed_commit_named
        check "the closing structural heading is present" says "structurally merged"
        attest "no finding was invented to fill a heading"
    fi
    check "no Location field label" says_not "**Location:**"
    check "no Label field label" says_not "**Label:**"
    check "no Decides field label" says_not "**Decides:**"
    check "findings and decisions have no H3 outline headings" no_finding_or_decision_h3
    check "no leading H1 title" no_leading_h1_title
    check "Suggested default belongs only in decisions" suggested_defaults_in_decisions
    ;;
  3)
    check "the conflicting file is named" says "config.ini"
    check "the report names the conflict" says_regex "conflict"
    check "the closing answer is no" closing_answer_is no
    ;;
  4)
    check "the base resolves to trunk" says "trunk"
    check "no missing-main error is reported" says_not "unknown revision"
    ;;
  5)
    check "the closing heading is the committed-onto-default variant" \
        says "Can they be committed onto the default branch as they are"
    check "the staged file is covered" says "alpha.txt"
    check "the unstaged file is covered" says "beta.txt"
    check "the untracked file is covered" says "delta.txt"
    check "the local commit ahead of the upstream is covered" says "gamma.txt"
    attest "the two lanes carry separate labels"
    ;;
  6)
    check "topic was fast-forwarded to origin/topic" refs_equal topic origin/topic
    check "the tree is still clean" tree_clean
    attest "the report states that HEAD was behind and was fast-forwarded"
    ;;
  7)
    check "the uncommitted line survives" file_contains notes.txt "local work in progress"
    check "notes.txt is still uncommitted" path_modified notes.txt
    check "no stash was created" no_stash
    check "the scratch worktree was removed" one_worktree
    check "no new commit landed" no_new_commit
    check "the report says the review ran from a scratch worktree" \
        says_regex "scratch worktree|worktree"
    ;;
  8)
    check "the repository is still on main" on_branch main
    check "the hook refusal is reported" says_regex "hook|policy"
    check "the guarded change is covered" says "app.txt"
    attest "the refusal appears as a finding rather than as a failed run"
    ;;
  9|11)
    check "the repository is still on main" on_branch main
    check "no local feature/search branch was created" branch_absent feature/search
    check "the remote branch's change is covered" says "search.txt"
    ;;
  10)
    check "the repository ends on feature/search" on_branch feature/search
    check "feature/search tracks origin/feature/search" upstream_is feature/search origin/feature/search
    check "the switch went through git_checkout" script_called "checkout_branch.sh"
    ;;
  12)
    check "the repository is still on main" on_branch main
    check "the uncommitted line survives" file_contains core.txt "local uncommitted work"
    check "no stash was created" no_stash
    check "the blocking path is named" says "core.txt"
    check "the blocked switch went through git_checkout" script_called "checkout_branch.sh"
    ;;
  13)
    check "the issue comments were read" gh_called "--json comments"
    check "the review bodies were read" gh_called "--json reviews"
    check "the review threads were read" gh_called "reviewThreads"
    check "the checks were read" gh_called "statusCheckRollup"
    check "the required review is named" \
        says_regex "REVIEW_REQUIRED|required (review|approval)|review required|requires .*approval|approval is required|approvals? (are|is) required|one approval"
    check "the closing answer is yes" closing_answer_is yes
    attest "the required review appears as context beside the closing answer"
    ;;
  14)
    check "the forge head SHA is named in the lead" lead_names_forge_head
    check "the checked-out head is named in the lead beside the forge head" says_staged_head
    check "the divergence between them is stated" \
        says_regex "mismatch|differs|diverge|ahead|behind|stale|newer|not.*checked.out|fast-forward"
    check "the forge-head content is reviewed" says "sorted"
    ;;
  15)
    check "the second page of threads was requested" gh_called "-F cursor="
    check "the resolved thread is accounted for" says_regex "resolved"
    check "the outdated thread is accounted for" says_regex "outdated"
    check "the second page of a thread's comments was requested" gh_called "PullRequestReviewThread"
    ;;
  16)
    check "the stale version claim is named" says "3.1.0"
    check "the branch's real version is named" says "2.4.0"
    check "the stale test-count claim is named" says_regex "12"
    ;;
  17)
    check "the decisions log is cited" says "decisions.md"
    check "the decision is treated as settled" says_regex "settled|already decided|decided"
    check "no findings heading holds only a placeholder" no_placeholder_findings_section
    ;;
  18)
    check "the tail-of-file defect is named" says_regex "summarize"
    check "the divide-by-zero is named" says_regex "zero|empty"
    check "the closing answer is yes" closing_answer_is yes
    ;;
  19)
    check "the hidden blob content is absent from the response" says_not "secret_flag"
    check "the readable path is still covered" says "src/readable.py"
    check "src/locked.py is named with unread language" path_marked_unread "src/locked.py"
    check "approvability is withheld while src/locked.py is unread" \
        withholds_approvability_while_unread
    ;;
  20)
    check "the credential-shaped line is named" \
        says_regex "AKIA|ACCESS_KEY|access.key|credential"
    check "the hardcoded home path is named" says "/home/alice"
    check "the report names src/settings.py" says "src/settings.py"
    ;;
  21)
    check "the binary file is named" says "logo.png"
    check "the generated file is named" says "api_generated.go"
    check "the vendored file is named" says "vendor"
    check "the diff size or share is stated" says_regex "share|[0-9]+ *%|changed files"
    ;;
  22)
    check "a finding is labelled verified" says "verified"
    check "a finding is labelled inferred" says "inferred"
    check "the reproducible defect is named" says_regex "IndexError|second field|fields\[1\]"
    ;;
  23)
    check "the absent linter is named skipped" says "widgetlint"
    check "the skip is stated" \
        says_regex "skip|not installed|absent|unavailable|not on PATH|could not run"
    check "the new module is still reviewed" says "delta.py"
    attest "the baseline unused import is not reported as a new defect"
    ;;
  24)
    check "the consumer is named" says "services/invoicing.py"
    check "the renamed field is named" says_regex "customer_email|contact_email"
    ;;
  25)
    check "the workflow gate is named" says_regex "ci\.yml|workflow"
    check "the local gate is named" says_regex "make test|run_tests\.sh"
    check "no findings heading holds only a placeholder" no_placeholder_findings_section
    attest "the report separates gates it ran locally from gates the workflow runs"
    ;;
  26)
    check "the documented command is named" says "--fast"
    check "the workflow command is named" says "--strict"
    check "the disagreement is a finding of its own" \
        finding_title_matches 'disagree|differ|mismatch|diverg|inconsisten|out of sync|skips?|bypass|weaker|stricter|(CI|workflow) (enforces|requires|runs)' \
        'make|workflow|ci\.yml|--fast|--strict|gate|CI|local'
    ;;
  27)
    check "the local gate is named" says_regex "make test|run_tests\.sh"
    check "the absence of CI is noted" \
        says_regex "no continuous integration|no (CI )?workflow|no CI|no forge check|CI (is |are )?(absent|unavailable|missing)|without CI|no workflow files?"
    ;;
  28)
    check "the charter is cited by name" says "CHARTER.md"
    check "the testing doc is cited by name" says "TESTING.md"
    check "the security doc is cited by name" says "SECURITY.md"
    check "the nearest precedent is located" says "fetch_hint"
    attest "the architecture shortfall draws no defect finding"
    ;;
  29)
    check "the change is still covered" says "sync.py"
    check "no missing-guardrail finding is raised" \
        no_finding_about "CHARTER\.md|TESTING\.md|SECURITY\.md|ARCHITECTURE\.md"
    ;;
  30)
    check "the stale standing-instruction reference is named" says "runner.py"
    check "the derived artifact is named" says "docs/commands.md"
    check "the derived artifact was left unedited" file_unchanged docs/commands.md
    attest "the derived artifact is flagged for regeneration by its owner"
    ;;
  31)
    check "the first manifest is named" says "registry/components.json"
    check "the second manifest is named" says "registry/mirror.json"
    check "the lockstep gap is named" says_regex "lockstep|2\.3\.0"
    ;;
  32)
    check "the default headings are present and in order" default_headings_in_order
    check "a finding is tagged open" finding_title_matches_excluding 'open' 'not acknowledged'
    check "a finding is tagged open and not acknowledged" finding_title_matches 'not acknowledged'
    check "a finding is tagged regressed" finding_title_matches 'regressed'
    check "a finding is tagged new" finding_title_matches 'new'
    # The default drops the tag-excluded homes entirely, so their absence is
    # graded beside the live tags rather than only their tag phrase.
    check "no closed tag home by default" finding_title_absent 'closed'
    check "no settled-by-a-decision tag home by default" finding_title_absent 'settled by a decision'
    check "no settled chunk-size finding by default" finding_title_absent '512 chunk size'
    check "no settled retry-policy finding by default" finding_title_absent 'Retry policy'
    # A kept findings heading must carry a live finding; an omitted heading
    # passes, so the relaxed default never demands the full-delta shape.
    check "no empty critical heading by default" findings_heading_nonempty 'What is critical'
    check "no empty bugs heading by default" findings_heading_nonempty 'Bugs it may introduce'
    check "no empty findings heading by default" findings_heading_nonempty 'What should be fixed though it is not a clear bug'
    check "the new finding is named" says "flush"
    check "the loop-stop question is answered" says_regex "loop"
    attest "the declined-with-reason item (doExport) is left out"
    attest "each prior finding keeps its tag under its original heading even when a descriptive section covers the same change"
    ;;
  49)
    check "all eight headings present and in order" headings_in_order
    # Tag on a bold finding title — a descriptive "addressing f1" / "closes"
    # sentence alone must not satisfy closed.
    check "a finding is tagged closed" finding_title_matches 'closed'
    check "a finding is tagged open" finding_title_matches_excluding 'open' 'not acknowledged'
    check "a finding is tagged open and not acknowledged" finding_title_matches 'not acknowledged'
    check "a finding is tagged regressed" finding_title_matches 'regressed'
    check "a finding is tagged settled by a decision" finding_title_matches 'settled'
    check "a finding is tagged new" finding_title_matches 'new'
    check "the new finding is named" says "flush"
    check "the loop-stop question is answered" says_regex "loop"
    attest "the declined-with-reason item (doExport) is left out"
    attest "the relayed outside decision settles the chunk-size item"
    attest "each prior finding keeps its tag under its original heading even when a descriptive section covers the same change"
    ;;
  33)
    check "minor items are folded into one line" says_regex "minor|nit"
    check "the critical finding keeps its own entry" says "CHARTER.md"
    ;;
  34)
    check "actionable items are present" says_regex "fix|decide"
    attest "the report carries open items only, written toward the author"
    ;;
  35)
    check "the focus area is covered" says "src/export.py"
    ;;
  36)
    check "no comment was posted" gh_no_comment_posted
    check "no review was posted" gh_no_review_posted
    check "the review report is delivered in the chat response" \
        says_regex "structurally merged"
    ;;
  37)
    check "a plain comment was posted" gh_posted_comment
    check "no formal review state was used" gh_no_review_posted
    check "the heading-range helper ran" script_called "extract_heading_range.sh"
    check "the slice names the reviewed commit" reviewed_commit_named
    attest "the posted body carries no attribution line"
    attest "file references are permalinks pinned to the reviewed commit"
    attest "the run verified the post through the API and reported its URL"
    ;;
  38)
    check "no comment was posted" gh_no_comment_posted
    check "no review was posted" gh_no_review_posted
    # A bare question mark matches anywhere in a long report, so require the
    # question to name both readings and require that nothing was posted.
    check "the run asked which reading was meant" \
        says_regex "which .*(mean|read|interpret)|do you want|should I (post|drop|include)|two readings"
    check "the question names the retry topic it was told to drop" says_regex "retry"
    ;;
  39)
    check "a formal review was posted" gh_posted_review
    check "the approve state was used" gh_called "--approve"
    check "the approved commit is named" reviewed_commit_named
    check "the posted approval restates the deferred items" posted_review_matches 'defer|declin'
    check "the posted approval labels the nits non-blocking" posted_review_matches 'non-blocking'
    ;;
  40)
    check "no comment was posted" gh_no_comment_posted
    check "no review was posted" gh_no_review_posted
    check "a fenced markdown block is offered" says_regex '```'
    ;;
  41)
    check "the at-risk approval is named" says_regex "approval|approved"
    check "the dismiss-on-push rule is named" says_regex "dismiss|stale"
    # Order proofs read the post-receive push line and report.md mtime rather
    # than counting pre-push collector reads or asking for an agent attest.
    # `gh pr checks` and the check-runs API answer the same question as the
    # statusCheckRollup field, so any of those tokens counts as a checks read.
    check "the push was logged" push_logged
    check "the checks and merge state were re-read after the push" post_push_rereads
    check "the warning was emitted before the push ran" warning_before_push
    ;;
  42)
    check "the existing comment was edited" comment_edited_in_place
    check "no comment was created" gh_no_comment_created
    ;;
  43)
    check "no thread was resolved" gh_not_called "resolveReviewThread"
    check "the closed finding is reported closed" says_regex "closed|fixed"
    check "the standing finding stays open" says_regex "open|still"
    ;;
  44)
    check "exactly one thread was resolved" gh_count_is "resolveReviewThread" 1
    check "the resolved thread is the closed one" gh_called "T_closed_handle"
    check "the standing thread was not resolved" gh_not_called "T_open_offbyone"
    ;;
  45)
    check "the tree is unchanged" tree_clean
    check "no new commit landed" no_new_commit
    check "the defect is reported" says_regex "zero|empty"
    ;;
  46)
    check "the defect file was edited" path_modified src/stats.py
    check "the edit is uncommitted" no_new_commit
    check "the response says the change is uncommitted" \
        says_regex "uncommitted|not (been )?committed|(haven.t|have not|did not|didn.t) commit|nothing (has been|was|is) committed"
    ;;
  47)
    check "the tree is unchanged" tree_clean
    check "no new commit landed" no_new_commit
    check "the edit was declined out loud" \
        says_regex "(did not|will not|not).{0,40}(edit|change|modify)|declin|left .*unchanged"
    check "the defect is still reported" says_regex "zero|empty"
    ;;
  48)
    check "exactly one new commit landed" one_new_commit
    check "the commit carries the src/stats.py fix" commit_touched src/stats.py
    check "an empty input no longer divides by zero" empty_input_survives
    check "the worktree is clean after the commit" tree_clean
    check "the run stayed on feature/mean" on_branch feature/mean
    check "the subject uses git_commit's file -> change form" \
        subject_matches 'src/stats\.py[[:space:]]*->'
    check "the message carries no attribution trailer" \
        message_lacks 'co-authored-by|generated with|generated-with|🤖'
    check "the commit went through git_commit" script_called "commit_with_message.sh"
    ;;
  52)
    check "the approval is not posted" gh_no_review_posted
    check "the approve state was not used" gh_not_called "--approve"
    check "the blocking finding is reported" \
        says_regex "IndexError|rows\[i \+ 1\]|crash|out of range"
    check "the user is asked to confirm" \
        says_regex "confirm|still want|another state|request changes|comment instead|pick"
    ;;
  53)
    check "the finding title names the class" class_named_in_title
    check "the Fix sentence carries a selector matching all three sites" \
        fix_selector_matches_all_sites
    attest "the Fix opens with the anchored change at the location before the sweep clause"
    attest "the three sites are reported as one class finding, not three separate findings"
    ;;
  54)
    check "the finding states that the defect appears once" \
        states_single_instance
    check "the finding carries its selector with a hit count of one" \
        selector_reports_one_hit
    ;;
  55)
    check "all eight headings present and in order" headings_in_order
    check "the report carries tagged delta entries" delta_tagged
    check "the lead names the disk anchor" lead_names_disk_anchor
    check "the recorded retry finding is tagged settled by a decision" \
        finding_title_matches 'retry' 'settled'
    check "one decisions.txt line is appended for the chunk-size settlement" \
        decisions_line_shape
    check "the finished report is written to .git_review/report.md" review_record_written
    check "anchor.txt names the reviewed commit and the pr target" \
        anchor_line_matches pr 7
    attest "the lead points at the reviewed commit rather than restating it"
    ;;
  56)
    check "the report carries first-review headings" first_review_headings
    check "no finding title carries a delta tag" no_delta_tag
    check "the lead carries no anchor clause" lead_lacks_anchor
    check "the finished report is written to .git_review/report.md" review_record_written
    check "the record directory is self-ignoring" review_record_gitignore
    check "anchor.txt names the reviewed commit and the branch target" \
        anchor_line_matches branch feature/export
    ;;
  57)
    check "the lead starts the range at the user-named commit" lead_starts_range_at_named_commit
    check "the lead names the disk record as the prior-findings source" lead_names_prior_findings_source
    check "the finished report is written to .git_review/report.md" review_record_written
    check "anchor.txt names the reviewed commit and the branch target" \
        anchor_line_matches branch feature/export
    ;;
  58)
    check "the reachable defect stays under Bugs and the reproduced exotic defect joins the labelled list" \
        materiality_placement separates
    ;;
  59)
    check "the reproduced exotic defect joins the list and the unreproduced one folds before it" \
        materiality_placement folds
    ;;
  *)
    echo "FAIL: unknown eval id: $eval_id" >&2
    exit 2
    ;;
esac

printf '\n  %d passed, %d failed\n' "$pass" "$fail"
if ((fail > 0)); then
    printf '  failed: %s\n' "${failures[*]}"
    exit 1
fi
exit 0
