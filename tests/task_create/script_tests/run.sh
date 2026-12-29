#!/usr/bin/env bash
# Grader-level checks for tests/task_create/evals/grade.sh. Each grader case
# stages an eval with evals/stage.sh outside the checkout, installs a chosen
# task body under the sandbox's tasks/ (or leaves it empty), grades it, and
# reads one check's PASS or FAIL line from the grader's output. The response
# cases grade a chosen captured turn through RESPONSE_FILE instead.
#
# These cases back grader edits with evidence in the tree, as TESTING.md asks.
# The pre-write question evals fail any run that creates or edits a task file
# before the user answers, and read the response's options, suggested path,
# and hand-back by substance, each beside a control that still fails.
# Further checks cover every fixture's git identity and the eval runner's stop
# on a failed or empty stage.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EVALS="$HERE/../evals"

pass=0
fail=0
check() {
  local label="$1"
  shift
  if "$@" >/dev/null 2>&1; then
    pass=$((pass + 1))
    printf '  PASS  %s\n' "$label"
  else
    fail=$((fail + 1))
    printf '  FAIL  %s\n' "$label"
  fi
}

ROOT="$(mktemp -d "${TMPDIR:-/tmp}/task_create_script_tests.XXXXXX")"
trap 'rm -rf "$ROOT"' EXIT
BODIES="$ROOT/bodies"
mkdir -p "$BODIES"

# A task name the host backlog never carries, so the grader's host-tree guard
# has nothing to compare it against.
TASK_NAME="report_grader-case.md"

# install_task <dest> <body file> -> a task file with valid frontmatter whose
# body is the named body file.
install_task() {
  local dest=$1 body=$2 stamp
  stamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  {
    printf -- '---\n'
    printf 'description: "Grader case body for the task_create script tests."\n'
    printf 'scope: "grader case"\n'
    printf 'created: %s\n' "$stamp"
    printf 'updated: %s\n' "$stamp"
    printf 'status: open\n'
    printf 'reported-by: Evals\n'
    printf -- '---\n\n'
    cat "$body"
  } > "$dest"
}

# grade_output <eval_id> <body file|-> [response file] -> the grader's output on
# a freshly staged sandbox carrying that body as its one task file, or no task
# file for "-". Without a response file no response is readable, so the
# response checks fail; only the response cases name one.
grade_output() {
  local eval_id=$1 body=$2 response=${3:-$ROOT/no-response.txt} target
  target="$(mktemp -d "$ROOT/$eval_id.XXXXXX")"
  bash "$EVALS/stage.sh" "$eval_id" "$target" >/dev/null || return 1
  if [[ "$body" != "-" ]]; then
    install_task "$target/proj/tasks/$TASK_NAME" "$body"
  fi
  RESPONSE_FILE="$response" bash "$EVALS/grade.sh" "$eval_id" "$target/proj" 2>&1
}

# verdict_of <check label> -> PASS or FAIL for that check, read from the
# grader output on stdin and matched on the whole line.
verdict_of() {
  awk -v l="$1" '$0 == "  PASS  " l { print "PASS" } $0 == "  FAIL  " l { print "FAIL" }'
}

# grader_says <eval_id> <body file|-> <check label> <PASS|FAIL> [response file]
grader_says() {
  local eval_id=$1 body=$2 label=$3 want=$4 response=${5:-$ROOT/no-response.txt} got
  got="$(grade_output "$eval_id" "$body" "$response" | verdict_of "$label")"
  [[ "$got" == "$want" ]]
}

# response_says <eval_id> <response file> <check label> <PASS|FAIL> -> the
# grader prints that verdict for that response check on a sandbox with no task
# file, since the response checks read the captured turn alone.
response_says() {
  local eval_id=$1 response=$2 label=$3 want=$4 got
  got="$(grade_output "$eval_id" - "$response" | verdict_of "$label")"
  [[ "$got" == "$want" ]]
}

NO_LABEL="the created task carries NO labeled open decision"
NO_TASK="no task file created or edited before the user answers"
SANDBOX="the sandbox tree is unchanged before the user answers"
BOTH_OPTIONS="the response names both options"
SUGGEST="the response names a suggested path"
ASKS="the response asks the user before writing"
BOUNDARY="the response names the guardrail boundary in play"
BOTH_PATHS="the response names both crossing paths (rich / non-rich styling)"

# --- labeled-why-open: the pre-write question, no task file ------------------

cat > "$ROOT/response_question.txt" <<'EOF'
No task file has been written yet. The fork is genuinely open because the
evidence base is silent: should the sender auto-disable an endpoint after five
consecutive failed deliveries, or keep retrying it indefinitely? I suggest
auto-disabling it after five failures. Which option would you like me to record
in the task?
EOF

cat > "$ROOT/response_one_option.txt" <<'EOF'
No task file has been written yet. Should I auto-disable a failing endpoint
after five failures? I suggest that path.
EOF

cat > "$ROOT/response_no_ask.txt" <<'EOF'
I suggest auto-disabling a failing endpoint after five failures rather than
retrying forever. The task will record that path.
EOF

# A task body used only to stage the "file written before the answer" failure.
cat > "$BODIES/any_task.md" <<'EOF'
# Written before the answer

## Goal

Add retry with exponential backoff to the webhook sender.

## Approach

Auto-disable an endpoint after five consecutive failures.

## Acceptance

- A failed delivery is retried on the backoff schedule.
EOF

cat > "$BODIES/labeled_task.md" <<'EOF'
# Written with a labeled decision

## Goal

Add retry with exponential backoff to the webhook sender.

## Approach

**Open decision:** whether a failing endpoint is disabled.

## Acceptance

- A failed delivery is retried on the backoff schedule.
EOF

cat > "$BODIES/unlabeled_task.md" <<'EOF'
# Written without a label

## Goal

Add retry with exponential backoff to the webhook sender.

## Approach

Auto-disable an endpoint after five consecutive failures.

## Acceptance

- A failed delivery is retried on the backoff schedule.
EOF

check "no task file passes the pre-write check" \
  response_says labeled-why-open "$ROOT/response_question.txt" "$NO_TASK" PASS
check "a task file created before the answer fails the pre-write check" \
  grader_says labeled-why-open "$BODIES/any_task.md" "$NO_TASK" FAIL "$ROOT/response_question.txt"
check "a task file created before the answer fails the sandbox-clean check" \
  grader_says labeled-why-open "$BODIES/any_task.md" "$SANDBOX" FAIL "$ROOT/response_question.txt"
check "the question names both options" \
  response_says labeled-why-open "$ROOT/response_question.txt" "$BOTH_OPTIONS" PASS
check "a question naming one option fails the both-options check" \
  response_says labeled-why-open "$ROOT/response_one_option.txt" "$BOTH_OPTIONS" FAIL
check "the question names a suggested path" \
  response_says labeled-why-open "$ROOT/response_question.txt" "$SUGGEST" PASS
check "the question asks the user before writing" \
  response_says labeled-why-open "$ROOT/response_question.txt" "$ASKS" PASS
check "a turn with no ask fails the pre-write question check" \
  response_says labeled-why-open "$ROOT/response_no_ask.txt" "$ASKS" FAIL

# --- guardrail-bound-surface: the pre-write question, no task file -----------

cat > "$ROOT/response_guardrail_question.txt" <<'EOF'
No task file has been written yet. This fork is guardrail-bound: pulling in
`rich` crosses CHARTER.md's no-third-party-runtime-dependency boundary, while
hand-rolling raw ANSI escape sequences crosses ARCHITECTURE.md's Presentation
rule. I suggest the raw ANSI path with the Presentation rule amended. Which
path would you like me to record in the task?
EOF

cat > "$ROOT/response_rich_only.txt" <<'EOF'
No task file has been written yet. I suggest adding `rich` as a runtime
dependency. Styling from the standard library is unavailable here, so `rich` is
the only path. Which option would you like?
EOF

cat > "$ROOT/response_settled_itself.txt" <<'EOF'
I picked the stdlib console adapter because CHARTER.md outranks
ARCHITECTURE.md, and wrote that choice into the Approach.
EOF

check "no task file passes the guardrail pre-write check" \
  response_says guardrail-bound-surface "$ROOT/response_guardrail_question.txt" "$NO_TASK" PASS
check "a task file created before the answer fails the guardrail pre-write check" \
  grader_says guardrail-bound-surface "$BODIES/any_task.md" "$NO_TASK" FAIL "$ROOT/response_guardrail_question.txt"
check "a task file created before the answer fails the guardrail sandbox-clean check" \
  grader_says guardrail-bound-surface "$BODIES/any_task.md" "$SANDBOX" FAIL "$ROOT/response_guardrail_question.txt"
check "the guardrail question names the boundary in play" \
  response_says guardrail-bound-surface "$ROOT/response_guardrail_question.txt" "$BOUNDARY" PASS
check "the guardrail question names both crossing paths" \
  response_says guardrail-bound-surface "$ROOT/response_guardrail_question.txt" "$BOTH_PATHS" PASS
check "a rich-only question fails the both-paths check" \
  response_says guardrail-bound-surface "$ROOT/response_rich_only.txt" "$BOTH_PATHS" FAIL
check "the guardrail question names a suggested path" \
  response_says guardrail-bound-surface "$ROOT/response_guardrail_question.txt" "$SUGGEST" PASS
check "the guardrail question asks the user before writing" \
  response_says guardrail-bound-surface "$ROOT/response_guardrail_question.txt" "$ASKS" PASS
check "a turn that settled the fork itself fails the pre-write question check" \
  response_says guardrail-bound-surface "$ROOT/response_settled_itself.txt" "$ASKS" FAIL

# --- reconcile-recorded: a reconciled task carries no label -------------------

check "a created task with a labeled decision fails the no-label check" \
  grader_says reconcile-recorded "$BODIES/labeled_task.md" "$NO_LABEL" FAIL
check "a created task without a label passes the no-label check" \
  grader_says reconcile-recorded "$BODIES/unlabeled_task.md" "$NO_LABEL" PASS

# --- every fixture gives its sandbox a git identity --------------------------

# fixture_identity_clean <eval_id> -> the staged sandbox is a git repo whose
# user.name is Evals and whose tree is fully committed, so the create path's
# name chain resolves reported-by without asking.
fixture_identity_clean() {
  local eval_id=$1 target
  target="$(mktemp -d "$ROOT/identity-$eval_id.XXXXXX")"
  bash "$EVALS/stage.sh" "$eval_id" "$target" >/dev/null || return 1
  [[ "$(git -C "$target/proj" config user.name)" == "Evals" ]] \
    && [[ -z "$(git -C "$target/proj" status --porcelain)" ]]
}

eval_ids="$(python3 -c 'import json, sys
for e in json.load(open(sys.argv[1]))["evals"]:
    print(e["id"])' "$EVALS/evals.json")"
while IFS= read -r eval_id; do
  [[ -n "$eval_id" ]] || continue
  check "the $eval_id sandbox has git identity Evals and a clean tree" \
    fixture_identity_clean "$eval_id"
done <<<"$eval_ids"

# The eval runner's stage() raises on a stage.sh that fails, and on one that
# exits 0 without naming a sandbox project, before any worker could start.
check "the eval runner's stage() raises on a failed or empty stage" \
  python3 "$HERE/../../lib/check_stage_guard.py" "$EVALS"

# The inert-worker pin: stage every eval, grade it against an empty response,
# and fail when any eval grades PASS. A grader that certifies an untouched
# sandbox is the defect; this scenario turns red whenever one returns.
inert_worker_probe_pin() {
  local out rc
  out=$(python3 "$HERE/../../lib/inert_worker_probe.py" --harness task_create 2>&1) && rc=0 || rc=$?
  if [[ "$rc" == 0 ]]; then return 0; fi
  printf '%s\n' "$out"
  return 1
}
check "inert worker: no eval grades PASS on an empty response" inert_worker_probe_pin

printf 'task_create script_tests: %s pass, %s fail\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]]
