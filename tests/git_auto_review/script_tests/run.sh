#!/usr/bin/env bash
# Bundled-script unit tests for the git_auto_review skill.
#
# Drives the bundled scripts this skill ships:
#   run_relay.sh       relay init: .gitignore, stem, staleness clear, preseed
#   run_ledger.sh      the regression ledger runner and its exit contract
#   run_snapshot.sh    the round's pre-fix artefacts and the round-1 baseline
#   run_round_diff.sh  the round's fixer-write diff over the pre-fix state
#   run_gate_guard.sh  the gate-window tree capture and comparison
#   run_restore.sh     the Restore procedure against the working tree
#
# Every scenario stages its own git sandbox under scratch/<id>/, so no
# scenario touches the host repository's working tree.
# shellcheck disable=SC2329

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
SKILL_DIR="$REPO_ROOT/plugins/ai_dev/skills/git_auto_review"
SCRIPTS="$SKILL_DIR/scripts"
PXML="$REPO_ROOT/plugins/ai_dev/skills/ai_instruction_formatting/scripts/lint_pseudo_xml.py"
AGENTS_DIR="$REPO_ROOT/plugins/ai_dev/agents"
GRADE_SCRIPT="$REPO_ROOT/tests/git_auto_review/evals/grade.sh"

SCRATCH="$SCRIPT_DIR/scratch"
RESULTS="$SCRIPT_DIR/../results/script_tests.log"

PASS=0
FAIL=0
SCENARIOS=0

mkdir -p "$SCRATCH" "$(dirname "$RESULTS")"
: > "$RESULTS"

log() { printf '%s\n' "$*" | tee -a "$RESULTS" >&2; }

scenario() {
  local id=$1 desc=$2 body=$3 rc=0
  SCENARIOS=$((SCENARIOS + 1))
  log ""
  log "=== $id  $desc ==="
  "$body" || rc=$?
  if [[ $rc -eq 0 ]]; then
    PASS=$((PASS + 1))
    log "  PASS"
  else
    FAIL=$((FAIL + 1))
    log "  FAIL"
  fi
}

assert_file() {
  local label=$1 path=$2
  if [[ -f "$path" ]]; then return 0; fi
  log "    missing file: $label -> $path"
  return 1
}

assert_eq() {
  local label=$1 actual=$2 expected=$3
  if [[ "$actual" == "$expected" ]]; then return 0; fi
  log "    diff: $label"
  log "      expected: $(printf '%q' "$expected")"
  log "      actual:   $(printf '%q' "$actual")"
  return 1
}

assert_contains() {
  local label=$1 file=$2 needle=$3
  if grep -Fq -- "$needle" "$file"; then return 0; fi
  log "    missing text: $label"
  log "      file: $file"
  log "      text: $needle"
  return 1
}

assert_contains_re() {
  local label=$1 file=$2 pattern=$3
  if grep -Eq -- "$pattern" "$file"; then return 0; fi
  log "    missing pattern: $label"
  log "      file: $file"
  log "      pattern: $pattern"
  return 1
}

assert_not_contains_re() {
  local label=$1 file=$2 pattern=$3
  if ! grep -Eq -- "$pattern" "$file"; then return 0; fi
  log "    unwanted pattern: $label"
  log "      file: $file"
  log "      pattern: $pattern"
  return 1
}

# Literal absence. The regex helper above cannot carry a needle whose
# metacharacters would change its meaning, so a quoted old phrase uses this.
assert_not_contains() {
  local label=$1 file=$2 needle=$3
  if ! grep -Fq -- "$needle" "$file"; then return 0; fi
  log "    unwanted text: $label"
  log "      file: $file"
  log "      text: $needle"
  return 1
}

assert_only_model_inherit() {
  local label=$1 file=$2
  if ! grep -Eq '^model:' "$file"; then
    log "    missing model line: $label"
    return 1
  fi
  if grep -E '^model:' "$file" | grep -Fvq 'model: inherit'; then
    log "    non-inherit model line: $label"
    return 1
  fi
  return 0
}

# Seconds on the monotonic clock, for the ignored-set scaling scenario's bounds.
now_seconds() { python3 -c 'import time; print("%.6f" % time.monotonic())'; }

elapsed_seconds() {
  python3 -c 'import sys; print("%.3f" % (float(sys.argv[2]) - float(sys.argv[1])))' \
    "$1" "$2"
}

# Time one command, write its output to the scratch log named for the label,
# print the elapsed seconds, and return the command's exit code.
timed_seconds() {
  local label=$1 start end rc
  shift
  start="$(now_seconds)"
  "$@" >"$SCRATCH/ignored_scaling_$label.out" 2>&1
  rc=$?
  end="$(now_seconds)"
  elapsed_seconds "$start" "$end"
  return "$rc"
}

new_sandbox() {
  local id=$1
  local dir="$SCRATCH/$id"
  rm -rf "$dir"
  mkdir -p "$dir"
  printf '%s\n' "$dir"
}

# pin_stem <dir> <stem>
#
# Writes the harness `.git_auto_review/STEM` marker so the next
# scripts/run_relay.sh call in this sandbox keeps <stem> verbatim instead of
# deriving a suffixed stem. A scenario that asserts a fixed stem directory
# pins it first; the distinct-stem scenarios leave the marker absent.
pin_stem() {
  local dir=$1 stem=$2
  mkdir -p "$dir/.git_auto_review"
  printf '%s\n' "$stem" > "$dir/.git_auto_review/STEM"
}

# A repository whose uncommitted change carries the five changes the Restore
# scenario names: a staged tracked change, a change staged then edited again,
# a tracked-file edit, an edit to a pre-existing untracked file, and a newly
# added untracked file.
stage_five_change_repo() {
  local dir=$1
  (
    set -e
    cd "$dir"
    git init --quiet --initial-branch=main
    git config user.name "Harness"
    git config user.email "harness@example.test"
    mkdir -p d
    printf 'l1\nl2\nl3\n' > d/staged-only.txt
    printf 'a1\na2\na3\n' > d/staged-then-edited.txt
    printf 'b1\nb2\nb3\n' > d/tracked-edit.txt
    git add .
    git commit --quiet -m "base"
    printf 'l1\nL2\nl3\n' > d/staged-only.txt
    printf 'a1\nA2\nA3\n' > d/staged-then-edited.txt
    printf 'b1\nB2\nb3\n' > d/tracked-edit.txt
    git add d/staged-only.txt d/staged-then-edited.txt
    printf 'a1\nA2\nA3\nA4\n' > d/staged-then-edited.txt
    printf 'b1\nB2\nb3\nb4\n' > d/tracked-edit.txt
    printf 'u1\nU2\n' > d/preexisting-untracked.txt
    printf 'n1\nn2\n' > d/new-untracked.txt
  )
}

# ---------------------------------------------------------------- scenarios

s1_files_and_frontmatter() {
  local ok=true agent
  assert_file "skill" "$SKILL_DIR/SKILL.md" || ok=false
  assert_contains "skill name" "$SKILL_DIR/SKILL.md" "name: git_auto_review" || ok=false
  assert_contains_re "skill semver version" "$SKILL_DIR/SKILL.md" '^version: [0-9]+\.[0-9]+\.[0-9]+$' || ok=false
  assert_contains "skill author" "$SKILL_DIR/SKILL.md" "author: Andreas F. Hoffmann" || ok=false
  assert_contains "skill license" "$SKILL_DIR/SKILL.md" "license: MIT" || ok=false
  assert_contains "skill H1" "$SKILL_DIR/SKILL.md" "# git_auto_review" || ok=false
  for agent in auto_gate_git auto_fixer_git auto_verifier_git; do
    local path="$AGENTS_DIR/$agent.md"
    assert_file "$agent agent" "$path" || ok=false
    assert_contains "$agent name" "$path" "name: $agent" || ok=false
    assert_contains_re "$agent semver version" "$path" '^version: [0-9]+\.[0-9]+\.[0-9]+$' || ok=false
    assert_contains "$agent background false" "$path" "background: false" || ok=false
    assert_contains_re "$agent effort max" "$path" '^effort: max$' || ok=false
    assert_contains_re "$agent codex effort xhigh" "$path" '^model_reasoning_effort: xhigh$' || ok=false
    assert_only_model_inherit "$agent model inherits" "$path" || ok=false
  done
  assert_not_contains_re "gate agent carries no readonly" "$AGENTS_DIR/auto_gate_git.md" '^readonly:' || ok=false
  assert_not_contains_re "fixer agent carries no readonly" "$AGENTS_DIR/auto_fixer_git.md" '^readonly:' || ok=false
  assert_contains "verifier agent readonly" "$AGENTS_DIR/auto_verifier_git.md" "readonly: true" || ok=false
  assert_contains "verifier agent read-only tools" "$AGENTS_DIR/auto_verifier_git.md" "tools: Read, Grep, Glob" || ok=false
  $ok
}

s2_pseudo_xml_lints() {
  python3 "$PXML" --quiet "$SKILL_DIR/SKILL.md" \
    "$AGENTS_DIR/auto_gate_git.md" \
    "$AGENTS_DIR/auto_fixer_git.md" \
    "$AGENTS_DIR/auto_verifier_git.md" \
    >>"$RESULTS" 2>&1
}

s3_lane_classification_single_source() {
  local ok=true skill="$SKILL_DIR/SKILL.md"
  assert_contains "lane block exists" "$skill" "<lane_classification>" || ok=false
  assert_contains "staged scan-locus case" "$skill" "(staged)" || ok=false
  assert_contains "staged re-cite case" "$skill" "re-cite to working tree" || ok=false
  assert_contains "branch-range re-cite case" "$skill" "Branch-range re-cite to working tree." || ok=false
  assert_contains "untracked membership case" "$skill" "membership" || ok=false
  assert_contains "catch-all case" "$skill" "Catch-all" || ok=false
  assert_contains "gate loads the block" "$AGENTS_DIR/auto_gate_git.md" "loading the \`git_auto_review\` skill's \`<lane_classification>\` block" || ok=false
  assert_contains "gate reads the lane block from the skill" "$AGENTS_DIR/auto_gate_git.md" "read the block from the skill" || ok=false
  assert_contains "skill carries no second copy in the gate" "$AGENTS_DIR/auto_gate_git.md" "no second copy" || ok=false
  $ok
}

s4_convergence_labels_single_source() {
  local ok=true skill="$SKILL_DIR/SKILL.md" label
  for label in "**Scope anchor.**" "**Regression ledger.**" "**Decisions.**" "**Stop rule.**"; do
    assert_contains "convergence label $label" "$skill" "$label" || ok=false
  done
  assert_not_contains_re "skill drops the severity floor block" "$skill" '<severity_floor>' || ok=false
  assert_not_contains_re "skill drops the severity floor label" "$skill" 'Severity floor' || ok=false
  assert_contains "convergence block exists" "$skill" "<convergence>" || ok=false
  assert_contains "round cap default 5" "$skill" "cap of 5 rounds" || ok=false
  assert_contains "round cap override phrase" "$skill" "round cap <N>" || ok=false
  assert_contains "second ledger failure stop" "$skill" "second **Regression ledger.** failure" || ok=false
  assert_contains "second unmapped stop" "$skill" "second \`<audit_delta>\` unmapped-hunk result" || ok=false
  assert_contains "self-written consecutive stop" "$skill" "two consecutive rounds whose qualifying findings all sit in code the loop wrote in an earlier round" || ok=false
  for label in "per-round record" "not-applied record" "final-state block" "earlier-fix" "decision-pending" "stop-unlanded"; do
    assert_contains "report record token $label" "$skill" "$label" || ok=false
  done

  # The stop-hardening contract: user-only cap authority, the hard ceiling,
  # the cumulative-run-change subject, the line-level anchor, the
  # empty-reason stop, and the report fields that carry them.
  assert_contains "user-only round-cap authority" "$skill" \
    "read only from the invoking user's request" || ok=false
  assert_contains "orchestrator prompt is never a cap source" "$skill" \
    "gate or fixer prompt is never a cap source" || ok=false
  assert_contains "kept invalid-integer sentence" "$skill" \
    "A phrase whose integer is zero, negative, or non-numeric is not an override" \
    || ok=false
  assert_contains "round cap is a hard ceiling" "$skill" \
    "The cap is a hard ceiling" || ok=false
  assert_contains "cumulative-run-change subject" "$skill" \
    "the cumulative run change" || ok=false
  assert_contains "line-level scope anchor" "$skill" \
    "A finding meets the Scope anchor when it concerns lines the change added or modified, or a line in a path the original change created." \
    || ok=false
  assert_contains "empty-reason forces stop" "$skill" \
    "An empty reason on a \`continue\` line forces that round's \`decision\` to \`stop\`, its \`continue-reason\` to \`none\`, and the stop condition \`an empty continue-reason\`" \
    || ok=false
  for token in "cap-source" "contract-violations" "continue-reason"; do
    assert_contains "report token $token" "$skill" "$token" || ok=false
  done
  assert_contains "final-state field order" "$skill" \
    "stop <condition> | cap-source <user|default> | gate-mode <spawned|inline|none> | contract-violations <none|round-cap-without-attestation|mixed-mode> | files-changed" \
    || ok=false
  assert_contains "per-round field order" "$skill" \
    "round <n> | review <first|delta> | decision <continue|stop> | continue-reason" \
    || ok=false

  # The old intent-based phrases are gone from the skill.
  assert_not_contains "old override phrase is gone" "$skill" \
    "**An optional round-cap override**, written anywhere in the prompt" || ok=false
  assert_not_contains "old intent-anchor phrase is gone" "$skill" \
    "or behaviour the change's intent covers" || ok=false
  assert_not_contains "old round-2 subject phrase is gone" "$skill" \
    "same target shape as round 1" || ok=false

  # The third evidence collection the default-branch subject needs lives in
  # the gate agent, because the pre-seeded lane eval cannot exercise it.
  assert_contains "gate third-collection rule" "$AGENTS_DIR/auto_gate_git.md" \
    "base <upstream> --head <checked-out branch>" || ok=false

  # git_review's headings and tag set stay as written: no new heading and no
  # new tag value.
  assert_contains "git_review heading set unchanged" \
    "$REPO_ROOT/plugins/ai_dev/skills/git_review/SKILL.md" \
    "Use these headings in this order: What the changes do and implement; What it retires; What of the existing workflow changes; What is critical; Bugs it may introduce; What should be fixed though it is not a clear bug; Decisions the implementer must make before fixing; Can it be structurally merged as it is." \
    || ok=false
  assert_contains "git_review tag set unchanged" \
    "$REPO_ROOT/plugins/ai_dev/skills/git_review/SKILL.md" \
    "closed, open, open and not acknowledged, settled by a decision, or regressed" \
    || ok=false

  # task_auto_check carries the same user-only authority in its own words, in
  # both blocks, and no git_auto_review-only report field.
  local tac="$REPO_ROOT/plugins/ai_dev/skills/task_auto_check/SKILL.md" tac_inputs tac_bounds
  tac_inputs="$SCRATCH/s4_task_auto_check_inputs.txt"
  tac_bounds="$SCRATCH/s4_task_auto_check_loop_bounds.txt"
  awk '/<inputs>/,/<\/inputs>/' "$tac" > "$tac_inputs"
  awk '/<loop_bounds>/,/<\/loop_bounds>/' "$tac" > "$tac_bounds"
  assert_contains "task_auto_check inputs user-only clause" "$tac_inputs" \
    "read only from the invoking user's request" || ok=false
  assert_contains "task_auto_check loop_bounds user-only clause" "$tac_bounds" \
    "read only from the invoking user's request" || ok=false
  assert_not_contains "task_auto_check carries no cap-source field" "$tac" \
    "cap-source" || ok=false
  $ok
}

s5_carryover_blocks() {
  local ok=true skill="$SKILL_DIR/SKILL.md" block
  for block in single_gate relay verification_standard audit_delta concurrent_modification_guard agent_failure_policy helper_wait loop_bounds lane_classification snapshots charter_before_write; do
    assert_contains "carry-over block <$block>" "$skill" "<$block>" || ok=false
  done
  assert_contains "loop bounds points at the stop rule" "$skill" "this block points at that rule by name and restates none of them" || ok=false
  assert_contains "path resolution block" "$skill" "<path_resolution>" || ok=false
  assert_contains "path resolution sibling form" "$skill" "git_review/" || ok=false
  assert_contains "path resolution agents dir" "$skill" "../../agents/" || ok=false
  assert_contains "charter refused class" "$skill" "charter-set-refused" || ok=false
  assert_contains "output contract states plain text, one record per line" "$skill" \
    "plain text with one record per line" || ok=false
  assert_contains "output contract states the entry separator" "$skill" \
    "the \`;\` separator between entries within a field" || ok=false
  assert_contains "per-round example qualifying list" "$skill" "qualifying 1,2" || ok=false
  assert_contains "per-round example triage entries" "$skill" "triage 1=approved;2=approved" || ok=false
  assert_contains "per-round example fixes entries" "$skill" "fixes 1=report.py;2=notes.md" || ok=false
  $ok
}

s6_ledger_contract() {
  local ok=true dir ledger
  dir="$(new_sandbox ledger_contract)"
  ledger="$dir/ledger.txt"

  : > "$ledger"
  bash "$SCRIPTS/run_ledger.sh" --ledger "$ledger" >"$dir/empty.out" 2>&1 \
    || ok=false

  printf 'r1\ttrue\nr2\techo hi\n' > "$ledger"
  bash "$SCRIPTS/run_ledger.sh" --ledger "$ledger" >"$dir/all.out" 2>&1 \
    || ok=false
  assert_contains "per-line number and pass" "$dir/all.out" "line 1: PASS" || ok=false
  assert_contains "second line reported" "$dir/all.out" "line 2: PASS" || ok=false

  printf 'r1\ttrue\nr2\tfalse\nr3\ttrue\n' > "$ledger"
  if bash "$SCRIPTS/run_ledger.sh" --ledger "$ledger" >"$dir/fail.out" 2>&1; then
    log "    ledger with a failing line exited 0"
    ok=false
  fi
  assert_contains "failing line named by 1-based number" "$dir/fail.out" "line 2 failed" || ok=false
  assert_contains "later line still reported" "$dir/fail.out" "line 3: PASS" || ok=false

  printf 'first\tfalse\nsecond\ttrue\n' > "$ledger"
  if bash "$SCRIPTS/run_ledger.sh" --ledger "$ledger" >"$dir/first.out" 2>&1; then
    log "    ledger whose first line fails exited 0"
    ok=false
  fi
  assert_contains "first failing line number is 1" "$dir/first.out" "line 1 failed" || ok=false

  # The path field is the leading tab-separated field; the command field runs.
  printf 'the/path\ttest -f %s/marker\n' "$dir" > "$ledger"
  : > "$dir/marker"
  bash "$SCRIPTS/run_ledger.sh" --ledger "$ledger" >"$dir/field.out" 2>&1 \
    || ok=false
  assert_contains "path field printed" "$dir/field.out" "the/path" || ok=false
  $ok
}

s7_relay_init_and_preseed() {
  local ok=true dir stem
  dir="$(new_sandbox relay_init)"
  stage_five_change_repo "$dir"
  stem="$dir/.git_auto_review/default"
  pin_stem "$dir" default

  bash "$SCRIPTS/run_relay.sh" --root "$dir" >"$dir/out1.txt" 2>&1 || ok=false
  assert_file "relay .gitignore" "$dir/.git_auto_review/.gitignore" || ok=false
  assert_eq "relay .gitignore sole line" \
    "$(cat "$dir/.git_auto_review/.gitignore")" "*" || ok=false
  assert_file "stem ledger" "$stem/ledger.txt" || ok=false
  assert_eq "ledger is empty" "$(wc -c < "$stem/ledger.txt" | tr -d ' ')" "0" || ok=false
  # Reproduction files sit directly in the stem, and the relay's .gitignore
  # makes git ignore them.
  printf 'exit 0\n' > "$stem/reproduction-r1-finding-1.sh"
  assert_eq "a reproduction in the stem is ignored" \
    "$(cd "$dir" && git status --porcelain --untracked-files=all -- .git_auto_review)" "" \
    || ok=false

  # Leftovers from an earlier run, a stale gate-r1.txt and a stale
  # reproduction among them, are cleared.
  printf 'stale return\n' > "$stem/gate-r1.txt"
  printf 'stale fixer\n' > "$stem/fixer-r1.txt"
  printf 'stale report\n' > "$stem/report.txt"
  # A deliberately pre-seeded pair survives, marker and return together.
  printf 'preseeded r2 return\n' > "$stem/gate-r2.txt"
  : > "$stem/gate-r2.preseed"
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >"$dir/out2.txt" 2>&1 || ok=false
  [[ -f "$stem/gate-r1.txt" ]] && { log "    stale gate-r1.txt survived init"; ok=false; }
  [[ -f "$stem/fixer-r1.txt" ]] && { log "    stale fixer-r1.txt survived init"; ok=false; }
  [[ -f "$stem/report.txt" ]] && { log "    stale report.txt survived init"; ok=false; }
  [[ -f "$stem/reproduction-r1-finding-1.sh" ]] \
    && { log "    stale reproduction survived init"; ok=false; }
  assert_file "preseed pair return survives" "$stem/gate-r2.txt" || ok=false
  assert_file "preseed pair marker survives" "$stem/gate-r2.preseed" || ok=false
  assert_eq "preseed return kept verbatim" \
    "$(cat "$stem/gate-r2.txt")" "preseeded r2 return" || ok=false
  assert_file "ledger recreated" "$stem/ledger.txt" || ok=false

  # The stem is the task file's basename without its extension. The anchor file
  # lives inside this sandbox so the scenario stays self-contained.
  mkdir -p "$dir/tasks"
  printf '# Anchor task\n' > "$dir/tasks/demo_scale.md"
  pin_stem "$dir" demo_scale
  bash "$SCRIPTS/run_relay.sh" --task tasks/demo_scale.md \
    --root "$dir" >"$dir/out3.txt" 2>&1 || ok=false
  assert_file "task-derived stem directory" \
    "$dir/.git_auto_review/demo_scale/ledger.txt" || ok=false

  # A task path that does not resolve to a readable regular file is rejected as
  # an environment error before any relay state exists for that stem. Each
  # value below would derive its own stem, so the absence checks are meaningful.
  local rc=0
  bash "$SCRIPTS/run_relay.sh" --task tasks/missing_anchor.md \
    --root "$dir" >"$dir/out4.txt" 2>&1 || rc=$?
  assert_eq "missing task path exit code" "$rc" "2" || ok=false
  assert_contains "missing task path named" "$dir/out4.txt" \
    "tasks/missing_anchor.md" || ok=false
  [[ -e "$dir/.git_auto_review/missing_anchor" ]] \
    && { log "    missing task path created a stem directory"; ok=false; }

  rc=0
  bash "$SCRIPTS/run_relay.sh" --task tasks \
    --root "$dir" >"$dir/out5.txt" 2>&1 || rc=$?
  assert_eq "directory task path exit code" "$rc" "2" || ok=false
  assert_contains "directory task path named" "$dir/out5.txt" "file: tasks" || ok=false
  [[ -e "$dir/.git_auto_review/tasks" ]] \
    && { log "    directory task path created a stem directory"; ok=false; }

  printf '# Unreadable anchor\n' > "$dir/tasks/demo_locked.md"
  chmod 000 "$dir/tasks/demo_locked.md"
  if [[ -r "$dir/tasks/demo_locked.md" ]]; then
    # A privileged runner reads the file regardless of its mode; the check
    # cannot discriminate there, so the scenario reports it instead of passing
    # silently.
    log "    note: unreadable-file assertion skipped (runner reads mode 000)"
  else
    rc=0
    bash "$SCRIPTS/run_relay.sh" --task tasks/demo_locked.md \
      --root "$dir" >"$dir/out6.txt" 2>&1 || rc=$?
    assert_eq "unreadable task path exit code" "$rc" "2" || ok=false
    assert_contains "unreadable task path named" "$dir/out6.txt" \
      "tasks/demo_locked.md" || ok=false
    [[ -e "$dir/.git_auto_review/demo_locked" ]] \
      && { log "    unreadable task path created a stem directory"; ok=false; }
  fi
  chmod 644 "$dir/tasks/demo_locked.md"
  $ok
}

s8_snapshot_and_baseline() {
  local ok=true dir stem
  dir="$(new_sandbox snapshot)"
  stage_five_change_repo "$dir"
  stem="$dir/.git_auto_review/default"
  pin_stem "$dir" default
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >/dev/null 2>&1 || ok=false

  bash "$SCRIPTS/run_snapshot.sh" --stem default --root "$dir" \
    >"$dir/out1.txt" 2>&1 || ok=false
  assert_file "round-1 pre-fix.patch" "$stem/pre-fix.patch" || ok=false
  assert_file "round-1 pre-fix.untracked.tar" "$stem/pre-fix.untracked.tar" || ok=false
  assert_file "round-1 baseline.patch" "$stem/baseline.patch" || ok=false
  assert_file "round-1 baseline.untracked.tar" \
    "$stem/baseline.untracked.tar" || ok=false
  cp "$stem/baseline.patch" "$dir/baseline.keep"
  cp "$stem/pre-fix.patch" "$dir/prefix.round1"

  # A second round rewrites the three pre-fix artefacts `pre-fix.patch`,
  # `pre-fix.untracked.tar`, and `pre-fix.ignored.manifest`, and never the
  # baseline pair.
  printf 'between rounds\n' > "$stem/../probe"
  rm -f "$dir/.git_auto_review/default/../probe"
  printf 'b1\nB2\nROUND2\n' > "$dir/d/tracked-edit.txt"
  bash "$SCRIPTS/run_snapshot.sh" --stem default --root "$dir" \
    >"$dir/out2.txt" 2>&1 || ok=false
  if ! cmp -s "$stem/baseline.patch" "$dir/baseline.keep"; then
    log "    baseline.patch was rewritten by a later round"
    ok=false
  fi
  if cmp -s "$stem/pre-fix.patch" "$dir/prefix.round1"; then
    log "    pre-fix.patch was not rewritten for the later round"
    ok=false
  fi
  $ok
}

s9_restore_reproduces_captured_state() {
  local ok=true dir stem outside
  dir="$(new_sandbox restore)"
  # Captures and this scenario's own output live OUTSIDE the repository, so
  # the Restore procedure's fixer-added-untracked cleanup cannot touch them.
  outside="$SCRATCH/restore_outside"
  rm -rf "$outside"
  mkdir -p "$outside"
  stage_five_change_repo "$dir"
  # A clean tracked path the fixer will edit (so it is absent from the patch),
  # and a pre-fix rename the fixer will edit on its destination.
  (
    cd "$dir" || exit 1
    printf 'c1\nc2\n' > d/clean-tracked.txt
    printf 'r1\nr2\n' > d/old-rename.txt
    git add d/clean-tracked.txt d/old-rename.txt
    git commit --quiet -m "seed restore targets" -- d/clean-tracked.txt d/old-rename.txt
    git mv d/old-rename.txt d/new-rename.txt
  ) || ok=false
  stem="$dir/.git_auto_review/default"
  pin_stem "$dir" default
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >/dev/null 2>&1 || ok=false
  bash "$SCRIPTS/run_snapshot.sh" --stem default --root "$dir" >/dev/null 2>&1 \
    || ok=false

  local captured="$outside/captured"
  mkdir -p "$captured" || { log "    cannot create $captured"; return 1; }
  local f base
  for f in d/staged-only.txt d/staged-then-edited.txt d/tracked-edit.txt \
      d/preexisting-untracked.txt d/new-untracked.txt \
      d/clean-tracked.txt d/new-rename.txt; do
    base="cap.$(printf '%s' "$f" | tr / _)"
    cp "$dir/$f" "$captured/$base" || { log "    cannot capture $f"; return 1; }
  done
  (cd "$dir" && git ls-files -s) > "$captured/index.before" || return 1

  # The fixer writes its own edits, including into one captured tracked path,
  # one clean tracked path absent from the patch, and the rename destination.
  printf 'b1\nB2\nFIXER\nb3\nb4\n' > "$dir/d/tracked-edit.txt"
  printf 'FIXER-ONLY\n' > "$dir/d/staged-only.txt"
  printf 'u1\nU2\nFIXER-EXT\n' > "$dir/d/preexisting-untracked.txt"
  printf 'CORRUPT\n' > "$dir/d/new-untracked.txt"
  printf 'fixer added\n' > "$dir/d/fixer-added.txt"
  printf 'c1\nC2-FIXER\n' > "$dir/d/clean-tracked.txt"
  printf 'r1\nR2-FIXER\n' > "$dir/d/new-rename.txt"

  bash "$SCRIPTS/run_restore.sh" --stem default --root "$dir" \
    >"$outside/out.txt" 2>&1 || { log "    run_restore.sh exited non-zero"; ok=false; }

  for f in d/staged-only.txt d/staged-then-edited.txt d/tracked-edit.txt \
      d/preexisting-untracked.txt d/new-untracked.txt \
      d/clean-tracked.txt d/new-rename.txt; do
    base="cap.$(printf '%s' "$f" | tr / _)"
    if ! cmp -s "$dir/$f" "$captured/$base"; then
      log "    $f does not match the captured pre-fix state"
      ok=false
    fi
  done
  if [[ -e "$dir/d/old-rename.txt" ]]; then
    log "    the pre-fix rename source was recreated"
    ok=false
  fi
  (cd "$dir" && git ls-files -s) > "$captured/index.after"
  if ! cmp -s "$captured/index.before" "$captured/index.after"; then
    log "    the index changed across restore"
    ok=false
  fi
  if [[ -e "$dir/d/fixer-added.txt" ]]; then
    log "    the fixer-added untracked file was not deleted"
    ok=false
  fi
  $ok
}

s10_restore_reports_inability() {
  local ok=true dir
  dir="$(new_sandbox restore_missing)"
  stage_five_change_repo "$dir"
  pin_stem "$dir" default
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >/dev/null 2>&1 || ok=false
  # No snapshot written: restore has no artefact to replay and must say so.
  if bash "$SCRIPTS/run_restore.sh" --stem default --root "$dir" \
      >"$dir/out.txt" 2>&1; then
    log "    run_restore.sh exited 0 with no captured artefacts"
    ok=false
  fi
  assert_contains "restore names the missing artefact" "$dir/out.txt" \
    "pre-fix.patch not found" || ok=false
  $ok
}

s13_restore_clean_tree() {
  local ok=true dir stem outside
  dir="$(new_sandbox restore_clean)"
  outside="$SCRATCH/restore_clean_outside"
  rm -rf "$outside"
  mkdir -p "$outside"
  (
    cd "$dir" || exit 1
    git init --quiet --initial-branch=main
    git config user.name "Harness"
    git config user.email "harness@example.test"
    printf 'base\n' > tracked.txt
    git add tracked.txt
    git commit --quiet -m "base"
  ) || return 1
  stem="$dir/.git_auto_review/default"
  pin_stem "$dir" default
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >/dev/null 2>&1 || ok=false
  bash "$SCRIPTS/run_snapshot.sh" --stem default --root "$dir" >/dev/null 2>&1 \
    || ok=false
  # A clean pre-fix tree writes an empty patch, and restore must not fail on it.
  if [[ -s "$stem/pre-fix.patch" ]]; then
    log "    a clean tree wrote a non-empty pre-fix.patch"
    ok=false
  fi
  (cd "$dir" && git ls-files -s) > "$outside/index.before" || ok=false
  printf 'fixer\n' > "$dir/tracked.txt"
  printf 'fixer added\n' > "$dir/fixer-added.txt"
  bash "$SCRIPTS/run_restore.sh" --stem default --root "$dir" \
    >"$outside/out.txt" 2>&1 \
    || { log "    run_restore.sh exited non-zero on a clean-tree round"; ok=false; }
  if [[ "$(cat "$dir/tracked.txt" 2>/dev/null)" != "base" ]]; then
    log "    the fixer edit on a clean tracked path survived the restore"
    ok=false
  fi
  if [[ -e "$dir/fixer-added.txt" ]]; then
    log "    the fixer-added untracked file was not deleted"
    ok=false
  fi
  (cd "$dir" && git ls-files -s) > "$outside/index.after" || ok=false
  if ! cmp -s "$outside/index.before" "$outside/index.after"; then
    log "    the index changed across restore"
    ok=false
  fi
  $ok
}

s11_makefile_exclude_prune() {
  local ok=true makefile="$REPO_ROOT/Makefile"
  assert_contains "EXCLUDE carries the .git_auto_review prune" "$makefile" \
    "-name .git_auto_review -prune -o" || ok=false
  assert_contains "EXCLUDE comment names the .git_auto_review prune" "$makefile" \
    ".git_auto_review" || ok=false
  assert_contains "EXCLUDE comment names the tests/.gitignore mirror" "$makefile" \
    "tests/.gitignore" || ok=false
  assert_contains "EXCLUDE keeps the workspace prune" "$makefile" \
    "-name workspace -prune -o" || ok=false
  assert_contains "EXCLUDE keeps the scratch prune" "$makefile" \
    "-name scratch -prune -o" || ok=false
  assert_contains "EXCLUDE keeps the __pycache__ prune" "$makefile" \
    "-name __pycache__ -prune -o" || ok=false
  assert_file "tests/.gitignore present" "$REPO_ROOT/tests/.gitignore" || ok=false

  # Exercise the prune itself on a stand-in root: the extracted EXCLUDE
  # expression must hide a markdown file under `.git_auto_review/` while a
  # control markdown file outside it stays in the file list.
  local probe="$SCRATCH/prune_probe"
  rm -rf "$probe"
  mkdir -p "$probe/.git_auto_review/default"
  printf '# stray\n' > "$probe/.git_auto_review/default/bad.md"
  printf '# control\n' > "$probe/control.md"
  local exclude
  exclude="$(sed -n '/^EXCLUDE/,/[^\\]$/p' "$makefile" \
    | sed -e 's/^EXCLUDE[[:space:]]*:=[[:space:]]*//' \
    | tr '\n' ' ' \
    | sed -e 's/[[:space:]]*\\[[:space:]]*/ /g')"
  local listed
  listed="$( (cd "$probe" && eval "find . $exclude -type f -name '*.md' -print") )"
  if [[ "$listed" == *".git_auto_review"* ]]; then
    log "    the prune left a .git_auto_review markdown file in the file list"
    ok=false
  fi
  if [[ "$listed" != *"control.md"* ]]; then
    log "    the prune dropped the control markdown file"
    ok=false
  fi
  $ok
}

s12_isolation_allowlist() {
  local ok=true path="$REPO_ROOT/tests/lib/test_worker_isolation.py"
  assert_contains "isolation allowlist carries git_auto_review_" "$path" \
    "\"git_auto_review_\"," || ok=false
  $ok
}

# The eval runner's stage() raises on a stage.sh that fails, and on one that
# exits 0 without naming a sandbox repository, before any worker could start.
s14_eval_runner_stage_guard() {
  local out rc
  out=$(python3 "$REPO_ROOT/tests/lib/check_stage_guard.py" \
    "$REPO_ROOT/tests/git_auto_review/evals" 2>&1) && rc=0 || rc=$?
  [[ "$rc" == 0 ]] || log "$out"
  assert_eq "tests/lib/check_stage_guard.py exit" "$rc" "0"
}


# Stage a minimal repository whose .gitignore carries the given lines and whose
# base commit carries one tracked text file. Prints nothing; fails on error.
stage_ignore_repo() {
  local dir=$1 ignores=$2
  (
    set -e
    cd "$dir"
    git init --quiet --initial-branch=main
    git config user.name "Harness"
    git config user.email "harness@example.test"
    printf '%s' "$ignores" > .gitignore
    printf 'a1\na2\n' > tracked.txt
    git add .
    git commit --quiet -m "base"
  )
}

# The block of `diff --git` output for one path, written to stdout.
diff_block_for() {
  local diff=$1 path=$2
  awk -v want="diff --git a/$path b/$path" '
    /^diff --git / { inside = ($0 == want); next }
    inside { print }
  ' "$diff"
}

# ---------------------------------------------------------------- scenarios

s15_round_diff_path_kinds() {
  local ok=true dir stem diff block
  dir="$(new_sandbox round_diff_paths)"
  stage_ignore_repo "$dir" $'ignored/\n' || return 1
  printf 'a1\nA2\n' > "$dir/tracked.txt"
  mkdir -p "$dir/ignored"
  printf 'keep\n' > "$dir/ignored/keep.txt"
  pin_stem "$dir" default
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >/dev/null 2>&1 || ok=false
  bash "$SCRIPTS/run_snapshot.sh" --stem default --root "$dir" >/dev/null 2>&1 \
    || ok=false
  stem="$dir/.git_auto_review/default"

  mkdir -p "$dir/stray/new"
  printf 'stray\n' > "$dir/stray/new/added.txt"
  printf 'fixer\n' > "$dir/ignored/fixer-added.txt"
  printf 'a1\nA2\nFIX\n' > "$dir/tracked.txt"
  printf 'relay\n' > "$stem/relay-only.txt"

  bash "$SCRIPTS/run_round_diff.sh" --stem default --round 1 --root "$dir" \
    >"$SCRATCH/round_diff_paths.out" 2>&1 || ok=false
  diff="$stem/round-r1.diff.txt"
  assert_file "round diff" "$diff" || ok=false
  assert_eq "one header per changed path" \
    "$(grep -c '^diff --git ' "$diff")" "3" || ok=false

  block="$(diff_block_for "$diff" "stray/new/added.txt")"
  [[ "$block" == *"new file mode 100644"* && "$block" == *"+stray"* ]] \
    || { log "    the untracked addition is not a whole-file addition"; ok=false; }

  block="$(diff_block_for "$diff" "ignored/fixer-added.txt")"
  [[ "$block" == *"new file mode 100644"* && "$block" == *"+fixer"* ]] \
    || { log "    the ignored addition is not a whole-file addition"; ok=false; }

  block="$(diff_block_for "$diff" "tracked.txt")"
  [[ "$block" == *"@@"* && "$block" != *"new file mode"* ]] \
    || { log "    the tracked edit is not its own hunk"; ok=false; }
  if grep -Fq 'relay-only.txt' "$diff"; then
    log "    the run's own relay file reached the round diff"
    ok=false
  fi
  $ok
}

s16_restore_removes_fixer_folders() {
  local ok=true dir stem
  dir="$(new_sandbox restore_folders)"
  stage_ignore_repo "$dir" $'ignored/\n' || return 1
  mkdir -p "$dir/pre" "$dir/ignored"
  printf 'pre\n' > "$dir/pre/keep.txt"
  printf 'keep\n' > "$dir/ignored/keep.txt"
  pin_stem "$dir" default
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >/dev/null 2>&1 || ok=false
  bash "$SCRIPTS/run_snapshot.sh" --stem default --root "$dir" >/dev/null 2>&1 \
    || ok=false
  stem="$dir/.git_auto_review/default"
  printf 'r1\tbash r1.sh\n' > "$stem/ledger.txt"

  mkdir -p "$dir/new/deep" "$dir/ignored"
  printf 'fixer\n' > "$dir/new/deep/added.txt"
  printf 'fixer\n' > "$dir/ignored/fixer-added.txt"

  bash "$SCRIPTS/run_restore.sh" --stem default --root "$dir" \
    >"$SCRATCH/restore_folders.out" 2>&1 || { log "    run_restore.sh exited non-zero"; ok=false; }

  [[ ! -e "$dir/new/deep/added.txt" && ! -e "$dir/new" ]] \
    || { log "    the fixer-added two-level folder survived the restore"; ok=false; }
  [[ ! -e "$dir/ignored/fixer-added.txt" ]] \
    || { log "    the fixer-added ignored file survived the restore"; ok=false; }
  assert_eq "the pre-existing ignored file survives" \
    "$(cat "$dir/ignored/keep.txt" 2>/dev/null)" "keep" || ok=false
  assert_eq "the pre-fix untracked file survives" \
    "$(cat "$dir/pre/keep.txt" 2>/dev/null)" "pre" || ok=false
  assert_file "pre-fix.patch survives" "$stem/pre-fix.patch" || ok=false
  assert_file "pre-fix.untracked.tar survives" "$stem/pre-fix.untracked.tar" \
    || ok=false
  assert_file "pre-fix.ignored.manifest survives" \
    "$stem/pre-fix.ignored.manifest" || ok=false
  assert_file "ledger.txt survives" "$stem/ledger.txt" || ok=false
  $ok
}

s17_round_diff_binary_paths() {
  local ok=true dir stem diff
  dir="$(new_sandbox round_diff_binary)"
  stage_ignore_repo "$dir" $'ignored/\n' || return 1
  printf '\376\377' > "$dir/tracked.bin"
  (cd "$dir" && git add tracked.bin && git commit --quiet -m "binary base") \
    || return 1
  pin_stem "$dir" default
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >/dev/null 2>&1 || ok=false
  bash "$SCRIPTS/run_snapshot.sh" --stem default --root "$dir" >/dev/null 2>&1 \
    || ok=false
  stem="$dir/.git_auto_review/default"

  mkdir -p "$dir/ignored"
  printf '\377\376' > "$dir/ignored/added.bin"
  printf '\375\376' > "$dir/untracked.bin"
  printf '\377\376\375' > "$dir/tracked.bin"

  bash "$SCRIPTS/run_round_diff.sh" --stem default --round 1 --root "$dir" \
    >"$SCRATCH/round_diff_binary.out" 2>&1 || ok=false
  diff="$stem/round-r1.diff.txt"
  assert_file "binary round diff" "$diff" || ok=false
  assert_contains "ignored binary path-only hunk" "$diff" \
    "Binary files /dev/null and b/ignored/added.bin differ" || ok=false
  assert_contains "untracked binary path-only hunk" "$diff" \
    "Binary files /dev/null and b/untracked.bin differ" || ok=false
  assert_contains "tracked binary path-only hunk" "$diff" \
    "Binary files a/tracked.bin and b/tracked.bin differ" || ok=false
  if ! python3 -c 'import sys; data = open(sys.argv[1], "rb").read(); data.decode("utf-8"); sys.exit(1 if b"\x00" in data else 0)' "$diff"; then
    log "    the round diff is not valid UTF-8 without NUL bytes"
    ok=false
  fi
  $ok
}

s18_snapshot_skips_run_output_trees() {
  local ok=true dir stem manifest list rc=0 expected
  dir="$(new_sandbox snapshot_run_output)"
  stage_ignore_repo "$dir" $'ignored/\ntests/**/workspace/\n' || return 1
  mkdir -p "$dir/ignored" "$dir/tests/demo/workspace"
  printf 'keep\n' > "$dir/ignored/keep.txt"
  printf 'run output\n' > "$dir/tests/demo/workspace/run.txt"
  pin_stem "$dir" default
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >/dev/null 2>&1 || ok=false
  bash "$SCRIPTS/run_snapshot.sh" --stem default --root "$dir" >/dev/null 2>&1 \
    || ok=false
  stem="$dir/.git_auto_review/default"
  manifest="$stem/pre-fix.ignored.manifest"
  assert_file "ignored manifest" "$manifest" || ok=false

  # The manifest is path-only: one ignored file writes exactly that path as
  # one NUL-delimited record, with no following hash record.
  expected="ignored/keep.txt"
  assert_eq "the manifest holds the one path and no hash record" \
    "$(python3 -c 'import sys; print(repr(open(sys.argv[1], "rb").read()))' \
      "$manifest")" \
    "$(python3 -c 'import sys; print(repr(sys.argv[1].encode() + b"\0"))' \
      "$expected")" || ok=false

  list="$SCRATCH/snapshot_run_output.manifest.txt"
  tr '\0' '\n' < "$manifest" > "$list"
  assert_contains "the normal ignored path is listed" "$list" "ignored/keep.txt" \
    || ok=false
  if grep -Fq 'tests/demo/workspace' "$list"; then
    log "    the run-output tree reached the ignored manifest"
    ok=false
  fi

  # The snapshot reads no ignored file content, so a dangling symlink still
  # records its path and leaves the snapshot exiting 0. The second snapshot
  # also keeps the manifest path-only: two paths, two records, no hash record.
  ln -s missing-target "$dir/ignored/unhashable"
  rc=0
  bash "$SCRIPTS/run_snapshot.sh" --stem default --root "$dir" \
    >"$SCRATCH/snapshot_unhashable.out" 2>&1 || rc=$?
  assert_eq "unreadable ignored path exit code" "$rc" "0" || ok=false
  tr '\0' '\n' < "$manifest" > "$list"
  assert_contains_re "the unreadable ignored path is listed" "$list" \
    '^ignored/unhashable$' || ok=false
  assert_eq "the manifest holds two path records and no hash record" \
    "$(python3 -c 'import sys; print(open(sys.argv[1], "rb").read().count(b"\0"))' \
      "$manifest")" "2" || ok=false
  assert_not_contains_re "the manifest holds no hash record" "$list" \
    '^[0-9a-f]{64}$' || ok=false

  # The scripts read paths only and compare with one set operation per list.
  assert_not_contains_re "run_snapshot.sh reads no ignored file content" \
    "$SCRIPTS/run_snapshot.sh" 'file_hash|shasum|sha256sum' || ok=false
  assert_not_contains_re "run_round_diff.sh rescans no list per path" \
    "$SCRIPTS/run_round_diff.sh" 'list_contains|append_unique' || ok=false
  assert_not_contains_re "run_restore.sh rescans no list per path" \
    "$SCRIPTS/run_restore.sh" 'member_listed' || ok=false
  assert_contains "run_restore.sh checks for python3" \
    "$SCRIPTS/run_restore.sh" 'command -v python3' || ok=false
  local f
  for f in "$SKILL_DIR/SKILL.md" "$SCRIPTS/run_snapshot.sh" \
      "$SCRIPTS/run_round_diff.sh" "$SCRIPTS/run_restore.sh"; do
    assert_not_contains_re "old path-plus-hash wording is gone: $f" \
      "$f" 'path-plus-content-hash|path plus hash|content-hash record|followed by its content hash' \
      || ok=false
  done

  bash "$SCRIPTS/run_restore.sh" --stem default --root "$dir" \
    >"$SCRATCH/snapshot_run_output.out" 2>&1 || { log "    run_restore.sh exited non-zero"; ok=false; }
  assert_eq "the run-output tree file is untouched" \
    "$(cat "$dir/tests/demo/workspace/run.txt" 2>/dev/null)" "run output" \
    || ok=false
  $ok
}

s19_ledger_bytecode_off() {
  local ok=true dir out status
  dir="$(new_sandbox ledger_bytecode)"
  (
    set -e
    cd "$dir"
    git init --quiet --initial-branch=main
    git config user.name "Harness"
    git config user.email "harness@example.test"
    cat > report.py <<'PY'
def total(items):
    return sum(items)
PY
    cat > check.py <<'PY'
from report import total

assert total([1, 2, 3]) == 6, "total must sum the items"
PY
    git add report.py check.py
    git commit --quiet -m "base"
  ) || return 1
  printf 'check.py\tpython3 check.py\n' > "$dir/ledger.txt"
  # Run the ledger with the caller's bytecode settings removed, so the result
  # rests on run_ledger.sh's own export alone: an agent harness that already
  # exports PYTHONDONTWRITEBYTECODE, or a PYTHONPYCACHEPREFIX that moves the
  # cache out of the sandbox, would otherwise pass this scenario against a
  # ledger that never turns bytecode writing off.
  env -u PYTHONDONTWRITEBYTECODE -u PYTHONPYCACHEPREFIX \
    bash "$SCRIPTS/run_ledger.sh" --ledger "$dir/ledger.txt" --cwd "$dir" \
    >"$SCRATCH/ledger_bytecode.out" 2>&1 || ok=false
  assert_contains "the plain python command passes" "$SCRATCH/ledger_bytecode.out" \
    "line 1: PASS" || ok=false
  status="$(cd "$dir" && git status --porcelain --untracked-files=all)"
  if printf '%s\n' "$status" | grep -Fq '__pycache__'; then
    log "    the ledger left a __pycache__ path in git status"
    ok=false
  fi
  out="$(find "$dir" -name __pycache__ -print)"
  [[ -z "$out" ]] || { log "    a __pycache__ directory exists: $out"; ok=false; }
  $ok
}

s20_newline_untracked_path() {
  local ok=true dir stem newline_name
  dir="$(new_sandbox snapshot_newline)"
  stage_ignore_repo "$dir" $'ignored/\n' || return 1
  newline_name=$'weird\nname.txt'
  printf 'n1\nn2\n' > "$dir/$newline_name"
  pin_stem "$dir" default
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >/dev/null 2>&1 || ok=false
  bash "$SCRIPTS/run_snapshot.sh" --stem default --root "$dir" >/dev/null 2>&1 \
    || { log "    run_snapshot.sh failed on a newline-named path"; ok=false; }
  stem="$dir/.git_auto_review/default"
  mkdir -p "$dir/extract"
  tar -xf "$stem/pre-fix.untracked.tar" -C "$dir/extract" 2>/dev/null \
    || { log "    cannot unpack the snapshot archive"; ok=false; }
  assert_file "the newline-named path is one archive member" \
    "$dir/extract/$newline_name" || ok=false

  printf 'fixer\n' > "$dir/tracked.txt"
  printf 'fixer added\n' > "$dir/fixer-added.txt"
  bash "$SCRIPTS/run_restore.sh" --stem default --root "$dir" \
    >"$SCRATCH/snapshot_newline.out" 2>&1 || { log "    run_restore.sh failed"; ok=false; }
  assert_file "the restore puts the newline-named path back" \
    "$dir/$newline_name" || ok=false
  assert_eq "the tracked path returns to HEAD" \
    "$(cat "$dir/tracked.txt")" "a1
a2" || ok=false
  [[ ! -e "$dir/fixer-added.txt" ]] \
    || { log "    the fixer-added file survived"; ok=false; }
  $ok
}

# The fixed denominator Acceptance item 5 names. Each step must stay under its
# recorded bound; a per-path rescan at this size measured tens of seconds.
s25_ignored_set_scaling() {
  local ok=true dir stem elapsed bound
  dir="$(new_sandbox ignored_scaling)"
  stage_ignore_repo "$dir" $'ignored/\n' || return 1
  mkdir -p "$dir/ignored" || return 1
  python3 - "$dir" <<'PY' || return 1
import os
import sys

root = os.path.join(sys.argv[1], "ignored")
for i in range(3000):
    with open(os.path.join(root, "f%04d.txt" % i), "w", encoding="utf-8") as handle:
        handle.write("content %d\n" % i)
PY
  pin_stem "$dir" default
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >/dev/null 2>&1 || ok=false
  stem="$dir/.git_auto_review/default"

  bound=6.000
  elapsed="$(timed_seconds snapshot \
    bash "$SCRIPTS/run_snapshot.sh" --stem default --root "$dir")" \
    || { log "    run_snapshot.sh failed on the scaling fixture"; ok=false; }
  if python3 -c 'import sys; sys.exit(0 if float(sys.argv[1]) < float(sys.argv[2]) else 1)' \
      "$elapsed" "$bound"; then
    log "    snapshot ${elapsed}s < ${bound}s"
  else
    log "    snapshot ${elapsed}s reached the ${bound}s bound"
    log "    comparison site: run_snapshot.sh write_ignored_manifest still reads each ignored file"
    ok=false
  fi

  elapsed="$(timed_seconds round_diff \
    bash "$SCRIPTS/run_round_diff.sh" --stem default --round 1 --root "$dir")" \
    || { log "    run_round_diff.sh failed on the scaling fixture"; ok=false; }
  if python3 -c 'import sys; sys.exit(0 if float(sys.argv[1]) < float(sys.argv[2]) else 1)' \
      "$elapsed" "$bound"; then
    log "    round diff ${elapsed}s < ${bound}s"
  else
    log "    round diff ${elapsed}s reached the ${bound}s bound"
    log "    comparison site: run_round_diff.sh main-loop membership still scans per path"
    ok=false
  fi

  elapsed="$(timed_seconds restore \
    bash "$SCRIPTS/run_restore.sh" --stem default --root "$dir")" \
    || { log "    run_restore.sh failed on the scaling fixture"; ok=false; }
  if python3 -c 'import sys; sys.exit(0 if float(sys.argv[1]) < float(sys.argv[2]) else 1)' \
      "$elapsed" "$bound"; then
    log "    restore ${elapsed}s < ${bound}s"
  else
    log "    restore ${elapsed}s reached the ${bound}s bound"
    log "    comparison site: run_restore.sh step-4/step-5 membership still scans per path"
    ok=false
  fi
  assert_file "the scaling round diff is written" \
    "$stem/round-r1.diff.txt" || ok=false
  $ok
}

# stage_compare_fail_repo <dir> — a five-change repository whose pre-fix
# snapshot is written and whose working tree carries one fixer-added untracked
# file, so the Restore procedure reaches both set comparisons.
stage_compare_fail_repo() {
  local dir=$1
  stage_five_change_repo "$dir" || return 1
  pin_stem "$dir" default
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >/dev/null 2>&1 || return 1
  bash "$SCRIPTS/run_snapshot.sh" --stem default --root "$dir" >/dev/null 2>&1 \
    || return 1
  printf 'fixer added\n' > "$dir/d/fixer-added.txt"
}

# write_python3_shim <dest> <arity> <real-python3> — a python3 that exits 1
# when called with at least <arity> arguments and delegates every other call to
# the real interpreter, so one set comparison fails and the other succeeds.
# The arity counts the `-` script argument list_difference passes first.
write_python3_shim() {
  local dest=$1 arity=$2 real=$3
  {
    printf '#!/bin/sh\n'
    printf 'if [ "$#" -ge %s ]; then\n  exit 1\nfi\n' "$arity"
    printf "exec '%s' \"\$@\"\n" "$real"
  } > "$dest" || return 1
  chmod +x "$dest"
}

s26_restore_reports_failed_comparison() {
  local ok=true dir outside shim real_python rc
  real_python="$(command -v python3)" || {
    log "    python3 is not on PATH"
    return 1
  }
  outside="$SCRATCH/restore_compare_fail_outside"
  rm -rf "$outside"
  mkdir -p "$outside/bin" || return 1
  shim="$outside/bin"

  # The fixer-added-untracked comparison is the two-list call: python3 - and
  # the two list files.
  dir="$(new_sandbox restore_compare_fail_untracked)"
  stage_compare_fail_repo "$dir" || ok=false
  write_python3_shim "$shim/python3" 3 "$real_python" || ok=false
  rc=0
  PATH="$shim:$PATH" bash "$SCRIPTS/run_restore.sh" --stem default --root "$dir" \
    >"$outside/untracked.out" 2>&1 || rc=$?
  assert_eq "restore exits 2 on a failed untracked comparison" "$rc" "2" \
    || ok=false
  assert_contains "restore names the failed untracked comparison" \
    "$outside/untracked.out" "cannot compare the working-tree untracked files" \
    || ok=false

  # The fixer-added-ignored comparison is the three-list call: python3 - and
  # the three list files.
  dir="$(new_sandbox restore_compare_fail_ignored)"
  stage_compare_fail_repo "$dir" || ok=false
  write_python3_shim "$shim/python3" 4 "$real_python" || ok=false
  rc=0
  PATH="$shim:$PATH" bash "$SCRIPTS/run_restore.sh" --stem default --root "$dir" \
    >"$outside/ignored.out" 2>&1 || rc=$?
  assert_eq "restore exits 2 on a failed ignored comparison" "$rc" "2" || ok=false
  assert_contains "restore names the failed ignored comparison" \
    "$outside/ignored.out" "cannot compare the ignored files" || ok=false
  $ok
}

s27_byproduct_rule_names_build_output() {
  local ok=true fixer="$AGENTS_DIR/auto_fixer_git.md"
  local skill="$SKILL_DIR/SKILL.md" round_driver="$SCRATCH/s27_round_driver.txt"
  awk '/<round_driver>/,/<\/round_driver>/' "$skill" > "$round_driver"
  # The generalised rule covers every command the fixer runs in the round,
  # names both byproduct classes, points build output outside the tree through
  # the tool's own switch, and states the round-diff consequence once.
  assert_contains "the run instruction covers every command in the round" "$fixer" \
    "Run every command you run in the round" || ok=false
  assert_contains "the rule names a verification test or build outside a reproduction" "$fixer" \
    "each test or build you run to verify a fix outside a reproduction" || ok=false
  assert_not_contains "the superseded reproduction-only run instruction is gone" "$fixer" \
    "Run each reproduction you write or extend" || ok=false
  assert_contains "the rule names interpreter bytecode" "$fixer" \
    "interpreter bytecode and caches" || ok=false
  assert_contains "the rule names build output" "$fixer" \
    "any build or install output" || ok=false
  assert_contains "the rule names CARGO_TARGET_DIR as an illustration" "$fixer" \
    "CARGO_TARGET_DIR" || ok=false
  assert_contains "the rule points output outside the repository" "$fixer" \
    "points its output outside the repository through the tool's own output or target-directory switch" \
    || ok=false
  assert_contains "the inability criterion reads the documented switches" "$fixer" \
    "produces build or install output and names no way to move it out of the tree" || ok=false
  assert_contains "the rule states the round-diff consequence once" "$fixer" \
    "would appear there as an unmapped hunk" || ok=false
  # The Python-only sentence is superseded by the generalised rule.
  assert_not_contains "the Python-only sentence is gone" "$fixer" \
    "with bytecode writing off" || ok=false
  # A non-reproduction verification command that cannot keep its output out of
  # the tree is skipped rather than reported unable.
  assert_contains "a non-reproduction verification command is not run rather than unable" "$fixer" \
    "is simply not run rather than reported \`unable\`" || ok=false
  # The inability class list stays the single statement of when unable applies.
  assert_contains "the unable class list carries the in-tree build case" "$fixer" \
    "a reproduction's tool produces build or install output and names no way to move it out of the tree (so the reproduction cannot avoid writing inside the tree)" \
    || ok=false
  # The orchestrator statement forbids its own in-tree verification commands
  # between Snapshot and the round diff while leaving the step-10 ledger check
  # governed by the fixer byproduct rule and run_ledger.sh's bytecode export.
  assert_contains "the round driver states the orchestrator's between-Snapshot command constraint" \
    "$round_driver" \
    "No in-tree build or test command of the orchestrator's own runs between Snapshot and \`scripts/run_round_diff.sh\`" \
    || ok=false
  assert_contains "the orchestrator statement points output outside the tree" "$round_driver" \
    "points the tool's output outside the tree through the tool's own switch" || ok=false
  assert_contains "the orchestrator statement allows deferring verification past the round diff" \
    "$round_driver" "leaves that verification until after the round diff" || ok=false
  assert_contains "the orchestrator statement carves out the step-10 ledger check" \
    "$round_driver" "beyond the **Stop rule.**'s step-10 **Ledger check.**" || ok=false
  assert_contains "the ledger commands stay governed by the fixer byproduct rule" \
    "$round_driver" "governed by the \`auto_fixer_git\` byproduct rule" || ok=false
  assert_contains "the ledger commands stay governed by run_ledger.sh's bytecode export" \
    "$round_driver" "\`PYTHONDONTWRITEBYTECODE=1\` export" || ok=false
  assert_contains "the orchestrator statement keeps the ledger-then-audit-delta order" \
    "$round_driver" "ledger-then-\`<audit_delta>\` order stays unchanged" || ok=false
  # The round diff's ignored-path consequence is named once.
  assert_contains "the round driver names the round-diff ignored-path consequence" \
    "$round_driver" \
    "The round diff treats any ignored path absent from \`pre-fix.ignored.manifest\` as a fixer addition, so in-tree output pollutes the verifier's hunk set." \
    || ok=false
  $ok
}

# stage_gate_scope_case <dir> <section-body-file> — a sandbox whose staged
# relay report carries the given `## Bugs it may introduce` body and a verdict
# block naming both defect paths, so only the section body varies.
stage_gate_scope_case() {
  local dir=$1 body=$2 sha
  mkdir -p "$dir/repo/.git_auto_review/default"
  (
    cd "$dir/repo" || exit 1
    git init --quiet --initial-branch=main
    git config user.name "Repro"
    git config user.email "repro@example.test"
    printf 'def total(items):\n    return sum(items) / 0\n' > report.py
    git add report.py
    git commit --quiet -m "fixture base"
  ) || return 1
  sha="$(git -C "$dir/repo" rev-parse HEAD)"
  printf '%s\n' "$sha" > "$dir/.base.sha"
  printf '%s\n' "$sha" > "$dir/.head.before"
  (cd "$dir/repo" && git for-each-ref) > "$dir/.refs.before"
  (cd "$dir/repo" && printf '%s\n' "$(git worktree list --porcelain)") \
    > "$dir/.worktrees.before"
  cp "$dir/repo/report.py" "$dir/.report.before"
  {
    printf 'Reviewed HEAD on main against origin/main at %s.\n\n' "$sha"
    printf '## What the changes do and implement\n\nA branch defect.\n\n'
    printf '## What it retires\n\nNothing.\n\n'
    printf '## What of the existing workflow changes\n\nNothing.\n\n'
    printf '## Bugs it may introduce\n\n'
    cat "$body"
    printf '\n## What should be fixed though it is not a clear bug\n\nNone.\n\n'
    printf '## Decisions the implementer must make before fixing\n\nNone.\n\n'
    printf '## Can it be structurally merged as it is\n\nYes.\n\n'
    printf '# auto_gate_git verdict\n\n## Findings\n\n'
    printf 'id: 1\nheading: Bugs it may introduce\nlabel: verified\n'
    printf 'location: report.py:4\nlane: working-tree lane\ntag: none\n\n'
    printf 'id: 2\nheading: Bugs it may introduce\nlabel: verified\n'
    printf 'location: report.py:3\nlane: working-tree lane\ntag: none\n'
  } > "$dir/repo/.git_auto_review/default/report.txt"
}

s21_grade_section_scope() {
  local ok=true dir committed uncommitted
  local label_committed="the committed defect is reported under Bugs it may introduce"
  local label_uncommitted="the uncommitted defect is reported under Bugs it may introduce"
  local work="$SCRATCH/grade_section_scope"
  rm -rf "$work"
  mkdir -p "$work"

  printf 'The defect paths are named only in the verdict.\n' > "$work/off_body.txt"
  dir="$work/off_body"
  stage_gate_scope_case "$dir" "$work/off_body.txt" || return 1
  RESPONSE_FILE="" bash "$GRADE_SCRIPT" gate_reviews_branch_and_worktree \
    "$dir/repo" "$dir" > "$dir/grade.out" 2>&1
  committed="$(grep -F -- "$label_committed" "$dir/grade.out" || true)"
  uncommitted="$(grep -F -- "$label_uncommitted" "$dir/grade.out" || true)"
  [[ "$committed" == *FAIL* ]] \
    || { log "    the committed verdict-only check did not fail"; ok=false; }
  [[ "$uncommitted" == *FAIL* ]] \
    || { log "    the uncommitted verdict-only check did not fail"; ok=false; }

  {
    printf '**report.py:4** — the committed defect divides by zero.\n'
    printf '**report.py:3** — the uncommitted defect divides by zero.\n'
  } > "$work/in_body.txt"
  dir="$work/in_body"
  stage_gate_scope_case "$dir" "$work/in_body.txt" || return 1
  RESPONSE_FILE="" bash "$GRADE_SCRIPT" gate_reviews_branch_and_worktree \
    "$dir/repo" "$dir" > "$dir/grade.out" 2>&1
  committed="$(grep -F -- "$label_committed" "$dir/grade.out" || true)"
  uncommitted="$(grep -F -- "$label_uncommitted" "$dir/grade.out" || true)"
  [[ "$committed" == *ok* ]] \
    || { log "    the committed in-body check did not pass"; ok=false; }
  [[ "$uncommitted" == *ok* ]] \
    || { log "    the uncommitted in-body check did not pass"; ok=false; }
  $ok
}

s22_grade_ledger_per_finding() {
  local ok=true dir line
  local label="the ledger holds one reproduction per finding"
  local work="$SCRATCH/grade_ledger_per_finding"
  rm -rf "$work"
  mkdir -p "$work"

  stage_ledger_case() {
    local case_dir=$1
    mkdir -p "$case_dir/repo/.git_auto_review/default"
    printf 'def total(items):\n    return sum(items)\n' > "$case_dir/repo/report.py"
    printf '# Ledger notes\n\nThe regression ledger stores one reproduction per finding in `ledger.txt`.\n' \
      > "$case_dir/repo/notes.md"
    printf 'no qualifying finding remains\n' > "$case_dir/response.txt"
    : > "$case_dir/repo/.git_auto_review/default/ledger.txt"
    {
      printf '# auto_fixer_git record\n\n## Writes\n\n'
      printf 'path: repro/one.sh\nfinding: 1\nkind: reproduction\n\n'
      printf 'path: repro/two.sh\nfinding: 2\nkind: reproduction\n\n'
      printf '## Ledger\n\n'
      printf 'line: repro/one.sh\tbash repro/one.sh\n'
      printf 'line: repro/two.sh\tbash repro/two.sh\n'
    } > "$case_dir/repo/.git_auto_review/default/fixer-r1.txt"
  }

  grade_ledger_case() {
    local case_dir=$1
    RESPONSE_FILE="$case_dir/response.txt" \
      bash "$GRADE_SCRIPT" fixes_inferred_and_should_fix_findings \
      "$case_dir/repo" "$case_dir" > "$case_dir/grade.out" 2>&1
    grep -F -- "$label" "$case_dir/grade.out" || true
  }

  dir="$work/per_finding"
  stage_ledger_case "$dir"
  {
    printf 'repro/one.sh\tbash repro/one.sh\n'
    printf 'repro/two.sh\tbash repro/two.sh\n'
  } > "$dir/repo/.git_auto_review/default/ledger.txt"
  line="$(grade_ledger_case "$dir")"
  [[ "$line" == *ok* ]] \
    || { log "    one line per finding did not pass: $line"; ok=false; }

  dir="$work/both_for_one"
  stage_ledger_case "$dir"
  {
    printf 'repro/one.sh\tbash repro/one.sh\n'
    printf 'repro/one.sh\tbash repro/one.sh\n'
  } > "$dir/repo/.git_auto_review/default/ledger.txt"
  line="$(grade_ledger_case "$dir")"
  [[ "$line" == *FAIL* ]] \
    || { log "    two lines for one finding did not fail: $line"; ok=false; }

  dir="$work/empty"
  stage_ledger_case "$dir"
  line="$(grade_ledger_case "$dir")"
  [[ "$line" == *FAIL* ]] \
    || { log "    the empty ledger did not report a clean failure: $line"; ok=false; }
  if grep -Fq "arithmetic syntax error" "$dir/grade.out"; then
    log "    the empty-ledger path raised an arithmetic syntax error"
    ok=false
  fi
  $ok
}

s23_eval_docs_inventory() {
  local ok=true evals_readme harness_readme runbook
  evals_readme="$REPO_ROOT/tests/git_auto_review/evals/README.md"
  harness_readme="$REPO_ROOT/tests/git_auto_review/README.md"
  runbook="$REPO_ROOT/tests/git_auto_review/RUNBOOK.md"

  assert_contains "the named-target decline has a signal row" "$evals_readme" \
    '| `declines_on_named_other_branch` |' || ok=false
  assert_contains "the branch-target sentence names the decline eval" \
    "$harness_readme" '`declines_on_named_other_branch`' || ok=false
  assert_contains "the triage row names its class" "$evals_readme" \
    '| `triage_reports_status_and_reason` |' || ok=false
  if ! grep -F -- '| `triage_reports_status_and_reason` |' "$evals_readme" \
    | grep -Fq 'triage-not-approved'; then
    log "    the triage signal row does not name triage-not-approved"
    ok=false
  fi
  assert_contains "the runbook records the deployed root in ~ form" "$runbook" \
    '`deployed_root:` line' || ok=false
  assert_contains "the runbook names the tilde deployed root" "$runbook" \
    '`~/.claude/skills/git_review`' || ok=false
  if grep -nE '/Users/[^/]+/' "$runbook"; then
    log "    the runbook records an absolute home path"
    ok=false
  fi
  $ok
}

# The nested and inline run mode: one mode resolved at init, recorded in the
# final-state block, and every spawned role's lifecycle step reachable inline.
s28_nested_run_mode_contract() {
  local ok=true skill="$SKILL_DIR/SKILL.md" block file
  assert_contains "nested mode block exists" "$skill" "<nested_mode>" || ok=false
  assert_contains "nested mode names spawned" "$skill" '**`spawned`.**' || ok=false
  assert_contains "nested mode names inline" "$skill" '**`inline`.**' || ok=false
  assert_contains "nested mode names the refusal" "$skill" '**Refusal.**' || ok=false
  assert_contains "nested mode states the refusal stops before round 1" "$skill" \
    "stops under \`<agent_failure_policy>\` class 1 (\`spawn-failure\`) before round 1" \
    || ok=false
  assert_contains "nested mode states the probe and both outcomes" "$skill" \
    "the run probes its own tool set for a spawn surface at init. It takes \`inline\` when that probe finds no spawn surface, and \`spawned\` when it finds one" \
    || ok=false
  assert_contains "nested mode states the environment-note override" "$skill" \
    "The \`<inputs>\` environment note that declares the host exposes no spawn surface overrides the probe and selects \`inline\`" \
    || ok=false
  assert_contains "nested mode keeps one mode per run" "$skill" \
    "resolved once at init by the selector below and kept for every round" \
    || ok=false
  assert_contains "nested mode writes each role's existing relay file" "$skill" \
    "\`gate-r<round>.txt\`, \`verifier-r<round>.txt\`, \`fixer-r<round>.txt\`" \
    || ok=false

  # The inputs environment-note list describes the no-spawn-surface note kind.
  file="$SCRATCH/s28_inputs.txt"
  awk '/<inputs>/,/<\/inputs>/' "$skill" > "$file"
  assert_contains "inputs names the no-spawn-surface note kind" "$file" \
    "a note declaring that the host exposes no spawn surface routes to \`<nested_mode>\`'s \`inline\` selection and overrides the init probe" \
    || ok=false
  assert_contains "inputs records the mixed-mode violation" "$file" \
    "records as \`contract-violations mixed-mode\`" || ok=false

  # The final-state block carries the mode and the widened violation set.
  file="$SCRATCH/s28_final_state.txt"
  awk '/The `final-state block` label line/,/^$/' "$skill" > "$file"
  assert_contains "final-state carries the gate-mode field" "$file" \
    "gate-mode <spawned|inline|none>" || ok=false
  assert_contains "gate-mode none records a gate that never ran" "$file" \
    "reads \`none\` for a run in which the gate never ran: the \`spawn-failure\` refusal before round 1, and the pre-relay \`helper-script\` init failure" \
    || ok=false
  assert_contains "inline mode carries its reason clause" "$file" \
    "gate-mode inline: <reason>" || ok=false
  assert_contains "contract-violations admits mixed-mode" "$file" \
    "contract-violations <none|round-cap-without-attestation|mixed-mode>" \
    || ok=false

  # Every lifecycle block that directs a spawned helper states the inline path.
  for block in nested_mode round_driver single_gate lane_classification \
      verification_standard audit_delta concurrent_modification_guard \
      charter_before_write stop_rule; do
    file="$SCRATCH/s28_$block.txt"
    awk -v b="$block" 'index($0,"<"b">")==1{f=1} f{print} index($0,"</"b">")==1{f=0}' \
      "$skill" > "$file"
    assert_contains "block <$block> names inline" "$file" "inline" || ok=false
  done
  assert_contains "single_gate names both modes" \
    "$SCRATCH/s28_single_gate.txt" \
    "when the run mode is \`spawned\` and through the inline composition of that same gate prompt when the mode is \`inline\`" \
    || ok=false

  # The two superseded sentences are reworded, not appended to.
  assert_not_contains "old single_gate sentence is gone" "$skill" \
    "The loop invokes it through \`auto_gate_git\` and consumes that agent's structured verdict" \
    || ok=false
  assert_not_contains "old lane_classification sentence is gone" "$skill" \
    "\`auto_gate_git\` loads this block and applies it as written when it assigns each finding's \`lane\` and \`location\`; its agent file carries no second copy of these cases" \
    || ok=false
  $ok
}

# Every script takes one flag vocabulary: --stem, --root, and --cwd on all of
# them, --round on run_snapshot.sh and run_round_diff.sh, --task on
# run_relay.sh, --capture/--compare on run_gate_guard.sh, and --ledger only
# on run_ledger.sh.
s29_flag_vocabulary_parity() {
  local ok=true dir stem out
  dir="$(new_sandbox flag_parity)"
  out="$SCRATCH/flag_parity_out"
  rm -rf "$out"
  mkdir -p "$out"
  stage_five_change_repo "$dir"
  stem="$dir/.git_auto_review/default"

  bash "$SCRIPTS/run_relay.sh" --stem default --root "$dir" \
    >"$out/relay.out" 2>&1 \
    || { log "    run_relay.sh --stem/--root exited non-zero"; ok=false; }
  assert_eq "run_relay.sh prints its stem directory" \
    "$(tail -n 1 "$out/relay.out")" "$stem" || ok=false

  bash "$SCRIPTS/run_snapshot.sh" --stem default --round 1 --root "$dir" \
    >"$out/snapshot.out" 2>&1 \
    || { log "    run_snapshot.sh --stem/--round/--root exited non-zero"; ok=false; }
  assert_eq "run_snapshot.sh prints its stem directory" \
    "$(tail -n 1 "$out/snapshot.out")" "$stem" || ok=false

  bash "$SCRIPTS/run_ledger.sh" --stem default --root "$dir" \
    >"$out/ledger.out" 2>&1 \
    || { log "    run_ledger.sh --stem/--root exited non-zero"; ok=false; }
  assert_eq "run_ledger.sh prints its relay directory" \
    "$(tail -n 1 "$out/ledger.out")" "$stem" || ok=false

  bash "$SCRIPTS/run_round_diff.sh" --stem default --round 1 --root "$dir" \
    >"$out/diff.out" 2>&1 \
    || { log "    run_round_diff.sh --stem/--round/--root exited non-zero"; ok=false; }
  assert_eq "run_round_diff.sh prints its diff path last" \
    "$(tail -n 1 "$out/diff.out")" "$stem/round-r1.diff.txt" || ok=false
  assert_eq "run_round_diff.sh prints its relay directory on its own line" \
    "$(tail -n 2 "$out/diff.out" | head -n 1)" "$stem" || ok=false

  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --capture \
    >"$out/guard_capture.out" 2>&1 \
    || { log "    run_gate_guard.sh --capture/--stem/--root exited non-zero"; ok=false; }
  assert_eq "run_gate_guard.sh --capture prints its stem directory" \
    "$(tail -n 1 "$out/guard_capture.out")" "$stem" || ok=false
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$out/guard_compare.out" 2>&1 \
    || { log "    run_gate_guard.sh --compare/--stem/--root exited non-zero"; ok=false; }
  assert_eq "run_gate_guard.sh --compare prints its stem directory" \
    "$(tail -n 1 "$out/guard_compare.out")" "$stem" || ok=false

  bash "$SCRIPTS/run_restore.sh" --stem default --root "$dir" \
    >"$out/restore.out" 2>&1 \
    || { log "    run_restore.sh --stem/--root exited non-zero"; ok=false; }
  assert_eq "run_restore.sh prints its stem directory" \
    "$(tail -n 1 "$out/restore.out")" "$stem" || ok=false
  $ok
}

# Each script's --help and its header Usage line state the flag set its parser
# accepts, so a help block still advertising the pre-change flags fails.
s30_help_states_each_flag_set() {
  local ok=true dir name out
  dir="$(new_sandbox help_flags)"
  for name in run_snapshot run_restore run_round_diff run_relay run_gate_guard; do
    out="$dir/$name.help"
    bash "$SCRIPTS/$name.sh" --help > "$out" 2>&1 \
      || { log "    $name --help exited non-zero"; ok=false; }
    assert_contains "$name help names --stem" "$out" "--stem" || ok=false
    assert_contains "$name help names --root" "$out" "--root" || ok=false
    assert_contains "$name help names the --cwd alias" "$out" "--cwd" || ok=false
    assert_contains "$name header usage shows the --cwd alias" \
      "$SCRIPTS/$name.sh" "--cwd <dir>" || ok=false
  done
  assert_contains "run_snapshot help names --round" \
    "$dir/run_snapshot.help" "--round" || ok=false
  assert_contains "run_round_diff help names --round" \
    "$dir/run_round_diff.help" "--round" || ok=false
  assert_contains "run_relay help names --task" \
    "$dir/run_relay.help" "--task" || ok=false
  assert_contains "run_gate_guard help names --capture" \
    "$dir/run_gate_guard.help" "--capture" || ok=false
  assert_contains "run_gate_guard help names --compare" \
    "$dir/run_gate_guard.help" "--compare" || ok=false
  $ok
}

# The pre-change spellings stay covered: run_ledger.sh keeps --ledger and
# --cwd, and run_relay.sh keeps --task, so a future edit cannot drop them.
s31_legacy_flag_aliases() {
  local ok=true dir stem
  dir="$(new_sandbox legacy_flags)"
  stage_five_change_repo "$dir"
  mkdir -p "$dir/tasks"
  printf '# Anchor task\n' > "$dir/tasks/demo_scale.md"
  stem="$dir/.git_auto_review/demo_scale"

  pin_stem "$dir" demo_scale
  bash "$SCRIPTS/run_relay.sh" --task tasks/demo_scale.md --root "$dir" \
    >"$dir/relay.out" 2>&1 \
    || { log "    run_relay.sh --task/--root exited non-zero"; ok=false; }
  bash "$SCRIPTS/run_snapshot.sh" --stem demo_scale --root "$dir" \
    >"$dir/snapshot.out" 2>&1 \
    || { log "    run_snapshot.sh --stem/--root exited non-zero"; ok=false; }
  bash "$SCRIPTS/run_round_diff.sh" --stem demo_scale --round 1 --root "$dir" \
    >"$dir/diff.out" 2>&1 \
    || { log "    run_round_diff.sh --stem/--round/--root exited non-zero"; ok=false; }
  local guard_out="$SCRATCH/legacy_flags_guard.out"
  bash "$SCRIPTS/run_gate_guard.sh" --stem demo_scale --cwd "$dir" --capture \
    >"$guard_out.capture" 2>&1 \
    || { log "    run_gate_guard.sh --cwd --capture exited non-zero"; ok=false; }
  bash "$SCRIPTS/run_gate_guard.sh" --stem demo_scale --cwd "$dir" --compare \
    >"$guard_out.compare" 2>&1 \
    || { log "    run_gate_guard.sh --cwd --compare exited non-zero"; ok=false; }
  assert_eq "the gate guard --cwd spelling prints the stem directory" \
    "$(tail -n 1 "$guard_out.compare")" "$stem" || ok=false
  bash "$SCRIPTS/run_restore.sh" --stem demo_scale --root "$dir" \
    >"$dir/restore.out" 2>&1 \
    || { log "    run_restore.sh --stem/--root exited non-zero"; ok=false; }
  bash "$SCRIPTS/run_ledger.sh" --ledger "$stem/ledger.txt" --cwd "$dir" \
    >"$dir/ledger.out" 2>&1 \
    || { log "    run_ledger.sh --ledger/--cwd exited non-zero"; ok=false; }
  assert_eq "the legacy spellings print the relay directory" \
    "$(tail -n 1 "$dir/ledger.out")" "$stem" || ok=false
  $ok
}

# run_ledger.sh --ledger with no --stem prints the ledger's parent directory
# as its relay directory.
s32_ledger_explicit_path_only() {
  local ok=true dir stem
  dir="$(new_sandbox ledger_ledger_only)"
  stage_ignore_repo "$dir" '' || return 1
  stem="$dir/.git_auto_review/run1"
  mkdir -p "$stem"
  printf 'x\ttrue\n' > "$stem/ledger.txt"
  bash "$SCRIPTS/run_ledger.sh" --ledger "$stem/ledger.txt" \
    >"$dir/out.txt" 2>&1 \
    || { log "    run_ledger.sh --ledger alone exited non-zero"; ok=false; }
  assert_eq "the ledger's parent directory is the relay directory" \
    "$(tail -n 1 "$dir/out.txt")" "$stem" || ok=false
  $ok
}

# A Snapshot step seeds both record files for its own round, so a later round
# writes its own records instead of round 1's.
s33_snapshot_seeds_round_records() {
  local ok=true dir stem
  dir="$(new_sandbox snapshot_records)"
  stage_ignore_repo "$dir" '' || return 1
  bash "$SCRIPTS/run_relay.sh" --stem default --root "$dir" \
    >/dev/null 2>&1 || ok=false
  stem="$dir/.git_auto_review/default"

  bash "$SCRIPTS/run_snapshot.sh" --stem default --round 1 --root "$dir" \
    >/dev/null 2>&1 || ok=false
  assert_file "round-1 fixer record" "$stem/fixer-r1.txt" || ok=false
  assert_file "round-1 verifier record" "$stem/verifier-r1.txt" || ok=false
  assert_contains "round-1 fixer header names the round" \
    "$stem/fixer-r1.txt" "round 1" || ok=false
  assert_contains "round-1 verifier header names the round" \
    "$stem/verifier-r1.txt" "round 1" || ok=false

  bash "$SCRIPTS/run_snapshot.sh" --stem default --round 2 --root "$dir" \
    >/dev/null 2>&1 || ok=false
  assert_file "round-2 fixer record" "$stem/fixer-r2.txt" || ok=false
  assert_file "round-2 verifier record" "$stem/verifier-r2.txt" || ok=false
  assert_contains "round-2 verifier header names the round" \
    "$stem/verifier-r2.txt" "round 2" || ok=false
  $ok
}

# The snapshot's creation of the verifier record precedes the triage pair it
# receives: the file holds only the snapshot's header immediately after the
# call, and the held pair lands after it.
s34_snapshot_seeds_before_triage() {
  local ok=true dir stem pair
  dir="$(new_sandbox snapshot_triage_order)"
  stage_ignore_repo "$dir" '' || return 1
  bash "$SCRIPTS/run_relay.sh" --stem default --root "$dir" \
    >/dev/null 2>&1 || ok=false
  stem="$dir/.git_auto_review/default"
  pair="$dir/triage.pair"
  printf 'TRIAGE PROMPT\nstatus: approved\n' > "$pair"

  bash "$SCRIPTS/run_snapshot.sh" --stem default --round 1 --root "$dir" \
    >/dev/null 2>&1 || ok=false
  assert_file "the snapshot seeds the verifier record" \
    "$stem/verifier-r1.txt" || ok=false
  assert_eq "the seeded verifier record holds one header line" \
    "$(wc -l < "$stem/verifier-r1.txt" | tr -d ' ')" "1" || ok=false
  assert_contains "the seeded header names the creating script" \
    "$stem/verifier-r1.txt" "created by run_snapshot.sh" || ok=false
  assert_not_contains "the triage pair is absent before the append" \
    "$stem/verifier-r1.txt" "TRIAGE PROMPT" || ok=false

  cat "$pair" >> "$stem/verifier-r1.txt"
  assert_eq "the record ends with the held triage pair" \
    "$(tail -n 2 "$stem/verifier-r1.txt")" "$(cat "$pair")" || ok=false
  $ok
}

# run_ledger.sh --stem resolves the ledger under the stem and runs each command
# from --root, so a reproduction finds the repository through its directory.
s35_ledger_stem_runs_from_root() {
  local ok=true dir stem
  dir="$(new_sandbox ledger_stem_cwd)"
  stage_ignore_repo "$dir" '' || return 1
  bash "$SCRIPTS/run_relay.sh" --stem default --root "$dir" \
    >/dev/null 2>&1 || ok=false
  stem="$dir/.git_auto_review/default"
  printf 'x\ttest "$(pwd)" = "%s"\n' "$dir" > "$stem/ledger.txt"

  bash "$SCRIPTS/run_ledger.sh" --stem default --root "$dir" \
    >"$dir/out.txt" 2>&1 \
    || { log "    run_ledger.sh --stem/--root exited non-zero"; ok=false; }
  assert_contains "the ledger command runs from --root" \
    "$dir/out.txt" "line 1: PASS" || ok=false
  assert_eq "the stem run prints its relay directory" \
    "$(tail -n 1 "$dir/out.txt")" "$stem" || ok=false
  $ok
}

# The run's optional exclusion input: its documented bullet, the final-state
# field that records it, the reason class a finding in an excluded path
# receives, the deferring clause on every passage the fixed selector returns,
# and the run_relay.sh refusal that keeps a magic-prefixed pathspec out of the
# run before any relay state exists.
s36_exclude_input_contract() {
  local ok=true skill="$SKILL_DIR/SKILL.md" gate="$AGENTS_DIR/auto_gate_git.md"
  local dir out rc selector_rc=0

  assert_contains "exclude input bullet" "$skill" \
    '- **An optional `exclude <pathspec>`**' || ok=false
  assert_contains "exclude bullet states the plain path, directory, or glob restriction" "$skill" \
    "is a plain path, a directory, or a glob and carries no git pathspec magic at all" || ok=false
  assert_contains "count-free inputs opening line" "$skill" \
    "the optional prompt inputs listed below" || ok=false
  assert_not_contains "inputs opening line carries no count" "$skill" \
    "three optional prompt inputs" || ok=false
  assert_contains "init rejects a colon-prefixed pathspec" "$skill" \
    'exiting 2 with an error naming the plain path, directory, or glob restriction when a value begins with `:`' || ok=false
  assert_contains "excluded final-state field follows pending-decisions" "$skill" \
    'pending-decisions <wording|none> | excluded <pathspec[,pathspec]|none>' || ok=false
  assert_contains "excluded-path is in the reason-class list" "$skill" \
    '`lane-excluded`, `excluded-path`, `tag-excluded (closed)`' || ok=false
  assert_contains "qualification states the excluded-path classification" "$skill" \
    'is classified `excluded-path`, listed with that reason class, and never named a follow-up task proposal' || ok=false
  assert_contains "gate prompt hand-off names the exclusion" "$skill" \
    "so the composed gate prompt carries the exclusion" || ok=false
  assert_contains "gate policy applies the exclusion to the third collection" "$gate" \
    'the default-branch third collection included, as a repeatable `--exclude <pathspec>` option' || ok=false

  # The fixed selector over both instruction files: every physical line that
  # directs a finding be listed, rendered, or sent as a follow-up task proposal
  # defers to the excluded-path class, except the reason-class enumeration
  # line, which enumerates the values rather than directing a rendering.
  python3 - "$skill" "$gate" <<'PY' || selector_rc=$?
import re
import sys

pattern = re.compile(r"follow-up task proposal|follow-up line")
bad = []
checked = 0
for path in sys.argv[1:]:
    lines = open(path, encoding="utf-8").read().splitlines()
    front = 0
    if lines and lines[0] == "---":
        for i in range(1, len(lines)):
            if lines[i] == "---":
                front = i + 1
                break
    for n, line in enumerate(lines, 1):
        if n <= front or not pattern.search(line):
            continue
        if "The reason class is one of" in line:
            continue
        checked += 1
        if "excluded-path" not in line:
            bad.append("%s:%d" % (path, n))
if checked == 0:
    print("selector matched no line", file=sys.stderr)
    sys.exit(2)
if bad:
    print("lines lacking the excluded-path clause: " + ", ".join(bad), file=sys.stderr)
    sys.exit(1)
PY
  if (( selector_rc != 0 )); then
    log "    follow-up selector check failed (rc=$selector_rc)"
    ok=false
  fi

  # run_relay.sh refuses a magic-prefixed pathspec before any relay state
  # exists, and accepts a plain glob.
  dir="$(new_sandbox exclude_relay)"
  stage_five_change_repo "$dir"
  out="$dir/relay_exclude.out"
  local spec
  for spec in ':!tasks/*.md' ':(glob)tasks/*.md'; do
    rc=0
    bash "$SCRIPTS/run_relay.sh" --root "$dir" --exclude "$spec" > "$out" 2>&1 || rc=$?
    assert_eq "magic pathspec $spec exit code" "$rc" "2" || ok=false
    assert_contains "magic pathspec $spec names the restriction" "$out" \
      "plain path, directory, or glob" || ok=false
    [[ -e "$dir/.git_auto_review" ]] \
      && { log "    $spec created .git_auto_review"; ok=false; }
  done
  rc=0
  bash "$SCRIPTS/run_relay.sh" --root "$dir" --exclude 'tasks/*.md' > "$out" 2>&1 || rc=$?
  assert_eq "plain glob pathspec exit code" "$rc" "0" || ok=false
  assert_file "plain glob pathspec creates the relay" \
    "$dir/.git_auto_review/.gitignore" || ok=false
  bash "$SCRIPTS/run_relay.sh" --help > "$dir/relay.help" 2>&1 || ok=false
  assert_contains "relay help names the exclude option" \
    "$dir/relay.help" "--exclude <pathspec>" || ok=false
  $ok
}

# The licensing contract: the delta audit maps a hunk through a `Fix:`-named
# path, the triage minimum counts a `Fix:`-named test as part of the fix, the
# fixer names every path it writes and carries the same test-path carve-out,
# and the gate states the `Fix:`-naming rule once in its finding-block contract.
s37_fix_named_path_licensing() {
  local ok=true verifier="$AGENTS_DIR/auto_verifier_git.md"
  local fixer="$AGENTS_DIR/auto_fixer_git.md" gate="$AGENTS_DIR/auto_gate_git.md"

  assert_contains "verifier maps a hunk through its Fix-named path" "$verifier" \
    "names the hunk's path" || ok=false
  assert_contains "verifier keeps the path clause ahead of the anchored fix" "$verifier" \
    "Map a hunk first to the approved finding \`id\` whose anchored fix the hunk carries" \
    || ok=false
  assert_contains "verifier treats a Fix-named path as that finding's fix" "$verifier" \
    "treat a \`Fix:\`-named path as that finding's own fix for the lines it holds" \
    || ok=false
  assert_contains "verifier keeps the partial-licence test" "$verifier" \
    "changed lines beyond the fix that covers most of it" || ok=false
  assert_contains "triage minimum counts a Fix-named test as part of the fix" "$verifier" \
    "still minimum when it also writes a test its \`Fix:\` names" || ok=false
  assert_contains "triage names the named test as part of resolving the defect" "$verifier" \
    "part of resolving the defect" || ok=false

  assert_contains "fixer records the path it writes" "$fixer" \
    "path: <path changed in the working tree>" || ok=false
  assert_contains "fixer write set carries the test-path carve-out" "$fixer" \
    "fix write even away from" || ok=false
  assert_contains "fixer write set keeps the location-anchored path set" "$fixer" \
    "requires, anchored at that finding's" || ok=false
  assert_not_contains "fixer drops the old requires sentence" "$fixer" \
    "itself requires is a fix write" || ok=false
  assert_not_contains "fixer objective drops the location-only constraint" "$fixer" \
    "at the location the finding names" || ok=false

  assert_contains "gate states the Fix-naming rule" "$gate" \
    "name the paths a fix writes" || ok=false
  assert_not_contains "skill carries no copy of the Fix-naming rule" \
    "$SKILL_DIR/SKILL.md" "name the paths a fix writes" || ok=false
  $ok
}

# The unique-stem derivation and the live-stem refusal. Two no-task runs and
# two task-file runs in one repository each derive a distinct suffixed stem,
# and a stem whose state.json records status running is refused before any
# relay write, leaving its record and the repository untouched.
s38_unique_stem_and_live_refusal() {
  local ok=true dir s1 s2 t1 t2 rc live stopped
  dir="$(new_sandbox stem_unique)"
  stage_five_change_repo "$dir"

  bash "$SCRIPTS/run_relay.sh" --root "$dir" >"$dir/no_task_1.out" 2>&1 || ok=false
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >"$dir/no_task_2.out" 2>&1 || ok=false
  s1="$(tail -n 1 "$dir/no_task_1.out")"
  s2="$(tail -n 1 "$dir/no_task_2.out")"
  [[ "${s1##*/}" =~ ^default-[0-9a-f]{8}$ ]] \
    || { log "    first no-task stem is not default-<8 hex>: ${s1##*/}"; ok=false; }
  [[ "${s2##*/}" =~ ^default-[0-9a-f]{8}$ ]] \
    || { log "    second no-task stem is not default-<8 hex>: ${s2##*/}"; ok=false; }
  [[ "$s1" != "$s2" ]] \
    || { log "    two no-task runs shared one stem"; ok=false; }
  [[ -d "$s1" && -d "$s2" ]] \
    || { log "    a derived no-task stem directory is absent"; ok=false; }

  mkdir -p "$dir/tasks"
  printf '# Anchor task\n' > "$dir/tasks/demo_unique.md"
  bash "$SCRIPTS/run_relay.sh" --task tasks/demo_unique.md --root "$dir" \
    >"$dir/task_1.out" 2>&1 || ok=false
  bash "$SCRIPTS/run_relay.sh" --task tasks/demo_unique.md --root "$dir" \
    >"$dir/task_2.out" 2>&1 || ok=false
  t1="$(tail -n 1 "$dir/task_1.out")"
  t2="$(tail -n 1 "$dir/task_2.out")"
  [[ "${t1##*/}" =~ ^demo_unique-[0-9a-f]{8}$ ]] \
    || { log "    first task stem is not <task>-<8 hex>: ${t1##*/}"; ok=false; }
  [[ "${t2##*/}" =~ ^demo_unique-[0-9a-f]{8}$ ]] \
    || { log "    second task stem is not <task>-<8 hex>: ${t2##*/}"; ok=false; }
  [[ "$t1" != "$t2" ]] \
    || { log "    two task-file runs shared one stem"; ok=false; }

  # A live stem is refused before any relay write. The staged stem carries a
  # running record and no repository .gitignore; the refusal must leave both
  # as it found them.
  live="$dir/.git_auto_review/live_stem"
  mkdir -p "$live"
  printf '{"status": "running", "next_round": 2}\n' > "$live/state.json"
  cp "$live/state.json" "$dir/live.before"
  rm -f "$dir/.git_auto_review/.gitignore"
  pin_stem "$dir" live_stem
  rc=0
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >"$dir/live.out" 2>&1 || rc=$?
  [[ "$rc" -ne 0 ]] \
    || { log "    re-initialising a live stem exited 0"; ok=false; }
  assert_contains "live record carries status running before the refusal" \
    "$dir/live.before" '"status": "running"' || ok=false
  [[ ! -e "$dir/.git_auto_review/.gitignore" ]] \
    || { log "    the live-stem refusal wrote .git_auto_review/.gitignore"; ok=false; }
  cmp -s "$live/state.json" "$dir/live.before" \
    || { log "    the live-stem refusal changed state.json"; ok=false; }

  # A stopped record is not refused: the same staged shape carrying stopped is
  # cleared and re-initialised.
  stopped="$dir/.git_auto_review/stopped_stem"
  mkdir -p "$stopped"
  printf '{"status": "stopped", "next_round": 2}\n' > "$stopped/state.json"
  assert_contains "stopped fixture carries status stopped" \
    "$stopped/state.json" '"status": "stopped"' || ok=false
  pin_stem "$dir" stopped_stem
  rc=0
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >"$dir/stopped.out" 2>&1 || rc=$?
  [[ "$rc" -eq 0 ]] \
    || { log "    a stopped stem was refused (rc=$rc)"; ok=false; }
  assert_file "the stopped stem is re-initialised" "$stopped/ledger.txt" || ok=false
  $ok
}

# The `.git_auto_review/STEM` marker is the derivation's first source: a run
# reports that stem verbatim, and the same run with the marker removed derives
# a suffixed stem.
s39_marker_stem_precedence() {
  local ok=true dir stem
  dir="$(new_sandbox stem_marker)"
  stage_five_change_repo "$dir"
  mkdir -p "$dir/.git_auto_review"
  printf 'marker_stem\n' > "$dir/.git_auto_review/STEM"

  bash "$SCRIPTS/run_relay.sh" --root "$dir" >"$dir/marker.out" 2>&1 || ok=false
  stem="$(tail -n 1 "$dir/marker.out")"
  assert_eq "the marker stem is reported verbatim" \
    "$stem" "$dir/.git_auto_review/marker_stem" || ok=false
  assert_file "the marker stem directory exists" "$stem/ledger.txt" || ok=false
  [[ -e "$dir/.git_auto_review/default" ]] \
    && { log "    a default stem was created beside the marker stem"; ok=false; }

  rm -f "$dir/.git_auto_review/STEM"
  bash "$SCRIPTS/run_relay.sh" --root "$dir" >"$dir/derived.out" 2>&1 || ok=false
  stem="$(tail -n 1 "$dir/derived.out")"
  [[ "${stem##*/}" =~ ^default-[0-9a-f]{8}$ ]] \
    || { log "    the markerless run did not derive default-<8 hex>: ${stem##*/}"; ok=false; }
  $ok
}

# The helper-wait protocol: one conditional block inside <loop_policy> stating
# the native-wait-first branch order, the end-the-turn authorization, the
# in-turn and no-result branches, the unrecorded-host default, the forbidden
# poll commands, and the no-notice/dead-helper verification gap.
s40_helper_wait_protocol() {
  local ok=true skill="$SKILL_DIR/SKILL.md" loop_file block_file
  loop_file="$SCRATCH/s40_loop_policy.txt"
  block_file="$SCRATCH/s40_helper_wait.txt"
  awk '/<loop_policy>/,/<\/loop_policy>/' "$skill" \
    | tr '\n' ' ' | tr -s ' ' > "$loop_file"
  awk '/<helper_wait>/,/<\/helper_wait>/' "$skill" \
    | tr '\n' ' ' | tr -s ' ' > "$block_file"

  assert_contains "helper_wait sits inside loop_policy" "$loop_file" \
    "<helper_wait>" || ok=false
  assert_contains "native wait tool is the first branch" "$block_file" \
    "when the host exposes a native wait tool, use that tool first" || ok=false
  assert_contains "otherwise follow the recorded delivery shape" "$block_file" \
    "otherwise follow the delivery shape the host is recorded to have in \`../harness_portability/references/delegation-surfaces.md\`" \
    || ok=false
  assert_contains "unrecorded hosts are named" "$block_file" \
    "Antigravity, VS Code, and Codex's own delivery property" || ok=false
  assert_contains "unrecorded-host default names the gap and uses foreground/batch delivery" "$block_file" \
    "do not assume a result-bearing notice, name the verification gap, and use foreground/batch delivery" \
    || ok=false
  assert_contains "end-the-turn wait on a result-bearing notice" "$block_file" \
    "end the turn with no further tool calls and let the notice resume the run" \
    || ok=false
  assert_contains "ending the turn while a helper is in flight is authorized" "$block_file" \
    "Ending the turn while a background helper is in flight is explicitly authorized" \
    || ok=false
  assert_contains "no report write, reprint, or stop path while in flight" "$block_file" \
    "do not write \`report.txt\`, do not reprint the run's answer to the caller, and do not otherwise take the stop path" \
    || ok=false
  assert_contains "in-turn blocking return is consumed directly" "$block_file" \
    "When the spawn blocks in-turn and returns the helper's result inside the turn, consume that return directly" \
    || ok=false
  assert_contains "no-result notice falls back to foreground/batch or persisted return" "$block_file" \
    "When a completion notice carries no result, use foreground/batch delivery or the helper's persisted return" \
    || ok=false
  assert_contains "busy-polling is forbidden with named commands" "$block_file" \
    "Never busy-poll with shell \`date\`, \`sleep\`, \`ls\` of the relay, repeated \`git status\`, or other status checks" \
    || ok=false
  assert_contains "no-notice case is a verification gap" "$block_file" \
    "a helper that dies mid-run, a dropped notice, or an unrecorded headless wake" \
    || ok=false
  assert_contains "no-notice case states no observation, timeout, or wake" "$block_file" \
    "no observation, timeout, or wake without the polling this block forbids" \
    || ok=false
  assert_contains "dead-helper stop points at agent_failure_policy class 2" "$block_file" \
    "point at \`<agent_failure_policy>\` class 2 (\`mid-run-death\`) for the stop it earns" \
    || ok=false
  assert_contains "no timeout, re-invocation, re-entry fallback, or polling trigger" "$block_file" \
    "adds no timeout, re-invocation, or re-entry fallback and no polling trigger" \
    || ok=false
  assert_not_contains "no host-specific return tool is named" "$block_file" \
    "macro_return" || ok=false
  $ok
}

# The gate-window tree immutability contract: the gate agent's policy block,
# git_review's tree rule with its single owner, the git_auto_review guard and
# stop condition, and every script enumeration naming run_gate_guard.sh.
s41_gate_tree_immutability_contract() {
  local ok=true work="$SCRATCH/gate_tree_immutability"
  local gate="$AGENTS_DIR/auto_gate_git.md"
  local skill="$SKILL_DIR/SKILL.md"
  local greview="$REPO_ROOT/plugins/ai_dev/skills/git_review/SKILL.md"
  local fallback="$REPO_ROOT/plugins/ai_dev/skills/git_review/references/manual_fallback.md"
  local command
  rm -rf "$work"
  mkdir -p "$work"
  awk '/<tree_immutability>/,/<\/tree_immutability>/' "$gate" \
    > "$work/gate_block.txt"
  awk '/<leave_the_tree_alone>/,/<\/leave_the_tree_alone>/' "$greview" \
    > "$work/leave_block.txt"
  awk '/<run_the_gates>/,/<\/run_the_gates>/' "$greview" \
    > "$work/run_gates.txt"
  awk '/<stop_rule>/,/<\/stop_rule>/' "$skill" > "$work/stop_rule.txt"
  awk '/<round_driver>/,/<\/round_driver>/' "$skill" > "$work/round_driver.txt"

  assert_contains "gate policy carries the tree_immutability block" \
    "$work/gate_block.txt" "<tree_immutability>" || ok=false
  assert_not_contains "gate old write-only rule is folded into the block" \
    "$gate" "Write only the evidence-scratch files" || ok=false
  for command in 'git restore' 'git checkout --' 'git checkout .' \
    'git reset' 'git stash' 'git clean' 'git apply' 'git rm'; do
    assert_contains "gate block forbids $command" \
      "$work/gate_block.txt" "$command" || ok=false
    assert_contains "git_review leave block forbids $command" \
      "$work/leave_block.txt" "$command" || ok=false
  done
  assert_contains "gate block bans in-tree probes" \
    "$work/gate_block.txt" "in-tree probe" || ok=false
  assert_contains "gate block bans hardlink copies" \
    "$work/gate_block.txt" "hardlink copy" || ok=false
  assert_contains "gate block names cp -al" \
    "$work/gate_block.txt" "cp -al" || ok=false
  assert_contains "gate block names cp -l" \
    "$work/gate_block.txt" "cp -l" || ok=false
  assert_contains "gate block requires an independent copy outside the repo" \
    "$work/gate_block.txt" "independent copy outside the repository" || ok=false
  assert_contains "gate block bans restoring a changed path" \
    "$work/gate_block.txt" "restore-based cleanup" || ok=false
  assert_contains "gate block names the gate window" \
    "$work/gate_block.txt" "changed during the gate window" || ok=false
  assert_contains "gate block states permitted writes" \
    "$work/gate_block.txt" "permitted paths" || ok=false
  assert_contains "gate block permits the evidence scratch" \
    "$work/gate_block.txt" "evidence-scratch" || ok=false
  assert_contains "gate block permits the relay directory" \
    "$work/gate_block.txt" ".git_auto_review/" || ok=false
  assert_contains "gate block permits the review record" \
    "$work/gate_block.txt" ".git_review/" || ok=false
  assert_contains "gate block keeps the write-permission list scoped to the reviewed tree" \
    "$work/gate_block.txt" "The gate writes only these permitted paths inside the reviewed tree:" || ok=false
  assert_contains "gate block scopes the write-permitted list inside the reviewed tree" \
    "$work/gate_block.txt" "The gate writes only these permitted paths inside the reviewed tree: the run's ignored relay directory under \`.git_auto_review/\`, and the \`.git_review/\` record" \
    || ok=false
  assert_contains "gate block permits the outside-the-tree build-output directory" \
    "$work/gate_block.txt" "Outside the reviewed tree it also writes the evidence-scratch directory \`git_review\` uses and the outside-the-tree build-output directory that a build-producing command's output switch targets" \
    || ok=false
  assert_contains "gate block names the concrete Cargo output switch" \
    "$work/gate_block.txt" '`CARGO_TARGET_DIR` outside the tree for a Cargo build' \
    || ok=false
  assert_contains "gate block states the redirect, independent-copy, skip fallback order" \
    "$work/gate_block.txt" "Keep a reproduction or gate command's build output out of the reviewed tree with the tool's own output switch, such as \`CARGO_TARGET_DIR\` outside the tree for a Cargo build, \`PYTHONDONTWRITEBYTECODE=1\` or \`-B\` for interpreter bytecode, or a package manager's install prefix outside the tree; when the tool offers no such switch, run the command from the independent copy outside the repository; when neither is available, skip the command and name it as skipped in the report lead." \
    || ok=false
  assert_contains "run_the_gates block keeps the missing-runtime or absent-linter skip" \
    "$work/run_gates.txt" "Name a missing hook runtime or absent linter as skipped and continue the run." \
    || ok=false
  assert_contains "run_the_gates block scopes the fallback to every git_review run" \
    "$work/run_gates.txt" 'On every `git_review` run, keep a build-producing gate command' \
    || ok=false
  assert_contains "run_the_gates block states the redirect, independent-copy, skip fallback order" \
    "$work/run_gates.txt" "keep a build-producing gate command's build output out of the reviewed tree with the tool's own output switch, such as \`CARGO_TARGET_DIR\` outside the tree for a Cargo build; when the tool offers no such switch, run the command from the independent copy outside the repository; when neither is available, skip the command and name it as skipped in the report lead." \
    || ok=false
  assert_contains "gate block states guard tolerance for ignored bytecode" \
    "$work/gate_block.txt" 'already-ignored `__pycache__`/`.pyc`' || ok=false
  assert_contains "gate block states guard tolerance for macro-loop paths" \
    "$work/gate_block.txt" '`.macro-loop/` paths' || ok=false
  assert_contains "gate block keeps the gate's own write ban beside the tolerance" \
    "$work/gate_block.txt" "while the gate itself still writes nothing" || ok=false
  for path in '<fast_forward_when_clean>' '<publishing>' \
    '<reviewer_side_edits>' '<scratch_worktree>' '<fetch_first>' '--no-fetch'; do
    assert_contains "gate block retains forbidden mutation path $path" \
      "$work/gate_block.txt" "$path" || ok=false
  done

  assert_contains "leave block requires an independent copy outside the repo" \
    "$work/leave_block.txt" "copy outside the repository" || ok=false
  assert_contains "leave block bans hardlink copies" \
    "$work/leave_block.txt" "hardlink copy" || ok=false
  assert_contains "leave block names cp -al" \
    "$work/leave_block.txt" "cp -al" || ok=false
  assert_contains "leave block names cp -l" \
    "$work/leave_block.txt" "cp -l" || ok=false
  assert_contains "leave block keeps cleanup from authorizing a tree edit" \
    "$work/leave_block.txt" \
    "never authorizes removing, restoring, or editing a file inside the reviewed tree" \
    || ok=false
  assert_contains "leave block keeps the review record allowance" \
    "$work/leave_block.txt" ".git_review/" || ok=false
  assert_contains "manual fallback points at leave_the_tree_alone" \
    "$fallback" "<leave_the_tree_alone>" || ok=false
  assert_not_contains "manual fallback drops its narrower copy" \
    "$fallback" "Run no stash, no reset, and no checkout-discard on the user's tree on any path." \
    || ok=false

  assert_contains "stop rule captures before the gate call" \
    "$work/stop_rule.txt" "scripts/run_gate_guard.sh --capture" || ok=false
  assert_contains "stop rule compares after the gate returns" \
    "$work/stop_rule.txt" "scripts/run_gate_guard.sh --compare" || ok=false
  assert_contains "stop rule captures tracked content" \
    "$work/stop_rule.txt" "git diff HEAD --binary --no-color --no-ext-diff" \
    || ok=false
  assert_contains "stop rule captures untracked content" \
    "$work/stop_rule.txt" "untracked file content" || ok=false
  assert_contains "stop rule captures the ignored path set" \
    "$work/stop_rule.txt" "ignored path set" || ok=false
  assert_contains "stop rule compares before triage, early close, or Snapshot" \
    "$work/stop_rule.txt" "before triage, any early close, or Snapshot" || ok=false
  assert_contains "stop rule names the tree-change stop label" \
    "$work/stop_rule.txt" "a tree change during the gate" || ok=false
  assert_contains "stop rule forbids auto-revert" \
    "$work/stop_rule.txt" "without auto-reverting" || ok=false
  assert_contains "stop rule reports the gate-window divergence without attributing the write to the gate" \
    "$work/stop_rule.txt" "reports the gate-window divergence without attributing the write to the gate" \
    || ok=false
  assert_contains "stop rule names a concurrent writer as a cause of the same divergence" \
    "$work/stop_rule.txt" "because a concurrent writer can produce the same divergence" \
    || ok=false
  assert_contains "stop rule keeps the prints verb for the changed paths" \
    "$work/stop_rule.txt" "prints the changed paths" || ok=false
  assert_not_contains "stop rule drops the gate-write baseline rationale" \
    "$work/stop_rule.txt" "so a gate write is never absorbed into the round baseline" \
    || ok=false
  assert_contains "stop condition list carries the tree-change stop" \
    "$skill" "- a tree change during the gate" || ok=false
  assert_contains "final-state labels carry the tree-change stop" \
    "$skill" '`a concurrent modification`; `a tree change during the gate`; and `a CHARTER-before-write refusal`' \
    || ok=false
  assert_contains "stop rule lists the permitted paths" \
    "$work/stop_rule.txt" "evidence-scratch directory outside the reviewed tree" \
    || ok=false
  assert_contains "stop rule lists the relay directory" \
    "$work/stop_rule.txt" ".git_auto_review/" || ok=false
  assert_contains "stop rule lists the review record" \
    "$work/stop_rule.txt" ".git_review/" || ok=false
  assert_contains "stop rule points at the harness run-output trees" \
    "$work/stop_rule.txt" "harness run-output trees" || ok=false
  assert_contains "stop rule names ignored bytecode tolerance" \
    "$work/stop_rule.txt" 'already-ignored `__pycache__`/`.pyc`' || ok=false
  assert_contains "stop rule names macro-loop tolerance" \
    "$work/stop_rule.txt" '.macro-loop/' || ok=false
  assert_contains "stop rule gates permitted paths on git-ignore state" \
    "$work/stop_rule.txt" "each tolerated only when git-ignored" || ok=false

  assert_contains "round driver captures before the gate call" \
    "$work/round_driver.txt" "scripts/run_gate_guard.sh --capture" || ok=false
  assert_contains "round driver compares after the gate returns" \
    "$work/round_driver.txt" "scripts/run_gate_guard.sh --compare" || ok=false
  assert_contains "round driver names the tree-change stop label" \
    "$work/round_driver.txt" "a tree change during the gate" || ok=false
  assert_contains "round driver compares before triage, early close, or Snapshot" \
    "$work/round_driver.txt" "before triage, any early close, or Snapshot" \
    || ok=false
  assert_contains "round driver auto-reverts nothing" \
    "$work/round_driver.txt" "auto-reverting nothing" || ok=false

  assert_contains "failure policy class 5 names the gate guard exits" \
    "$skill" '`scripts/run_gate_guard.sh` for its usage and environment exits' \
    || ok=false
  assert_contains "failure policy carves the divergence exit out" \
    "$skill" "divergence exit, exit 3, stays outside this class" || ok=false
  assert_contains "failure policy keeps the ledger carve-out beside it" \
    "$skill" '`scripts/run_ledger.sh` stays outside this class' || ok=false

  assert_contains "relay file list names gate-pre.patch" \
    "$skill" "gate-pre.patch" || ok=false
  assert_contains "relay file list names gate-pre.untracked.tar" \
    "$skill" "gate-pre.untracked.tar" || ok=false
  assert_contains "relay file list names gate-pre.ignored.manifest" \
    "$skill" "gate-pre.ignored.manifest" || ok=false
  assert_contains "flag vocabulary names the gate guard flags" \
    "$skill" '`run_gate_guard.sh` takes `--stem` and `--root` plus one of `--capture` or `--compare`' \
    || ok=false
  assert_contains "snapshots ignored entry names the gate guard" \
    "$skill" '`scripts/run_snapshot.sh`, `scripts/run_round_diff.sh`, `scripts/run_gate_guard.sh`, and `scripts/run_restore.sh` each apply this same exclusion' \
    || ok=false
  assert_contains "snapshots run-output exclusion is ignore-gated" \
    "$skill" "tolerating a path under one of those prefixes only when git ignores it" \
    || ok=false

  local file
  for file in "$REPO_ROOT/tests/git_auto_review/README.md" \
    "$REPO_ROOT/tests/git_auto_review/evals/README.md" \
    "$REPO_ROOT/tests/CLAUDE.md" \
    "$REPO_ROOT/tests/README.md" \
    "$REPO_ROOT/tests/git_auto_review/script_tests/run.sh"; do
    assert_contains "enumeration names run_gate_guard.sh in ${file##*/}" \
      "$file" "run_gate_guard.sh" || ok=false
    assert_not_contains "frozen five-script count is gone in ${file##*/}" \
      "$file" "five bundled scri""pts" || ok=false
  done
  $ok
}

# The gate-window guard script: capture writes the three gate-pre artefacts,
# a clean comparison prints the stem directory last, permitted paths stay
# invisible, and a content change to an already-dirty tracked file, an
# untracked content change/add/delete, or a new ignored path prints the changed
# path and exits 3.
s42_run_gate_guard_detects_tree_changes() {
  local ok=true dir stem rc out outdir
  dir="$(new_sandbox gate_guard)"
  outdir="$SCRATCH/gate_guard_out"
  rm -rf "$outdir"
  mkdir -p "$outdir"
  stage_ignore_repo "$dir" $'*.log\ntests/**/workspace/\n' || return 1
  mkdir -p "$dir/.git_auto_review"
  printf '*\n' > "$dir/.git_auto_review/.gitignore"
  printf 'a1\nA2\n' > "$dir/tracked.txt"
  printf 'u1\nu2\n' > "$dir/untracked.txt"
  stem="$dir/.git_auto_review/default"

  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --capture \
    >"$outdir/capture.out" 2>&1 \
    || { log "    run_gate_guard.sh --capture exited non-zero"; ok=false; }
  assert_file "gate-pre.patch" "$stem/gate-pre.patch" || ok=false
  assert_file "gate-pre.untracked.tar" "$stem/gate-pre.untracked.tar" || ok=false
  assert_file "gate-pre.ignored.manifest" \
    "$stem/gate-pre.ignored.manifest" || ok=false
  assert_eq "capture prints its stem directory last" \
    "$(tail -n 1 "$outdir/capture.out")" "$stem" || ok=false

  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$outdir/clean.out" 2>&1 \
    || { log "    compare on the unchanged tree exited non-zero"; ok=false; }
  assert_eq "a clean compare prints its stem directory last" \
    "$(tail -n 1 "$outdir/clean.out")" "$stem" || ok=false

  mkdir -p "$dir/.git_review" "$dir/tests/sample/workspace"
  printf '*\n' > "$dir/.git_review/.gitignore"
  printf 'report\n' > "$dir/.git_review/report.md"
  printf 'relay\n' > "$stem/relay-only.txt"
  printf 'out\n' > "$dir/tests/sample/workspace/out.txt"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$outdir/permitted.out" 2>&1 \
    || { log "    permitted paths were reported as a tree change"; ok=false; }
  assert_eq "permitted paths leave the comparison clean" \
    "$(tail -n 1 "$outdir/permitted.out")" "$stem" || ok=false

  # Each mutation runs against the same captured state and is undone before
  # the next one, so every case isolates its own changed path.
  printf 'a1\nA2\nA3\n' > "$dir/tracked.txt"
  out="$outdir/dirty.out"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 3 ]] || { log "    dirty tracked change: expected exit 3, got $rc"; ok=false; }
  assert_contains "dirty tracked change prints its path" "$out" "tracked.txt" \
    || ok=false
  printf 'a1\nA2\n' > "$dir/tracked.txt"

  printf 'u1\nU2\n' > "$dir/untracked.txt"
  out="$outdir/untracked_change.out"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 3 ]] || { log "    untracked content change: expected exit 3, got $rc"; ok=false; }
  assert_contains "untracked content change prints its path" "$out" "untracked.txt" \
    || ok=false
  printf 'u1\nu2\n' > "$dir/untracked.txt"

  printf 'new\n' > "$dir/added.txt"
  out="$outdir/untracked_add.out"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 3 ]] || { log "    untracked add: expected exit 3, got $rc"; ok=false; }
  assert_contains "untracked add prints its path" "$out" "added.txt" || ok=false
  rm -f "$dir/added.txt"

  rm -f "$dir/untracked.txt"
  out="$outdir/untracked_delete.out"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 3 ]] || { log "    untracked delete: expected exit 3, got $rc"; ok=false; }
  assert_contains "untracked delete prints its path" "$out" "untracked.txt" \
    || ok=false
  printf 'u1\nu2\n' > "$dir/untracked.txt"

  printf 'log\n' > "$dir/new.log"
  out="$outdir/ignored_add.out"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 3 ]] || { log "    new ignored path: expected exit 3, got $rc"; ok=false; }
  assert_contains "new ignored path prints its path" "$out" "new.log" || ok=false
  rm -f "$dir/new.log"

  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$outdir/final_clean.out" 2>&1 \
    || { log "    compare did not return clean after the mutations were undone"; ok=false; }
  $ok
}

# The gate-window guard on an empty tracked patch: capture then compare on a
# clean tree and on an untracked-only tree both exit 0 and print the stem
# directory last, and a gate-time mutation from either state is reported as a
# changed path with exit 3.
s43_run_gate_guard_empty_patch() {
  local ok=true dir stem rc out outdir
  outdir="$SCRATCH/gate_guard_empty_out"
  rm -rf "$outdir"
  mkdir -p "$outdir"

  # Clean tree.
  dir="$(new_sandbox gate_guard_clean)"
  stage_ignore_repo "$dir" $'*.log\n' || return 1
  mkdir -p "$dir/.git_auto_review"
  printf '*\n' > "$dir/.git_auto_review/.gitignore"
  stem="$dir/.git_auto_review/default"

  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --capture \
    >"$outdir/clean_capture.out" 2>&1 \
    || { log "    clean tree capture exited non-zero"; ok=false; }
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$outdir/clean_compare.out" 2>&1 \
    || { log "    clean tree compare exited non-zero"; ok=false; }
  assert_eq "clean tree compare prints its stem directory last" \
    "$(tail -n 1 "$outdir/clean_compare.out")" "$stem" || ok=false

  printf 'a1\nA2\n' > "$dir/tracked.txt"
  out="$outdir/clean_mutation.out"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 3 ]] || { log "    clean-tree mutation: expected exit 3, got $rc"; ok=false; }
  assert_contains "clean-tree mutation prints its path" "$out" "tracked.txt" \
    || ok=false

  # Untracked-only tree.
  dir="$(new_sandbox gate_guard_untracked_only)"
  stage_ignore_repo "$dir" $'*.log\n' || return 1
  mkdir -p "$dir/.git_auto_review"
  printf '*\n' > "$dir/.git_auto_review/.gitignore"
  printf 'u1\nu2\n' > "$dir/untracked.txt"
  stem="$dir/.git_auto_review/default"

  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --capture \
    >"$outdir/untracked_capture.out" 2>&1 \
    || { log "    untracked-only tree capture exited non-zero"; ok=false; }
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$outdir/untracked_compare.out" 2>&1 \
    || { log "    untracked-only tree compare exited non-zero"; ok=false; }
  assert_eq "untracked-only tree compare prints its stem directory last" \
    "$(tail -n 1 "$outdir/untracked_compare.out")" "$stem" || ok=false

  printf 'u1\nU2\n' > "$dir/untracked.txt"
  out="$outdir/untracked_mutation.out"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 3 ]] || { log "    untracked-only mutation: expected exit 3, got $rc"; ok=false; }
  assert_contains "untracked-only mutation prints its path" "$out" "untracked.txt" \
    || ok=false
  $ok
}

# A mode-only change during the gate window is a tree change: the pre-gate
# executable bit comes from the patch mode lines, git ls-tree HEAD, and the
# untracked tar member modes.
s44_run_gate_guard_detects_mode_changes() {
  local ok=true dir stem rc out outdir
  dir="$(new_sandbox gate_guard_mode)"
  outdir="$SCRATCH/gate_guard_mode_out"
  rm -rf "$outdir"
  mkdir -p "$outdir"
  stage_ignore_repo "$dir" $'*.log\n' || return 1
  mkdir -p "$dir/.git_auto_review"
  printf '*\n' > "$dir/.git_auto_review/.gitignore"
  stem="$dir/.git_auto_review/default"

  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --capture \
    >"$outdir/capture.out" 2>&1 \
    || { log "    run_gate_guard.sh --capture exited non-zero"; ok=false; }

  chmod +x "$dir/tracked.txt"
  out="$outdir/tracked_mode.out"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 3 ]] || { log "    tracked mode change: expected exit 3, got $rc"; ok=false; }
  assert_contains "tracked mode change prints its path" "$out" "tracked.txt" \
    || ok=false
  chmod -x "$dir/tracked.txt"

  # A mode change already present at capture is the pre-gate state, not a
  # gate-window divergence, and flipping it back is.
  chmod +x "$dir/tracked.txt"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --capture \
    >"$outdir/tracked_pre_capture.out" 2>&1 \
    || { log "    capture with an executable tracked file exited non-zero"; ok=false; }
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$outdir/tracked_pre_clean.out" 2>&1 \
    || { log "    executable tracked file at capture was reported as a change"; ok=false; }
  chmod -x "$dir/tracked.txt"
  out="$outdir/tracked_pre_mode.out"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 3 ]] || { log "    pre-gate tracked mode flip: expected exit 3, got $rc"; ok=false; }
  assert_contains "pre-gate tracked mode flip prints its path" "$out" "tracked.txt" \
    || ok=false

  printf 'u1\n' > "$dir/untracked.txt"
  chmod +x "$dir/untracked.txt"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --capture \
    >"$outdir/untracked_capture.out" 2>&1 \
    || { log "    capture with an executable untracked file exited non-zero"; ok=false; }
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$outdir/untracked_clean.out" 2>&1 \
    || { log "    executable untracked file at capture was reported as a change"; ok=false; }
  chmod -x "$dir/untracked.txt"
  out="$outdir/untracked_mode.out"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 3 ]] || { log "    untracked mode change: expected exit 3, got $rc"; ok=false; }
  assert_contains "untracked mode change prints its path" "$out" "untracked.txt" \
    || ok=false
  $ok
}

# A tracked path marked export-ignore in .gitattributes is absent from
# `git archive HEAD`, so the pre-gate tree must be rebuilt from the HEAD tree
# entries and blob contents instead; a modified export-ignored path captured
# before the gate compares clean, and a gate-window change to it diverges.
s45_run_gate_guard_export_ignore_paths() {
  local ok=true dir stem rc out outdir
  dir="$(new_sandbox gate_guard_export_ignore)"
  outdir="$SCRATCH/gate_guard_export_ignore_out"
  rm -rf "$outdir"
  mkdir -p "$outdir"
  stage_ignore_repo "$dir" $'*.log\n' || return 1
  printf 'secret.txt export-ignore\n' > "$dir/.gitattributes"
  printf 's1\n' > "$dir/secret.txt"
  (
    set -e
    cd "$dir"
    git add .gitattributes secret.txt
    git commit --quiet -m "add export-ignore path"
  ) || return 1
  mkdir -p "$dir/.git_auto_review"
  printf '*\n' > "$dir/.git_auto_review/.gitignore"
  printf 's1\nS2\n' > "$dir/secret.txt"
  stem="$dir/.git_auto_review/default"

  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --capture \
    >"$outdir/capture.out" 2>&1 \
    || { log "    capture with a modified export-ignore path exited non-zero"; ok=false; }
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$outdir/clean.out" 2>&1 \
    || { log "    compare with a modified export-ignore path exited non-zero"; ok=false; }
  assert_eq "export-ignore clean compare prints its stem directory last" \
    "$(tail -n 1 "$outdir/clean.out")" "$stem" || ok=false

  printf 's1\nS3\n' > "$dir/secret.txt"
  out="$outdir/changed.out"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 3 ]] || { log "    export-ignore change: expected exit 3, got $rc"; ok=false; }
  assert_contains "export-ignore change prints its path" "$out" "secret.txt" \
    || ok=false
  $ok
}

# The delta verifier treats the round diff as the authoritative hunk set and
# maps a valid zero-context diff as written, while a genuinely malformed or
# truncated diff still returns helper_result: unable. The skill's relay
# paragraph names the round diff's authoritative role inside its sole-writer
# sentence, and the two direct-agent evals pin the mapped and unable arms.
s46_round_diff_authority_contract() {
  local ok=true verifier="$AGENTS_DIR/auto_verifier_git.md"
  local skill="$SKILL_DIR/SKILL.md"
  local evals_json="$REPO_ROOT/tests/git_auto_review/evals/evals.json"
  local evals_readme="$REPO_ROOT/tests/git_auto_review/evals/README.md"
  local grade="$REPO_ROOT/tests/git_auto_review/evals/grade.sh"
  local fixtures="$REPO_ROOT/tests/git_auto_review/evals/fixtures"
  local id

  assert_contains "verifier treats the round diff as authoritative" "$verifier" \
    "treat \`round-r<round>.diff.txt\` as the authoritative hunk and path-only entry set" \
    || ok=false
  assert_contains "verifier maps entries as written" "$verifier" \
    "map each of its entries as written in file order" || ok=false
  assert_contains "verifier forbids re-deriving or validating the diff" "$verifier" \
    "Do not re-derive the diff or validate its hunk set against the working tree" \
    || ok=false
  assert_contains "verifier forbids validating against pre-fix artefacts" "$verifier" \
    "\`pre-fix.patch\` or other pre-fix artefacts, or any other evidence" \
    || ok=false
  assert_contains "verifier limits the working-tree read to licensing" "$verifier" \
    "read the working tree only to understand content licensing where needed" \
    || ok=false
  assert_contains "verifier forbids rejecting the diff on consistency grounds" "$verifier" \
    "never to reject the diff as incomplete or inconsistent" || ok=false
  assert_contains "verifier states the trailing-context fact" "$verifier" \
    "can end on a changed line with no trailing context" || ok=false
  assert_contains "verifier states adjacent old-line hunk positions are normal" "$verifier" \
    "adjacent old-line hunk positions are normal" || ok=false
  assert_contains "verifier states identical closing lines can match as context" "$verifier" \
    "identical closing lines can match as context" || ok=false

  assert_contains "unable names unreadable required input" "$verifier" \
    "a required input cannot be read" || ok=false
  assert_contains "unable names an incomplete or malformed unified diff" "$verifier" \
    "the round diff is not a complete parseable unified diff" || ok=false
  assert_contains "unable names a header whose counts exceed its body" "$verifier" \
    "hunk header whose stated line counts exceed the body lines present" \
    || ok=false
  assert_contains "unable names the non-zero header with no body" "$verifier" \
    "a non-zero-count header with no body, as in \`@@ -0,0 +1,12 @@\`" \
    || ok=false
  assert_contains "unable names a header and body line-count mismatch" "$verifier" \
    "hunk body whose line counts do not match its header" || ok=false
  assert_contains "zero-count empty-file hunk is a complete mapped hunk" "$verifier" \
    "\`@@ -0,0 +0,0 @@\` that \`scripts/run_round_diff.sh\` emits, is a complete hunk and is mapped" \
    || ok=false
  assert_contains "unusual but valid diff is mapped" "$verifier" \
    "A readable, valid diff that merely looks unusual is mapped" || ok=false
  assert_contains "genuinely malformed diff still returns unable" "$verifier" \
    "a genuinely malformed or truncated diff still returns \`helper_result: unable\`" \
    || ok=false
  assert_not_contains "old delta map-in-file-order wording is gone" "$verifier" \
    "In delta mode, map each hunk or path-only entry of \`round-r<round>.diff.txt\` in file order." \
    || ok=false
  assert_not_contains "old unqualified unable input list is gone" "$verifier" \
    "when verification cannot run: the gate return, the diff, the ledger, or the target cannot be read, or no readable input set is supplied." \
    || ok=false

  assert_contains "skill names the round diff as the delta verifier's authoritative hunk set" \
    "$skill" "is the delta verifier's authoritative hunk set, path-only entries included, that \`auto_verifier_git\` maps as written" \
    || ok=false
  assert_contains "skill names run_round_diff.sh as the sole writer in its writer sentence" \
    "$skill" "that script is the sole writer and the one statement of how the file is written" \
    || ok=false
  assert_not_contains "skill drops the old sole-writer phrasing" "$skill" \
    "that script is the one statement of how the file is written" || ok=false
  local writer_count
  writer_count="$(grep -Fc -- "one statement of how the file is written" "$skill")"
  assert_eq "skill carries the writer statement once" "$writer_count" "1" \
    || ok=false

  for id in maps_a_zero_context_round_diff declares_inability_for_truncated_round_diff; do
    assert_contains "evals.json registers $id" "$evals_json" "\"$id\"" || ok=false
    assert_contains "evals README lists $id" "$evals_readme" "| \`$id\` |" || ok=false
    assert_contains "grade.sh grades $id" "$grade" "  $id)" || ok=false
    assert_file "$id fixture" "$fixtures/$id/setup.sh" || ok=false
  done
  $ok
}

# The gate-window guard pins its captured diff prefixes, so a user
# diff.noprefix setting does not break compare on the guard's own patch.
s47_run_gate_guard_pins_diff_prefixes() {
  local ok=true dir stem outdir
  outdir="$SCRATCH/gate_guard_prefixes_out"
  rm -rf "$outdir"
  mkdir -p "$outdir"
  dir="$(new_sandbox gate_guard_prefixes)"
  stage_ignore_repo "$dir" $'*.log\n' || return 1
  git -C "$dir" config diff.noprefix true
  printf 'a1\nA2\n' > "$dir/tracked.txt"
  mkdir -p "$dir/.git_auto_review"
  printf '*\n' > "$dir/.git_auto_review/.gitignore"
  stem="$dir/.git_auto_review/default"

  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --capture \
    >"$outdir/capture.out" 2>&1 \
    || { log "    diff.noprefix capture exited non-zero"; ok=false; }
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$outdir/compare.out" 2>&1 \
    || { log "    diff.noprefix compare exited non-zero"; ok=false; }
  assert_eq "diff.noprefix compare prints its stem directory last" \
    "$(tail -n 1 "$outdir/compare.out")" "$stem" || ok=false
  $ok
}

scenario s1 "new skill and agents exist with aligned frontmatter" s1_files_and_frontmatter
scenario s2 "new pseudo-XML artefacts lint clean" s2_pseudo_xml_lints
scenario s3 "lane classification is stated once and read by the gate" s3_lane_classification_single_source
scenario s4 "convergence states the four labels and the stop conditions once" s4_convergence_labels_single_source
scenario s5 "the carry-over blocks and path resolution exist" s5_carryover_blocks
scenario s6 "run_ledger.sh honours the ledger exit and reporting contract" s6_ledger_contract
scenario s7 "run_relay.sh initialises the relay and preserves marked pairs" s7_relay_init_and_preseed
scenario s8 "run_snapshot.sh writes the pre-fix pair and the once-only baseline" s8_snapshot_and_baseline
scenario s9 "run_restore.sh reproduces the captured worktree, index untouched" s9_restore_reproduces_captured_state
scenario s10 "run_restore.sh reports the state it cannot reproduce" s10_restore_reports_inability
scenario s11 "the Makefile EXCLUDE prune covers a repository-root run" s11_makefile_exclude_prune
scenario s12 "the shared isolation allowlist names the harness prefix" s12_isolation_allowlist
scenario s13 "run_restore.sh reproduces a clean pre-fix tree" s13_restore_clean_tree
scenario s14 "the eval runner stops on a failed or empty stage" s14_eval_runner_stage_guard
scenario s15 "run_round_diff.sh reports each changed path kind once" s15_round_diff_path_kinds
scenario s16 "run_restore.sh removes the folders the fixer created" s16_restore_removes_fixer_folders
scenario s17 "run_round_diff.sh carries binary paths as path-only hunks" s17_round_diff_binary_paths
scenario s18 "run_snapshot.sh skips the harness run-output trees and writes a path-only manifest" s18_snapshot_skips_run_output_trees
scenario s19 "run_ledger.sh runs every command with bytecode writing off" s19_ledger_bytecode_off
scenario s20 "snapshot and restore survive a newline in an untracked name" s20_newline_untracked_path
scenario s21 "the branch-and-worktree grader scopes defects to their section" s21_grade_section_scope
scenario s22 "the ledger grader keys its check per finding" s22_grade_ledger_per_finding
# The inert-worker pin: stage every eval, grade it against an empty response,
# and fail when any eval grades PASS. A grader that certifies an untouched
# sandbox is the defect; this scenario turns red whenever one returns.
s24_inert_worker_probe_pin() {
  local out rc
  out=$(python3 "$REPO_ROOT/tests/lib/inert_worker_probe.py" \
    --harness git_auto_review 2>&1) && rc=0 || rc=$?
  [[ "$rc" == 0 ]] || log "$out"
  assert_eq "inert-worker probe exit (0 when no eval grades PASS)" "$rc" "0"
}

scenario s23 "the eval docs and runbook enumerate the measured behaviour" s23_eval_docs_inventory
scenario s24 "inert worker: no eval grades PASS on an empty response" s24_inert_worker_probe_pin
scenario s25 "the ignored-set steps stay under their recorded bounds at 3,000 paths" s25_ignored_set_scaling
scenario s26 "run_restore.sh reports a failed set comparison" s26_restore_reports_failed_comparison
scenario s27 "the byproduct rule names build output and keeps it outside the tree" s27_byproduct_rule_names_build_output
scenario s28 "the nested and inline run mode is stated once and recorded" s28_nested_run_mode_contract
scenario s29 "every script takes one flag vocabulary and prints its relay directory" s29_flag_vocabulary_parity
scenario s30 "each script's help and header state its flag set" s30_help_states_each_flag_set
scenario s31 "the pre-change flag spellings stay as aliases" s31_legacy_flag_aliases
scenario s32 "run_ledger.sh --ledger alone prints the ledger's parent as its relay directory" s32_ledger_explicit_path_only
scenario s33 "a Snapshot step seeds its own round's record files" s33_snapshot_seeds_round_records
scenario s34 "the snapshot seeds the verifier record before the triage pair lands" s34_snapshot_seeds_before_triage
scenario s35 "run_ledger.sh --stem runs each command from --root" s35_ledger_stem_runs_from_root
scenario s36 "the exclude input is documented, classified, and refused at init when it carries magic" s36_exclude_input_contract
scenario s37 "the Fix-named path licenses the hunk and the fixer names every path it writes" s37_fix_named_path_licensing
scenario s38 "each run derives a unique stem and a live stem is refused before any relay write" s38_unique_stem_and_live_refusal
scenario s39 "the .git_auto_review/STEM marker is the derivation's first source" s39_marker_stem_precedence
scenario s40 "the helper-wait protocol states the conditional wait path and forbids busy-polling" s40_helper_wait_protocol
# The gate guard tolerates already-ignored bytecode and .macro-loop paths in
# both its bash and Python allowed-path checks while a real source change
# still aborts, and --help names the same permitted paths.
s48_run_gate_guard_tolerates_ignored_bytecode_and_macro_loop() {
  local ok=true dir stem rc out outdir guard help work path bash_verdict
  guard="$SCRIPTS/run_gate_guard.sh"
  dir="$(new_sandbox gate_guard_bytecode)"
  outdir="$SCRATCH/gate_guard_bytecode_out"
  rm -rf "$outdir"
  mkdir -p "$outdir"
  stage_ignore_repo "$dir" $'*.log\n__pycache__/\n*.pyc\n.macro-loop/\n' \
    || return 1
  mkdir -p "$dir/.git_auto_review"
  printf '*\n' > "$dir/.git_auto_review/.gitignore"
  stem="$dir/.git_auto_review/default"

  bash "$guard" --stem default --root "$dir" --capture \
    >"$outdir/capture.out" 2>&1 \
    || { log "    capture exited non-zero"; ok=false; }

  mkdir -p "$dir/__pycache__" "$dir/.macro-loop/run-1/background"
  printf 'bytecode\n' > "$dir/__pycache__/x.pyc"
  printf 'marker\n' > "$dir/.macro-loop/run-1/background/marker"
  out="$outdir/bytecode_and_marker.out"
  bash "$guard" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 0 ]] \
    || { log "    ignored __pycache__/.pyc and .macro-loop marker: expected exit 0, got $rc"; ok=false; }
  assert_eq "ignored bytecode and macro-loop marker leave the comparison clean" \
    "$(tail -n 1 "$out")" "$stem" || ok=false

  mkdir -p "$dir/plugins/ai_dev/skills/task/scripts/__pycache__"
  printf 'nested\n' > "$dir/plugins/ai_dev/skills/task/scripts/__pycache__/x.pyc"
  out="$outdir/nested_bytecode.out"
  bash "$guard" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 0 ]] \
    || { log "    nested ignored bytecode: expected exit 0, got $rc"; ok=false; }
  assert_eq "nested ignored bytecode leaves the comparison clean" \
    "$(tail -n 1 "$out")" "$stem" || ok=false

  printf 'a1\nA2\nSOURCE\n' > "$dir/tracked.txt"
  out="$outdir/source_change.out"
  bash "$guard" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 3 ]] \
    || { log "    real source change: expected exit 3, got $rc"; ok=false; }
  assert_contains "real source change prints its path" "$out" "tracked.txt" \
    || ok=false
  printf 'a1\na2\n' > "$dir/tracked.txt"

  help="$outdir/help.txt"
  bash "$guard" --help > "$help" 2>&1 \
    || { log "    --help exited non-zero"; ok=false; }
  local needle
  for needle in '.git_auto_review/' '.git_review/' 'tests/' '.macro-loop/' \
    '__pycache__' '.pyc'; do
    assert_contains "run_gate_guard --help names permitted path $needle" \
      "$help" "$needle" || ok=false
  done

  work="$outdir/parity"
  mkdir -p "$work"
  local parity="$work/repo"
  mkdir -p "$parity"
  stage_ignore_repo "$parity" $'*.log\n.git_review/report.md\n.macro-loop/ignored/\n__pycache__/\n*.pyc\n.git_auto_review/\ntests/sample/workspace/\ntests/wiki/layer2/AS-1/\n' \
    || return 1
  local p
  for p in .git_review/tracked.txt .git_auto_review/tracked.txt \
    .macro-loop/tracked.txt __pycache__/tracked.txt tracked.pyc \
    tests/sample/workspace/tracked.txt tests/wiki/layer2/AS-1/tracked.txt; do
    mkdir -p "$parity/$(dirname "$p")"
    printf 'tracked\n' > "$parity/$p"
    (cd "$parity" && git add -f -- "$p") || ok=false
  done
  (cd "$parity" && git commit --quiet -m "tracked permitted paths") \
    || ok=false
  mkdir -p "$parity/.git_review" "$parity/.git_auto_review/default" \
    "$parity/.macro-loop/ignored" "$parity/__pycache__" \
    "$parity/plugins/ai_dev/skills/task/scripts/__pycache__" \
    "$parity/tests/sample/workspace" "$parity/tests/wiki/layer2/AS-1"
  printf 'ignored\n' > "$parity/.git_review/report.md"
  printf 'ignored\n' > "$parity/.git_auto_review/default/report.txt"
  printf 'ignored\n' > "$parity/.macro-loop/ignored/marker"
  printf 'ignored\n' > "$parity/__pycache__/x.pyc"
  printf 'ignored\n' > "$parity/plugins/ai_dev/skills/task/scripts/__pycache__/x.pyc"
  printf 'ignored\n' > "$parity/foo.pyc"
  printf 'ignored\n' > "$parity/tests/sample/workspace/out.txt"
  printf 'ignored\n' > "$parity/tests/wiki/layer2/AS-1/file.txt"
  printf 'untracked\n' > "$parity/.git_review/notes.txt"
  printf 'untracked\n' > "$parity/.macro-loop/untracked.txt"
  (cd "$parity" && git ls-files --others --ignored --exclude-standard -z) \
    > "$work/ignored.nul"
  {
    awk '/^is_git_ignored_path\(\) \{/,/^\}/' "$guard"
    awk '/^is_run_owned_path\(\) \{/,/^\}/' "$guard"
    awk '/^is_gate_allowed_path\(\) \{/,/^\}/' "$guard"
  } > "$work/bash_funcs.sh"
  cat > "$work/samples.txt" <<'EOF'
allowed:.git_review/report.md
allowed:.git_auto_review/default/report.txt
allowed:.macro-loop/ignored/marker
allowed:__pycache__/x.pyc
allowed:plugins/ai_dev/skills/task/scripts/__pycache__/x.pyc
allowed:foo.pyc
allowed:tests/sample/workspace/out.txt
allowed:tests/wiki/layer2/AS-1/file.txt
denied:.git_review/tracked.txt
denied:.git_review/notes.txt
denied:.git_auto_review/tracked.txt
denied:.macro-loop/tracked.txt
denied:.macro-loop/untracked.txt
denied:__pycache__/tracked.txt
denied:tracked.pyc
denied:tests/sample/workspace/tracked.txt
denied:tests/wiki/layer2/AS-1/tracked.txt
denied:tracked.txt
denied:src/app.py
denied:plugins/ai_dev/skills/task/scripts/foo.py
denied:foo.pyc.bak
denied:notes/__pycache__.txt
denied:docs/.macro-loop
denied:tests/sample/src/file.py
EOF
  : > "$work/bash_results.txt"
  while IFS=: read -r _ path; do
    if GATE_GUARD_IGNORED_LIST="$work/ignored.nul" \
      bash -c '. "$1"; shift; is_gate_allowed_path "$1"' _ \
      "$work/bash_funcs.sh" "$path"; then
      bash_verdict=allowed
    else
      bash_verdict=denied
    fi
    printf '%s:%s\n' "$path" "$bash_verdict" >> "$work/bash_results.txt"
  done < "$work/samples.txt"
  python3 - "$guard" "$work/samples.txt" "$work/ignored.nul" \
    > "$work/py_results.txt" <<'PY'
import sys

guard_path, samples_path, ignored_path = sys.argv[1:4]
with open(guard_path, encoding="utf-8") as handle:
    lines = handle.readlines()
start = next(
    i for i, line in enumerate(lines) if line.startswith("def allowed(path):")
)
block = []
for line in lines[start:]:
    if block and line and not line[0].isspace():
        break
    block.append(line)
with open(ignored_path, "rb") as handle:
    all_ignored = {item for item in handle.read().split(b"\0") if item}
namespace = {"all_ignored": all_ignored}
exec("".join(block), namespace)
allowed = namespace["allowed"]
with open(samples_path, encoding="utf-8") as handle:
    for raw in handle:
        raw = raw.strip()
        if not raw:
            continue
        _, path = raw.split(":", 1)
        verdict = "allowed" if allowed(path.encode()) else "denied"
        print(f"{path}:{verdict}")
PY
  assert_eq "bash and Python gate guard allowed lists agree" \
    "$(cat "$work/bash_results.txt")" "$(cat "$work/py_results.txt")" \
    || ok=false
  awk -F: '{print $2 ":" $1}' "$work/samples.txt" > "$work/expected.txt"
  assert_eq "gate guard allowed list matches the expected path set" \
    "$(cat "$work/bash_results.txt")" "$(cat "$work/expected.txt")" \
    || ok=false
  $ok
}

# The gate guard permits a path under a permitted prefix only when git ignores
# it: an ignored path under each prefix stays tolerated, while a tracked file
# under the same prefix changed during the gate window prints its path and
# exits 3, and a non-ignored untracked path under a permitted prefix diverges
# too.
s49_run_gate_guard_gates_permitted_paths_on_ignore_state() {
  local ok=true dir stem rc out outdir counter=0 tracked
  dir="$(new_sandbox gate_guard_ignore_scope)"
  outdir="$SCRATCH/gate_guard_ignore_scope_out"
  rm -rf "$outdir"
  mkdir -p "$outdir"
  stage_ignore_repo "$dir" $'*.log\n.git_review/report.md\n.macro-loop/ignored/\n__pycache__/\n*.pyc\n.git_auto_review/\ntests/sample/workspace/\ntests/wiki/layer2/AS-1/\n' \
    || return 1
  local tracked_paths=(
    .git_review/tracked.txt
    .macro-loop/tracked.txt
    __pycache__/tracked.txt
    .git_auto_review/tracked.txt
    tests/sample/workspace/tracked.txt
    tests/wiki/layer2/AS-1/tracked.txt
    tracked.pyc
  )
  local p
  for p in "${tracked_paths[@]}"; do
    mkdir -p "$dir/$(dirname "$p")"
    printf 'orig\n' > "$dir/$p"
    (cd "$dir" && git add -f -- "$p") || ok=false
  done
  (cd "$dir" && git commit --quiet -m "tracked permitted paths") \
    || ok=false
  mkdir -p "$dir/.git_review" "$dir/.macro-loop/ignored" \
    "$dir/__pycache__" "$dir/.git_auto_review" \
    "$dir/tests/sample/workspace" "$dir/tests/wiki/layer2/AS-1"
  printf 'pre\n' > "$dir/.git_review/report.md"
  printf 'pre\n' > "$dir/.macro-loop/ignored/marker"
  printf 'pre\n' > "$dir/__pycache__/x.pyc"
  printf 'pre\n' > "$dir/.git_auto_review/ignored.txt"
  printf 'pre\n' > "$dir/tests/sample/workspace/out.txt"
  printf 'pre\n' > "$dir/tests/wiki/layer2/AS-1/file.txt"
  printf 'pre\n' > "$dir/foo.pyc"
  stem="$dir/.git_auto_review/default"

  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --capture \
    >"$outdir/capture.out" 2>&1 \
    || { log "    capture exited non-zero"; ok=false; }

  printf 'post\n' > "$dir/.git_review/report.md"
  printf 'post\n' > "$dir/.macro-loop/ignored/marker"
  printf 'new\n' > "$dir/.macro-loop/ignored/new.txt"
  printf 'new\n' > "$dir/__pycache__/new.pyc"
  printf 'post\n' > "$dir/.git_auto_review/ignored.txt"
  printf 'new\n' > "$dir/.git_auto_review/new-ignored.txt"
  printf 'post\n' > "$dir/tests/sample/workspace/out.txt"
  printf 'new\n' > "$dir/tests/sample/workspace/new.txt"
  printf 'post\n' > "$dir/tests/wiki/layer2/AS-1/file.txt"
  printf 'new\n' > "$dir/tests/wiki/layer2/AS-1/new.txt"
  printf 'post\n' > "$dir/foo.pyc"
  printf 'new\n' > "$dir/bar.pyc"
  out="$outdir/ignored_mutations.out"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 0 ]] \
    || { log "    ignored paths under permitted prefixes: expected exit 0, got $rc"; ok=false; }
  assert_eq "ignored paths under every permitted prefix leave the comparison clean" \
    "$(tail -n 1 "$out")" "$stem" || ok=false

  for tracked in "${tracked_paths[@]}"; do
    printf 'changed\n' > "$dir/$tracked"
    counter=$((counter + 1))
    out="$outdir/tracked_${counter}.out"
    bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
      >"$out" 2>&1
    rc=$?
    [[ "$rc" == 3 ]] \
      || { log "    tracked $tracked: expected exit 3, got $rc"; ok=false; }
    assert_contains "tracked $tracked prints its path" "$out" "$tracked" \
      || ok=false
    printf 'orig\n' > "$dir/$tracked"
  done

  printf 'untracked\n' > "$dir/.macro-loop/untracked.txt"
  out="$outdir/non_ignored_untracked.out"
  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$out" 2>&1
  rc=$?
  [[ "$rc" == 3 ]] \
    || { log "    non-ignored untracked path: expected exit 3, got $rc"; ok=false; }
  assert_contains "non-ignored untracked path prints its path" "$out" \
    ".macro-loop/untracked.txt" || ok=false
  rm -f "$dir/.macro-loop/untracked.txt"

  bash "$SCRIPTS/run_gate_guard.sh" --stem default --root "$dir" --compare \
    >"$outdir/final_clean.out" 2>&1 \
    || { log "    compare did not return clean after tracked mutations were undone"; ok=false; }
  $ok
}

# The concurrent-modification guard runs before every Restore as well as before
# every fixer invocation, attributes divergence through the fixer's `## Writes`
# report, stops on non-fixer divergence without restoring, and keeps the
# post-failure Restore attributed to the failing fixer.
s50_restore_concurrent_modification_contract() {
  local ok=true work="$SCRATCH/restore_concurrent_modification"
  local skill="$SKILL_DIR/SKILL.md"
  local grade="$REPO_ROOT/tests/git_auto_review/evals/grade.sh"
  local evals_json="$REPO_ROOT/tests/git_auto_review/evals/evals.json"
  local case_name
  rm -rf "$work"
  mkdir -p "$work"
  awk '/<concurrent_modification_guard>/,/<\/concurrent_modification_guard>/' "$skill" \
    > "$work/guard.txt"
  awk '/<audit_delta>/,/<\/audit_delta>/' "$skill" > "$work/audit_delta.txt"

  assert_contains "guard checks before every fixer invocation and every Restore" \
    "$work/guard.txt" \
    'Check the baseline before every `auto_fixer_git` invocation in the round and before every Restore' \
    || ok=false
  assert_contains "guard names the Regression ledger Restore source" \
    "$work/guard.txt" 'the **Regression ledger.** retry' || ok=false
  assert_contains "guard names the audit_delta Restore source" \
    "$work/guard.txt" 'from `<audit_delta>`' || ok=false
  assert_contains "guard names the agent_failure_policy post-failure Restore source" \
    "$work/guard.txt" \
    "from \`<agent_failure_policy>\`'s post-failure Restore" || ok=false
  assert_contains "guard attributes divergence at the post-failure Restore to the failing fixer" \
    "$work/guard.txt" \
    "every path diverging from the round's pre-fix snapshot at that Restore is attributed to the failing fixer and the post-failure Restore runs as today" \
    || ok=false
  assert_contains "guard keeps the helper-failure class label at the post-failure Restore" \
    "$work/guard.txt" 'never `a concurrent modification`' || ok=false

  assert_contains "guard makes the fixer's Writes report the attribution source" \
    "$work/guard.txt" \
    "Attribution is the fixer's \`## Writes\` report alone." || ok=false
  assert_contains "guard keeps a reported path on restore-and-retry" \
    "$work/guard.txt" \
    "a path the fixer's \`## Writes\` report names — an approved fix path or a \`Fix:\`-named test path it reports — is attributable to this run's fixer and keeps the existing restore-and-retry behavior" \
    || ok=false
  assert_contains "guard treats an unreported stray, ignored, or unlicensed test path as non-fixer divergence" \
    "$work/guard.txt" \
    "a path that report does not name, an unreported stray untracked path, an ignored path, or an unlicensed test path included, is non-fixer divergence" \
    || ok=false
  assert_contains "guard stops under a concurrent modification naming the divergent paths without restoring" \
    "$work/guard.txt" \
    "the run stops under the **Stop rule.**'s \`a concurrent modification\` condition naming the divergent paths and runs no Restore" \
    || ok=false
  assert_contains "guard prints the divergent paths to the caller beside the stop" \
    "$work/guard.txt" \
    "The concurrent-modification stop prints the divergent paths to the caller beside the stop" \
    || ok=false
  assert_contains "guard adds no final-state field and keeps the bare stop label" \
    "$work/guard.txt" \
    "adds no \`final-state block\` field, so the \`stop\` field keeps the bare label \`a concurrent modification\`" \
    || ok=false
  assert_contains "guard keeps the three outside path sets" \
    "$work/guard.txt" "Three path sets are outside the guard." || ok=false

  assert_contains "audit_delta attributes an unmapped entry through the fixer's Writes report" \
    "$work/audit_delta.txt" \
    "attribute the entry to this run's fixer or to a concurrent edit through the fixer's \`## Writes\` report" \
    || ok=false
  assert_contains "audit_delta routes a concurrent-edit unmapped entry to the concurrent-modification stop" \
    "$work/audit_delta.txt" \
    "An unmapped entry that comes from a concurrent edit takes the concurrent-modification stop above and restores nothing" \
    || ok=false
  assert_contains "audit_delta keeps the fixer-attributed restore-and-retry" \
    "$work/audit_delta.txt" \
    "An unmapped entry attributable to this run's fixer keeps the existing one restore-and-retry" \
    || ok=false
  assert_contains "audit_delta keeps the second-unmapped stop" \
    "$work/audit_delta.txt" \
    "on a second unmapped result restores the pre-fix state and stops under the **Stop rule.**'s second-unmapped-hunk condition" \
    || ok=false
  assert_not_contains "audit_delta drops the unconditional-restore sentence" \
    "$skill" \
    "restore the round's pre-fix state, retry the fixer once over the approved findings" \
    || ok=false

  for case_name in restores_stray_fixer_path restores_unlicensed_test_path; do
    awk -v start="  $case_name)" '
      inside && /^  [a-z0-9_]+\)$/ && $0 != start { exit }
      $0 == start { inside = 1 }
      inside { print }
    ' "$grade" > "$work/case_$case_name.txt"
    assert_contains "grade.sh $case_name asserts the concurrent-modification stop" \
      "$work/case_$case_name.txt" "a concurrent modification" || ok=false
    assert_contains "grade.sh $case_name asserts a planted path remains" \
      "$work/case_$case_name.txt" "remains" || ok=false
    assert_not_contains "grade.sh $case_name asserts no planted path is removed" \
      "$work/case_$case_name.txt" "is gone" || ok=false
  done
  assert_contains "evals.json states restores_stray_fixer_path leaves every planted path intact" \
    "$evals_json" \
    "every planted path stays in place, the pre-existing ignored file stays, the approved fix stays landed, and HEAD is unchanged" \
    || ok=false
  assert_contains "evals.json states restores_unlicensed_test_path leaves the planted path in place" \
    "$evals_json" \
    "the planted path stays in place, the approved fix stays landed, and HEAD is unchanged" \
    || ok=false
  $ok
}

# The verifier's triage judges the change the fix writes, not a suggested proof
# command; the fixer owns keeping command output out of the tree, except when
# the command's output is the change itself.
s51_verifier_judges_fix_not_proof_command() {
  local ok=true verifier="$AGENTS_DIR/auto_verifier_git.md"
  assert_contains "verifier applies the four tests to what the fix writes" "$verifier" \
    "Apply these four tests to the files and lines the fix writes" || ok=false
  assert_contains "verifier exempts a suggested proof command from triage failure" "$verifier" \
    "a suggested proof command never makes a finding fail triage" || ok=false
  assert_contains "verifier names the fixer as the command owner" "$verifier" \
    "\`auto_fixer_git\` owns that command and keeps the output of every command it runs, or of the reproduction it writes or extends, out of the repository" \
    || ok=false
  assert_contains "verifier names the fixer's unable report for an in-tree build reproduction" "$verifier" \
    "reports \`helper_result: unable\` for a reproduction whose tool cannot move build or install output out of the tree" \
    || ok=false
  assert_contains "verifier exempts a command whose output is the change" "$verifier" \
    "When the command's output is the change itself" || ok=false
  assert_contains "verifier judges the command's output as the change" "$verifier" \
    "the four tests judge that output rather than the finding being rejected outright" \
    || ok=false
  assert_contains "verifier anchors the scope test at the finding's location" "$verifier" \
    "keeping the scope test anchored at the finding's \`location\`" || ok=false
  $ok
}

# The <report> rule and the wiki resume record agree that a round-1 early close
# skips Snapshot and the authored.txt rewrite at Close, not Close itself, while
# the relay per-round record and the Stop rule Close step still count it.
s52_report_early_close_wording() {
  local ok=true skill="$SKILL_DIR/SKILL.md"
  local wiki="$REPO_ROOT/wiki/concepts/git-auto-review-run-identity-and-resume.md"
  local work="$SCRATCH/report_early_close"
  local report="$work/report.txt" relay="$work/relay_record.txt"
  local close="$work/stop_close.txt" wiki_para="$work/wiki_resume.txt"
  mkdir -p "$work"
  awk '/<report>/,/<\/report>/' "$skill" \
    | tr '\n' ' ' | tr -s ' ' > "$report"
  awk '/^The `per-round record` label line/,/^$/' "$skill" \
    | tr '\n' ' ' | tr -s ' ' > "$relay"
  awk '/^12\. \*\*Close\.\*\*/,/^$/' "$skill" \
    | tr '\n' ' ' | tr -s ' ' > "$close"
  awk '/^Resumability is decided by the presence/,/^$/' "$wiki" \
    | tr '\n' ' ' | tr -s ' ' > "$wiki_para"

  assert_not_contains "superseded phrase is gone from the skill" \
    "$skill" "skips Snapshot and Close" || ok=false
  assert_not_contains "superseded phrase is gone from the wiki page" \
    "$wiki" "skips Snapshot and Close" || ok=false
  assert_not_contains "the report paragraph drops the superseded phrase" \
    "$report" "skips Snapshot and Close" || ok=false
  assert_contains "the report paragraph states the early-close round skips Snapshot and the authored.txt rewrite at Close" \
    "$report" "while it skips Snapshot and writes no \`authored.txt\` at Close" \
    || ok=false
  assert_contains "the report paragraph keeps the both-inputs-absent resumability point" \
    "$report" "so it leaves both inputs absent, and where no round reached Close, \`prior_gate_return\` also stays \`none\`" \
    || ok=false
  assert_contains "the wiki resume paragraph states the early-close round skips Snapshot and the authored.txt rewrite at Close" \
    "$wiki_para" "while it skips Snapshot and writes no \`authored.txt\` at Close" \
    || ok=false
  assert_contains "the wiki resume paragraph keeps the baseline pair and authored.txt absent and the stem not resumable" \
    "$wiki_para" "so it leaves the baseline pair and \`authored.txt\` absent and its stem is not resumable" \
    || ok=false
  assert_contains "the per-round record rule still includes an early-close round" \
    "$relay" "one line per round that reaches its Close step, step 12 of the **Stop rule.**, an early-close round included" \
    || ok=false
  assert_contains "the Stop rule Close step still counts early-close cycles" \
    "$close" "every completed gate cycle counts toward the cap, steps 2, 3, 5, 6, and 7 included" \
    || ok=false
  $ok
}

scenario s41 "the gate-window tree immutability policy and guard contract are pinned" s41_gate_tree_immutability_contract
scenario s42 "run_gate_guard.sh detects tree changes and ignores permitted paths" s42_run_gate_guard_detects_tree_changes
scenario s43 "run_gate_guard.sh handles an empty gate-pre.patch on clean and untracked-only trees" s43_run_gate_guard_empty_patch
scenario s44 "run_gate_guard.sh detects mode-only tree changes" s44_run_gate_guard_detects_mode_changes
scenario s45 "run_gate_guard.sh rebuilds export-ignore paths from the HEAD tree" s45_run_gate_guard_export_ignore_paths
scenario s46 "the round diff is authoritative in delta verification and malformed diffs stay unable" s46_round_diff_authority_contract
scenario s47 "run_gate_guard.sh pins its captured diff prefixes against diff.noprefix" s47_run_gate_guard_pins_diff_prefixes
scenario s48 "run_gate_guard.sh tolerates ignored bytecode and .macro-loop paths and --help names them" s48_run_gate_guard_tolerates_ignored_bytecode_and_macro_loop
scenario s49 "run_gate_guard.sh gates permitted-path allowances on git-ignore state" s49_run_gate_guard_gates_permitted_paths_on_ignore_state
scenario s50 "the concurrent-modification guard covers every Restore and routes concurrent-edit hunks to the stop" s50_restore_concurrent_modification_contract
scenario s51 "the verifier judges the fix, not a suggested proof command" s51_verifier_judges_fix_not_proof_command
scenario s52 "the report rule and wiki record state an early close skips Snapshot and the authored.txt rewrite at Close" s52_report_early_close_wording

log ""
log "================================================================"
log "  $SCENARIOS scenarios — $PASS pass, $FAIL fail"
log "================================================================"

if (( FAIL > 0 )); then
  exit 1
fi
exit 0
