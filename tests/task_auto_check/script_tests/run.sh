#!/usr/bin/env bash
# Deterministic packaging/content checks for task_auto_check.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"

SKILL="$REPO_ROOT/plugins/ai_dev/skills/task_auto_check/SKILL.md"
AGENTS_DIR="$REPO_ROOT/plugins/ai_dev/agents"
PXML="$REPO_ROOT/plugins/ai_dev/skills/ai_instruction_formatting/scripts/lint_pseudo_xml.py"
RESULTS="$SCRIPT_DIR/../results/script_tests.log"

PASS=0
FAIL=0
FAILED_IDS=()

mkdir -p "$(dirname "$RESULTS")"
: > "$RESULTS"

log() { printf '%s\n' "$*" | tee -a "$RESULTS" >&2; }

scenario() {
  local id=$1 desc=$2 body=$3
  log ""
  log "=== $id  $desc ==="
  "$body"
  local rc=$?
  if [[ $rc -eq 0 ]]; then
    PASS=$((PASS + 1))
    log "  PASS"
  else
    FAIL=$((FAIL + 1))
    FAILED_IDS+=("$id")
    log "  FAIL"
  fi
}

assert_file() {
  local label=$1 path=$2
  if [[ -f "$path" ]]; then return 0; fi
  log "    missing file: $label -> $path"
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

assert_not_contains_re() {
  local label=$1 file=$2 pattern=$3
  if ! grep -Eq -- "$pattern" "$file"; then return 0; fi
  log "    unwanted pattern: $label"
  log "      file: $file"
  log "      pattern: $pattern"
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

assert_only_model_inherit() {
  local label=$1 file=$2
  if ! grep -Eq '^model:' "$file"; then
    log "    missing model line: $label"
    return 1
  fi
  if grep -E '^model:' "$file" | grep -Fvq 'model: inherit'; then
    log "    non-inherit model line: $label"
    grep -E '^model:' "$file" | tee -a "$RESULTS" >&2
    return 1
  fi
  return 0
}

assert_jq_eq() {
  local label=$1 file=$2 expr=$3 expected=$4 actual
  actual="$(jq -r "$expr" "$file" 2>/dev/null)" || {
    log "    jq failed: $label"
    return 1
  }
  if [[ "$actual" == "$expected" ]]; then return 0; fi
  log "    jq mismatch: $label"
  log "      expected: $expected"
  log "      actual:   $actual"
  return 1
}

s1_files_and_frontmatter() {
  local ok=true agent
  assert_file "task_auto_check skill" "$SKILL" || ok=false
  assert_file "auto_drift_task agent" "$AGENTS_DIR/auto_drift_task.md" || ok=false
  assert_contains "auto_drift_task name" "$AGENTS_DIR/auto_drift_task.md" "name: auto_drift_task" || ok=false
  assert_contains_re "auto_drift_task semver version" "$AGENTS_DIR/auto_drift_task.md" '^version: [0-9]+\.[0-9]+\.[0-9]+$' || ok=false
  assert_contains "auto_drift_task model inherits" "$AGENTS_DIR/auto_drift_task.md" "model: inherit" || ok=false
  for agent in auto_dryrun_task auto_gate_task auto_reviewer_task auto_verifier_task; do
    local path="$AGENTS_DIR/$agent.md"
    assert_file "$agent agent" "$path" || ok=false
    assert_contains "$agent name" "$path" "name: $agent" || ok=false
    assert_contains_re "$agent semver version" "$path" '^version: [0-9]+\.[0-9]+\.[0-9]+$' || ok=false
    assert_contains "$agent model inherits" "$path" "model: inherit" || ok=false
  done
  assert_contains "auto_drift_task H1" "$AGENTS_DIR/auto_drift_task.md" "# Auto Drift Task" || ok=false
  assert_contains "auto_dryrun_task H1" "$AGENTS_DIR/auto_dryrun_task.md" "# Auto Dryrun Task" || ok=false
  assert_contains "auto_gate_task H1" "$AGENTS_DIR/auto_gate_task.md" "# Auto Gate Task" || ok=false
  assert_contains "auto_reviewer_task H1" "$AGENTS_DIR/auto_reviewer_task.md" "# Auto Reviewer Task" || ok=false
  assert_contains "auto_verifier_task H1" "$AGENTS_DIR/auto_verifier_task.md" "# Auto Verifier Task" || ok=false
  assert_contains "skill name" "$SKILL" "name: task_auto_check" || ok=false
  assert_contains_re "skill semver version" "$SKILL" '^version: [0-9]+\.[0-9]+\.[0-9]+$' || ok=false
  $ok
}

s2_gate_is_task_check() {
  local ok=true
  assert_contains "gate uses task_check verbatim" "$SKILL" "Use \`task_check\` verbatim as the gate." || ok=false
  assert_contains "base readiness checklist cited" "$SKILL" "<readiness_checklist>" || ok=false
  assert_contains "status writer enum keeps task_check as the only writer of a gate stamp" "$AGENTS_DIR/auto_gate_task.md" "status writer: <task_check|none>" || ok=false
  assert_contains "shaper read-side mode withholds the stamp" "$AGENTS_DIR/auto_gate_task.md" "withhold the stamp" || ok=false
  assert_contains "no second readiness bar" "$AGENTS_DIR/auto_gate_task.md" "do not define a second readiness bar" || ok=false
  assert_contains "task_check remains read-only body gate" "$REPO_ROOT/plugins/ai_dev/skills/task_check/SKILL.md" "it moves no file and changes no body content or other frontmatter" || ok=false
  assert_not_contains_re "task_check has no drift or git-history step" "$REPO_ROOT/plugins/ai_dev/skills/task_check/SKILL.md" "auto_drift_task|git log|--follow|committed-intent|git-history|git history" || ok=false
  assert_not_contains_re "auto_gate_task has no drift check" "$AGENTS_DIR/auto_gate_task.md" "auto_drift_task|git log|--follow|committed-intent" || ok=false
  $ok
}

s3_reviewer_and_verifier_boundaries() {
  local ok=true
  assert_contains "reviewer cites compact rule" "$SKILL" "Compact only to the implementable floor" || ok=false
  assert_contains "reviewer cites state-once rule" "$SKILL" "State once" || ok=false
  assert_contains "reviewer cites acceptance contract" "$SKILL" "Acceptance** contract" || ok=false
  assert_contains "reviewer cites rewrite rule" "$SKILL" "Rewrite in place, don't append" || ok=false
  assert_contains "reviewer does not write files" "$AGENTS_DIR/auto_reviewer_task.md" "Do not write files" || ok=false
  assert_contains "verifier rejects by default" "$AGENTS_DIR/auto_verifier_task.md" "Reject by default." || ok=false
  assert_contains "fidelity check" "$AGENTS_DIR/auto_verifier_task.md" "dedicated fidelity check" || ok=false
  assert_contains "verifier preserves human-input boundaries" "$AGENTS_DIR/auto_verifier_task.md" "Preserve explicit human-input boundaries." || ok=false
  $ok
}

s4_loop_controls_and_boundaries() {
  local ok=true
  assert_contains "default hard cap 8" "$SKILL" "Use a hard cap of 8 rounds" || ok=false
  assert_contains "cap override" "$SKILL" "positive integer override" || ok=false
  assert_contains "scope/focus/complexity split boundary" "$SKILL" "scope-sizing, focus, or complexity defects" || ok=false
  assert_contains "split routed not applied" "$AGENTS_DIR/auto_verifier_task.md" "For \`task_auto_check\`, keep structural split proposals as human-routed summaries" || ok=false
  assert_contains "no agreement counting in skill" "$SKILL" "never count agreement, votes, consensus, or majority" || ok=false
  assert_contains "no agreement counting in reviewer" "$AGENTS_DIR/auto_reviewer_task.md" "Use no agreement, voting, confidence tally, or majority language." || ok=false
  assert_contains "foreign stance off by default" "$SKILL" "The default is single-model operation with no foreign-model stance." || ok=false
  assert_only_model_inherit "no pinned agent model" "$AGENTS_DIR/auto_gate_task.md" || ok=false
  assert_only_model_inherit "no pinned drift model" "$AGENTS_DIR/auto_drift_task.md" || ok=false
  assert_only_model_inherit "no pinned dryrun model" "$AGENTS_DIR/auto_dryrun_task.md" || ok=false
  assert_only_model_inherit "no pinned reviewer model" "$AGENTS_DIR/auto_reviewer_task.md" || ok=false
  assert_only_model_inherit "no pinned verifier model" "$AGENTS_DIR/auto_verifier_task.md" || ok=false
  $ok
}

s5_family_rosters() {
  local ok=true file
  for file in \
    "$REPO_ROOT/plugins/ai_dev/skills/task/SKILL.md" \
    "$REPO_ROOT/plugins/ai_dev/skills/task_create/SKILL.md" \
    "$REPO_ROOT/plugins/ai_dev/skills/task_check/SKILL.md" \
    "$REPO_ROOT/plugins/ai_dev/skills/task_select/SKILL.md" \
    "$REPO_ROOT/plugins/ai_dev/skills/task_implement/SKILL.md" \
    "$REPO_ROOT/plugins/ai_dev/skills/task_audit/SKILL.md" \
    "$REPO_ROOT/plugins/ai_dev/skills/task_finish/SKILL.md" \
    "$REPO_ROOT/plugins/ai_dev/skills/task_fix/SKILL.md"; do
    assert_contains "family roster includes task_auto_check in ${file#"$REPO_ROOT"/}" "$file" "task_auto_check\`: autonomously repair one task until \`task_check\` reports ready" || ok=false
  done
  $ok
}

s6_docs_and_metadata_registered() {
  local ok=true canon
  canon="$(jq -r '.version' "$REPO_ROOT/plugins/ai_dev/.claude-plugin/plugin.json" 2>/dev/null)"
  if [[ ! "$canon" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    log "    claude plugin version is not semver: '$canon'"
    ok=false
  fi
  assert_jq_eq "codex plugin version lockstep" "$REPO_ROOT/plugins/ai_dev/.codex-plugin/plugin.json" '.version' "$canon" || ok=false
  assert_jq_eq "codex marketplace version lockstep" "$REPO_ROOT/.agents/plugins/marketplace.json" '.plugins[] | select(.name=="ai_dev") | .version' "$canon" || ok=false
  assert_jq_eq "claude marketplace version lockstep" "$REPO_ROOT/.claude-plugin/marketplace.json" '.plugins[] | select(.name=="ai_dev") | .version' "$canon" || ok=false
  assert_contains "plugin README skill" "$REPO_ROOT/plugins/ai_dev/README.md" "**task_auto_check**" || ok=false
  assert_contains "plugin README drift agent" "$REPO_ROOT/plugins/ai_dev/README.md" "**auto_drift_task**" || ok=false
  assert_contains "plugin README dryrun agent" "$REPO_ROOT/plugins/ai_dev/README.md" "**auto_dryrun_task**" || ok=false
  assert_contains "plugin README gate agent" "$REPO_ROOT/plugins/ai_dev/README.md" "**auto_gate_task**" || ok=false
  assert_contains "root README skill" "$REPO_ROOT/README.md" "task_auto_check/" || ok=false
  assert_contains "root README drift agent" "$REPO_ROOT/README.md" "auto_drift_task.md" || ok=false
  assert_contains "root README dryrun agent" "$REPO_ROOT/README.md" "auto_dryrun_task.md" || ok=false
  assert_contains "root README agents" "$REPO_ROOT/README.md" "auto_verifier_task.md" || ok=false
  $ok
}

s7_pseudo_xml_lints() {
  python3 "$PXML" --quiet "$SKILL" "$AGENTS_DIR/auto_drift_task.md" \
    "$AGENTS_DIR/auto_dryrun_task.md" \
    "$AGENTS_DIR/auto_gate_task.md" \
    "$AGENTS_DIR/auto_reviewer_task.md" "$AGENTS_DIR/auto_verifier_task.md" \
    >>"$RESULTS" 2>&1
}

s8_mechanical_lint_finalization() {
  local ok=true base="$REPO_ROOT/plugins/ai_dev/skills/task/SKILL.md" fix="$REPO_ROOT/plugins/ai_dev/skills/task_fix/SKILL.md" count
  assert_contains "base owns authoritative lint fix set" "$base" "The **mechanically fixable lint finding set** is the authoritative type list" || ok=false
  count="$(grep -R "authoritative type list" "$REPO_ROOT/plugins/ai_dev/skills/task" "$REPO_ROOT/plugins/ai_dev/skills/task_auto_check" "$REPO_ROOT/plugins/ai_dev/skills/task_fix" | wc -l | tr -d ' ')"
  if [[ "$count" != "1" ]]; then
    log "    authoritative list appears $count times across task/task_auto_check/task_fix"
    ok=false
  fi
  assert_contains "description budget fix named" "$base" "**Description budget**" || ok=false
  assert_contains "broken local link fix named" "$base" "**Local markdown links**" || ok=false
  assert_contains "wikilink and footnote conversion named" "$base" "**Standard-markdown conversion**" || ok=false
  assert_contains "task_auto_check finalization tag" "$SKILL" "<finalize_mechanical_lint>" || ok=false
  assert_contains "immediate ready path routes the repeated-link round before finalize" "$SKILL" "When every citation survives, the \`ready\` stamp stands through the repeated-link repair round, which writes no status and calls no gate, and the run then proceeds to \`<finalize_mechanical_lint>\`." || ok=false
  assert_contains "a regroup keeps ready, so the round writes no status and no gate call follows it" "$SKILL" "the round writes no status, no gate call follows it, and the run proceeds from the round to \`<finalize_mechanical_lint>\`" || ok=false
  assert_not_contains_re "the regroup's checked write and re-gate are gone" "$SKILL" "writes .status: checked.|re-gate then runs|proceeds to the re-gate" || ok=false
  assert_not_contains_re "superseded ready-to-finalize wording is gone" "$SKILL" "as on any other .ready. verdict" || ok=false
  assert_contains "mechanical path skips reviewer verifier agents" "$SKILL" "do not spawn \`auto_reviewer_task\` or \`auto_verifier_task\` for mechanical lint findings" || ok=false
  assert_contains "mechanical path does not re-gate readiness" "$SKILL" "do not re-run \`task_check\` after applying them" || ok=false
  assert_contains "output reports mechanical fixes and surfaced findings" "$SKILL" "the base \`<lint>\` findings applied, the target-file findings surfaced-but-not-fixed" || ok=false
  assert_contains "task_fix cites base lint set" "$fix" "applying the base \`<lint>\` mechanically fixable finding set across the whole tree" || ok=false
  $ok
}

s9_intent_drift_boundary() {
  local ok=true drift="$AGENTS_DIR/auto_drift_task.md" check="$REPO_ROOT/plugins/ai_dev/skills/task_check/SKILL.md" gate="$AGENTS_DIR/auto_gate_task.md"
  local evidence_contract
  evidence_contract="$(mktemp)"
  assert_contains "drift agent follows renames" "$drift" "git log --follow" || ok=false
  assert_contains "drift agent last-commit baseline" "$drift" "last commit as the baseline" || ok=false
  assert_contains "drift agent rename-follow last-commit-only" "$drift" "git diff HEAD -M --name-status" || ok=false
  assert_contains "drift agent narrowing-as-clean" "$drift" "narrowing" || ok=false
  assert_contains "drift agent resolved open decisions clean" "$drift" "a decision the task records as resolved" || ok=false
  assert_contains "drift agent refinement-as-clean" "$drift" "refinement" || ok=false
  assert_contains "drift agent flags broadening only" "$drift" "broadens what the task is for" || ok=false
  assert_contains "drift agent added-item tie-breaker" "$drift" "an added named test or target inside an existing enumerated category is broadening unless the committed \`## Goal\` or body already covered that item" || ok=false
  assert_contains "drift agent refinement tests the committed body" "$drift" "a title widened to name deliverables the committed body already carries" || ok=false
  assert_contains "drift agent evidence bar quotes the committed passage either way" "$drift" "In the added-item scenario, every verdict, \`drift\` or \`clean\`, quotes in \`## Classification evidence\` the committed passage that does or does not cover the added item" || ok=false
  awk '/^## Classification evidence$/{flag=1} flag{print} /^## Human route$/{flag=0}' "$drift" > "$evidence_contract"
  assert_contains "drift agent clean evidence quotes the committed passage for an added item" "$evidence_contract" "quote the committed passage that does or does not cover the added item when the verdict resolves an added item" || ok=false
  rm -f "$evidence_contract"
  assert_contains "drift agent read-only" "$drift" "Edit no files, revert no content, move no task, and stamp no frontmatter." || ok=false
  assert_contains "drift agent low-confidence clean" "$drift" "low_confidence_clean" || ok=false
  assert_contains "task_auto_check resolves drift agent" "$SKILL" "auto_drift_task" || ok=false
  assert_contains "drift boundary tag exists" "$SKILL" "<intent_drift_boundary>" || ok=false
  assert_contains "drift invoked once at freeze" "$SKILL" "Invoke \`auto_drift_task\` once at freeze time, before the first \`<gate>\` call and any repair." || ok=false
  assert_contains "drift human intention message names the drifted field" "$SKILL" "Attention: this task's Title appears to have already drifted from its original intent." || ok=false
  assert_contains "drift human routes" "$SKILL" "human-routed through the same surfaced stuck channel" || ok=false
  assert_contains "drift never auto-repairs recovered origin" "$SKILL" "never auto-repairs toward the recovered original intent" || ok=false
  assert_contains "drift leaves body unchanged" "$SKILL" "leave the task body unchanged" || ok=false
  assert_contains "drift keeps frozen intent" "$SKILL" "keep \`<frozen_intent>\` intact" || ok=false
  assert_contains "clean drift result proceeds silently" "$SKILL" "proceed without surfacing the intention check" || ok=false
  assert_not_contains_re "task_check unchanged for drift" "$check" "auto_drift_task|committed-intent|git log|--follow" || ok=false
  assert_not_contains_re "auto_gate_task unchanged for drift" "$gate" "auto_drift_task|committed-intent|git log|--follow" || ok=false
  $ok
}

s10_failure_policy_and_rebaseline() {
  local ok=true gate="$AGENTS_DIR/auto_gate_task.md" drift="$AGENTS_DIR/auto_drift_task.md" reviewer="$AGENTS_DIR/auto_reviewer_task.md" verifier="$AGENTS_DIR/auto_verifier_task.md"
  assert_contains "failure policy tag exists" "$SKILL" "<agent_failure_policy>" || ok=false
  assert_contains "transient failures retry once" "$SKILL" "retry it once" || ok=false
  assert_contains "unassessable skips the retry as a completed verdict" "$SKILL" "skips the retry" || ok=false
  assert_contains "helper failure stops the run for the user" "$SKILL" "stop the run as a helper-failure stop" || ok=false
  assert_contains "user decides the degraded route" "$SKILL" "act only on their explicit choice" || ok=false
  assert_contains "no automatic recovery" "$SKILL" "no degraded alternative, retry loop, or recovery runs automatically" || ok=false
  assert_contains "alternatives presented never taken unprompted" "$SKILL" "A degraded alternative is presented, never taken unprompted" || ok=false
  assert_contains "headless stop is the final output" "$SKILL" "the error report ending in the question is the run's final output" || ok=false
  assert_contains "no helper result is improvised" "$SKILL" "never role-plays a missing dry-run, gate, drift, reviewer, or verifier result" || ok=false
  assert_contains "no-spawn harness stops before freeze" "$SKILL" "no agent-spawn mechanism" || ok=false
  assert_contains "no inline helper roles" "$SKILL" "instead of executing helper roles inline" || ok=false
  assert_contains "guard re-baselines after each gate verdict" "$SKILL" "rewrite \`baseline-task.txt\` with the post-gate content and adopt the post-gate content as the new baseline" || ok=false
  assert_contains "gate verdict carries unassessable" "$gate" "status: <ready|checked|unassessable>" || ok=false
  assert_contains "gate verdict carries stamp disposition" "$gate" "stamp: <written|intended-only|none>" || ok=false
  assert_contains "drift verdict carries unassessable" "$drift" "classification: <clean|drift|low_confidence_clean|unassessable>" || ok=false
  assert_contains "reviewer proposal carries unassessable" "$reviewer" "proposal_kind: <edit|split_summary|relocation_summary|coherence_repair_summary|no_proposal|unassessable>" || ok=false
  assert_contains "verifier decision carries unassessable" "$verifier" "decision: <rejected|human_routed|unassessable>" || ok=false
  assert_contains "verifier approved edits non-overlapping" "$verifier" "mutually non-overlapping" || ok=false
  assert_contains "skill human-routes majority-body removal" "$SKILL" "an edit group that removes most of the body" || ok=false
  assert_contains "verifier human-routes majority-body removal" "$verifier" "removes the majority of the task body" || ok=false
  assert_contains "reviewer receives frozen title" "$reviewer" "the frozen \`# Title\` and \`## Goal\`" || ok=false
  assert_contains "verifier fidelity uses frozen title" "$verifier" "judging a title-changing edit against the frozen \`# Title\`" || ok=false
  $ok
}

s11_repeated_link_repair_path() {
  local ok=true base="$REPO_ROOT/plugins/ai_dev/skills/task/SKILL.md" fix="$REPO_ROOT/plugins/ai_dev/skills/task_fix/SKILL.md"
  local reviewer="$AGENTS_DIR/auto_reviewer_task.md" verifier="$AGENTS_DIR/auto_verifier_task.md" shaper="$AGENTS_DIR/auto_shaper_task.md"
  assert_contains "base names the writing owners" "$base" "The writing owners apply the reorganization in their own edit round" || ok=false
  assert_contains "base names the reporting surfaces" "$base" "report the finding with the sections that link the target and leave the reorganization to the writing owners" || ok=false
  assert_not_contains_re "base drops the unnamed writing surface" "$base" "A (writing|read-only) surface (applies|reports)" || ok=false
  assert_not_contains_re "base drops the two-site decision test" "$base" "name a distinct role each time" || ok=false
  assert_contains "base owns the shared disposition line shape" "$base" "**Repeated-link disposition line.**" || ok=false
  assert_contains "Goal move needs background, not just a surviving deliverable" "$base" "does not license dropping an outcome or requirement only Goal carried" || ok=false
  assert_contains "the disposition set is closed at two" "$base" "A finding takes one of exactly two dispositions" || ok=false
  assert_contains "stripping link syntax resolves nothing outside one paragraph" "$base" "Outside that one-paragraph case, stripping link syntax from a passage whose material stayed reorganizes nothing and resolves nothing" || ok=false
  assert_contains "a repeat inside one paragraph resolves by plain-text naming" "$base" "A repeat inside one paragraph is already gathered, so the writing surface names the target again in plain text inside that paragraph" || ok=false
  assert_contains "the one-paragraph case reads regrouped" "$base" "It is \`regrouped\` when the reorganization clears the warn, the one-paragraph case included" || ok=false
  assert_contains "verifier approves the one-paragraph case" "$verifier" "approve the protocol's one-paragraph case, where an edit names the target again in plain text inside the one paragraph that already links it" || ok=false
  assert_contains "a link moves with its material" "$base" "Each link moves with the material it carried, and a pointer left behind names the target in plain text" || ok=false
  assert_contains "a Goal plus Acceptance pair surfaces rather than gathers" "$base" "neither section can absorb the other's copy, so surface the finding instead of gathering it" || ok=false
  assert_contains "plain-text naming is bounded to one paragraph" "$base" "never licenses stripping the link from another section" || ok=false
  assert_contains "freeze records the repeated-link findings" "$SKILL" "record its \`repeated-link\` findings, each with the sections that link the counted target" || ok=false
  assert_contains "plan_repairs maps findings to the Grouping advocate" "$SKILL" "Map each \`repeated-link\` finding \`<freeze>\` recorded to the Grouping advocate" || ok=false
  assert_contains "gate defines the repeated-link repair round" "$SKILL" "**Repeated-link repair round.**" || ok=false
  assert_contains "disposition filter rule is stated" "$SKILL" "**Repeated-link disposition filter.**" || ok=false
  assert_contains "report requires the shared shape" "$SKILL" "shared per-finding disposition line shape is mandatory on every dispositioning path" || ok=false
  assert_contains "verification standard admits the lint class" "$SKILL" "a lint-originated \`repeated-link\` finding \`<freeze>\` recorded" || ok=false
  assert_contains "reviewer carries the Grouping advocate" "$reviewer" "Grouping advocate cites the base \`<markdown_policy>\` grouping rule" || ok=false
  assert_contains "verifier approves four writer-executed kinds" "$verifier" "those four kinds and no others" || ok=false
  assert_not_contains_re "verifier drops the three-kind list" "$verifier" "those three kinds and no others" || ok=false
  assert_contains "shaper resolves five defect kinds" "$shaper" "Resolve these five defect kinds and no others" || ok=false
  assert_not_contains_re "shaper drops the four-kind list" "$shaper" "these four defect kinds" || ok=false
  assert_contains "shaper executes the regroup" "$shaper" "For a repeated-link regroup, apply the base \`task\` skill's **Repeated-link react protocol**" || ok=false
  assert_contains "task_fix applies the regroup inline" "$fix" "apply the meaning-preserving regroup from the base \`<lint>\` **Repeated-link react protocol**" || ok=false
  assert_not_contains_re "task_fix drops the human-owned escalated carve-out" "$fix" "human-owned on the escalated path as well, because deciding whether to gather" || ok=false
  $ok
}

s12_relay_grader_mutations() {
  python3 "$REPO_ROOT/tests/task_auto_check/script_tests/test_relay_checks.py"
}

s13_parallel_runner() {
  python3 "$REPO_ROOT/tests/task_auto_check/script_tests/test_parallel_runner.py"
}

s14_dryrun_round_wiring() {
  local ok=true gate="$AGENTS_DIR/auto_gate_task.md"
  dryrun_block_precedes_gate_block() {
    local d g
    d="$(grep -n '^<dry_run>$' "$SKILL" | head -1 | cut -d: -f1)"
    g="$(grep -n '^<gate>$' "$SKILL" | head -1 | cut -d: -f1)"
    [[ -n "$d" && -n "$g" && "$d" -lt "$g" ]]
  }
  assert_contains "dry run invokes auto_dryrun_task on the task as it stands" "$SKILL" "Invoke \`auto_dryrun_task\` through the dry-run path set in \`<relay>\`, on the task as it stands" || ok=false
  assert_contains "dry run failure routes through the failure policy" "$SKILL" "Treat a failed invocation or an \`unassessable\` return per \`<agent_failure_policy>\`. The round's gate call then receives that \`r<N>-dryrun.txt\`" || ok=false
  dryrun_block_precedes_gate_block || { log "    <dry_run> does not precede <gate>"; ok=false; }
  assert_contains "freeze continues to the dry run" "$SKILL" "continue to \`<dry_run>\` without surfacing an intention check" || ok=false
  assert_contains "iterate returns to the dry run" "$SKILL" "Return to \`<dry_run>\` until the loop stops" || ok=false
  assert_contains "ordinary round definition names the dry run" "$SKILL" "An ordinary repair round is one dry run, gate call, reviewer pass, verifier pass, edit application, and next loop decision." || ok=false
  assert_contains "special-round carve-out names the ordinary round's dry run" "$SKILL" "they name the \`r<M>-dryrun.txt\` from the ordinary round whose gate return is under citation check, or the one that produced the \`ready\` entering the repeated-link path, with no new dry run." || ok=false
  assert_not_contains_re "old round definition is gone" "$SKILL" "A round is one gate call, reviewer pass" || ok=false
  assert_contains "dry-run prompt names its four inputs" "$SKILL" "A dry-run prompt names the task path, the base \`task\` skill path, the project root, and \`frozen-intent.txt\`." || ok=false
  assert_contains "every gate prompt names the round's dry-run return" "$SKILL" "that round's \`r<N>-dryrun.txt\`" || ok=false
  assert_contains "gate agent admits the dry-run return" "$gate" "that round's \`r<N>-dryrun.txt\` as paths to read" || ok=false
  assert_contains "gate agent carries the dryrun evidence line" "$gate" "- dryrun: <implementable yes|no as the dry run returned it; then each finding dr<k> confirmed with its issue number, recorded as a note, or not confirmed with its reason | no findings | unreadable <path> | stale <path> | none supplied>" || ok=false
  assert_contains "gate agent grounds each dry-run finding" "$gate" "Ground each finding of a supplied dry-run return the way \`task_check\` grounds any issue" || ok=false
  assert_contains "gate requires a readable dry-run file for task_auto_check" "$gate" "A \`task_auto_check\` call requires that named \`r<N>-dryrun.txt\` to be readable" || ok=false
  assert_not_contains_re "gate drops the unqualified missing-files excuse" "$gate" "A call without these files runs unchanged\." || ok=false
  assert_contains "gate returns unassessable on a missing or unreadable dry-run file" "$gate" "When a \`task_auto_check\` call names an \`r<N>-dryrun.txt\` path that is missing or unreadable, return \`status: unassessable\` with \`ready: false\` and \`stamp: none\`: perform no assessment, write no stamp, and name the missing path as the blocker under the verdict's \`## Issues\`" || ok=false
  assert_contains "gate forbids ready or checked on a missing-dryrun call" "$gate" "A \`status: ready\` or \`checked\` verdict is impossible for that call." || ok=false
  assert_contains "gate scopes none supplied to the read-side call" "$gate" "Only an \`auto_shaper_task\` read-side call, which carries no dry-run return, may record \`dryrun: none supplied\`." || ok=false
  assert_contains "gate output contract scopes none supplied to the read-side call" "$gate" "\`none supplied\` scoped to an \`auto_shaper_task\` read-side call, which carries no dry-run return" || ok=false
  assert_contains "gate records unreadable path on the missing-dryrun verdict" "$gate" "On that missing-dryrun \`task_auto_check\` unassessable verdict, the \`dryrun:\` line reads \`unreadable <path>\` with the named \`r<N>-dryrun.txt\` path and the blocker under \`## Issues\` carries that missing path." || ok=false
  assert_contains "orchestrator verifies the named dry-run file before every gate call" "$SKILL" "Before writing any gate prompt or invoking \`auto_gate_task\`, in an ordinary round, an isolation replacement, or a refuted-citation re-invocation, the orchestrator verifies the named dry-run file and its freshness marker before every gate call" || ok=false
  assert_contains "orchestrator names the ordinary round's dry-run file on a refuted-citation re-invocation" "$SKILL" "the ordinary round's \`r<M>-dryrun.txt\` on a refuted-citation re-invocation per \`<loop_bounds>\`, with no new dry run" || ok=false
  assert_contains "orchestrator routes an absent dry-run file to the failure policy" "$SKILL" "when that file is absent or unreadable, stop through \`<agent_failure_policy>\` instead of invoking the gate." || ok=false
  assert_contains "orchestrator keeps both dry-run checks" "$SKILL" "This precondition complements the gate's own missing-dry-run and stale-marker guards; both checks stay." || ok=false
  assert_contains "relay defines the dry-run freshness marker record" "$SKILL" "\`r<N>-dryrun-task.txt\` is the dry-run freshness marker: at every dry-run invocation, the ordinary round's dry-run and the fresh \`r<N>-dryrun-2.txt\` second call the \`<gate>\` pre-gate check runs on a mismatch, the orchestrator writes the target task's \`updated\` stamp on an \`updated:\` line and the lowercase hex SHA-256 body hash on a \`body_sha256:\` line before invoking \`auto_dryrun_task\`" || ok=false
  assert_contains "dry run writes the freshness marker before the call" "$SKILL" "Before the call, write the dry-run freshness marker \`r<N>-dryrun-task.txt\` per \`<relay>\` with the target task's \`updated\` stamp and body hash, so the marker records the bytes this dry run reads before the gate's comparison reads it." || ok=false
  assert_contains "gate names the marker and second-call dry-run in its prompt" "$SKILL" "the round's own \`r<N>-dryrun-task.txt\` freshness marker and its \`r<N>-dryrun.txt\` on an ordinary round or an isolation replacement, and the ordinary round's \`r<M>-dryrun-task.txt\` and \`r<M>-dryrun.txt\` on a refuted-citation re-invocation; when the pre-gate freshness check ran the fresh second dry-run call on a mismatch, the prompt names \`r<N>-dryrun-task.txt\` and \`r<N>-dryrun-2.txt\` as that round's dry-run return" || ok=false
  assert_contains "refuted-citation re-invocation reuses the ordinary round's freshness marker" "$SKILL" "reusing the ordinary round's \`r<M>-dryrun-task.txt\` freshness marker and \`r<M>-dryrun.txt\` per \`<loop_bounds>\`" || ok=false
  assert_contains "orchestrator stops on a stale or absent marker for a fresh dry run" "$SKILL" "When the marker is absent or unreadable, or when its recorded body hash differs from the live task's body hash, stop for a fresh dry-run instead of invoking the gate: run a fresh \`auto_dryrun_task\` call on the live task in the same round before invoking the gate, saved under \`<relay>\`'s second-call name \`r<N>-dryrun-2.txt\` and named in that round's gate prompt, and it consumes no additional round against the \`<loop_bounds>\` cap." || ok=false
  assert_contains "fresh second dry-run rewrites the marker before the gate call" "$SKILL" "That fresh second call rewrites \`r<N>-dryrun-task.txt\` with the live task's \`updated\` stamp and body hash before the gate call." || ok=false
  assert_contains "matching marker proceeds to the gate call" "$SKILL" "A matching marker proceeds to the gate call" || ok=false
  assert_contains "reused dry-run still assesses after the gate's stamp write" "$SKILL" "an isolation replacement and a refuted-citation re-invocation still assess with the reused ordinary round's \`r<M>-dryrun.txt\` after the gate's own \`task_check\` \`updated\` stamp write" || ok=false
  assert_contains "gate agent admits the dry-run marker and second-call dry-run" "$gate" "receive the target task path, the resolved \`task_check\` skill path, the resolved base \`task\` skill path, the project root, \`frozen-intent.txt\`, \`frozen-task.txt\`, \`.task_auto_check/<task-file-stem>/attested-decision.txt\` as the recorded user attestation for any human-routed open decision (the relay path the gate passes to its \`task_check\` invocation; absent when the invoking user's request supplied no answer), the \`r<N>-dryrun-task.txt\` dry-run freshness marker, and that round's \`r<N>-dryrun.txt\` as paths to read; a call whose pre-gate freshness check ran the fresh second dry-run call receives \`r<N>-dryrun-2.txt\` as that round's dry-run return on the same terms." || ok=false
  assert_contains "gate agent admits the marker in its closed relay list" "$gate" "the explicitly supplied \`frozen-intent.txt\`, \`frozen-task.txt\`, \`.task_auto_check/<task-file-stem>/attested-decision.txt\` (which the gate passes to its \`task_check\` invocation), dry-run freshness marker, dry-run return, refuted-citation file, prior gate return, and diff are admitted inputs, not permission to list, search, or read other relay contents" || ok=false
  assert_contains "gate agent returns unassessable on a stale or absent marker" "$gate" "When a \`task_auto_check\` call's named \`r<N>-dryrun-task.txt\` marker's recorded \`body_sha256\` differs from the live task's body hash, or when that marker is absent or unreadable, return \`status: unassessable\` with \`ready: false\` and \`stamp: none\`" || ok=false
  assert_contains "gate agent records the stale dryrun path on its evidence line" "$gate" "recording \`dryrun: stale <path>\` naming that round's \`r<N>-dryrun.txt\` path on the \`## Evidence\` line." || ok=false
  assert_contains "gate agent scopes the stale enum value to its path" "$gate" "\`stale <path>\` naming that round's \`r<N>-dryrun.txt\` path when the dry-run freshness marker is absent or unreadable or its recorded body hash differs from the live task's body hash" || ok=false
  assert_contains "gate agent names the stale-marker dryrun value in prose" "$gate" "On that stale-marker \`task_auto_check\` unassessable verdict, the \`dryrun:\` line reads \`stale <path>\` with the named \`r<N>-dryrun.txt\` path, and the blocker under \`## Issues\` names the stale dry-run on a body-hash mismatch or the absent or unreadable marker when the marker is absent or unreadable." || ok=false
  assert_contains "self-sufficiency stance selects on the cited rule" "$SKILL" "Select this stance only when the issue text itself names that rule, whether by the bar's name or by the stance's cited rule name." || ok=false
  assert_contains "admissible issues include confirmed dry-run findings" "$SKILL" "confirmed dry-run findings included once they are gate issues" || ok=false
  assert_contains "report carries the per-round dry-run line" "$SKILL" "Per round: the dry run's \`kind:\`, its finding count, and each finding the gate confirmed with the issue number it became." || ok=false
  $ok
}

s15_convergence_and_robust_returns() {
  local ok=true agent path
  local base="$REPO_ROOT/plugins/ai_dev/skills/task/SKILL.md"
  local check="$REPO_ROOT/plugins/ai_dev/skills/task_check/SKILL.md"
  local gate="$AGENTS_DIR/auto_gate_task.md"
  local dryrun="$AGENTS_DIR/auto_dryrun_task.md"
  local verifier="$AGENTS_DIR/auto_verifier_task.md"
  # Blocking bar: one definition in the base checklist, applied by task_check, the gate, and the dry run.
  assert_contains "base defines the blocking bar" "$base" "**Blocking bar.** Class every finding this checklist surfaces as blocking or as a note; only a blocking finding keeps a task from \`ready\`." || ok=false
  assert_contains "blocking bar names the predicate set" "$base" "Six block and one routes:" || ok=false
  assert_contains "blocking bar names the cited-consequence mapping" "$base" "a cited new bug fires \`broken-reference\`, a cited materially different outcome fires \`unresolved-choice\`, and neither is an eighth predicate" || ok=false
  assert_contains "gate verdict requires a predicate on every issue and note" "$gate" "\`predicate:\` is required on every verdict \`## Issues\`, \`## Notes\`, and \`## Routed\` entry" || ok=false
  assert_contains "notes never block or enter a repair loop" "$base" "keep them out of every repair loop, and never let them block \`ready\`" || ok=false
  assert_contains "charter, structure, invalidated premise, frozen counts, and independent items block by definition" "$base" "Five classes block by definition: a **Charter check** conflict, a **Structural check** gap, and an invalidated **Premise check** outcome, as their own items below state, a mutable set referenced by a frozen count or an enumeration snapshot under the \`<markdown_policy>\` count-stable rule, because that reference goes stale silently between writing and implementation even when it is accurate today, and a **Scope sizing** or **Focus** finding that names independent items" || ok=false
  assert_contains "a size finding stays under the ordinary bar at any length" "$base" "a too-small finding, and a size finding at any length, the **300-line** ceiling included, stay under the ordinary bar" || ok=false
  assert_contains "count-stable rule sets the find-all-then-check shape" "$base" "the Acceptance item runs the selector again and checks that no member is left unhandled" || ok=false
  assert_contains "Acceptance contract points at the selector shape" "$base" "**Sets by selector.** An item over a set whose membership can change re-finds the members by their selector" || ok=false
  # The count-stable rule has its own named content-lens item, and the
  # Ambiguity bullet no longer restates it. Both checks are scoped so they fail
  # on the double-statement state: the rule name appears elsewhere in the file,
  # so only a bullet-scoped check can fail when the old sub-clause survives.
  local count_item='**Count-stable references**'
  assert_contains "base checklist names the count-stable content-lens item" "$base" "$count_item" || ok=false
  assert_contains "count-stable item carries the selector test phrase" "$base" "referred to by its selector" || ok=false
  local pin_tmp
  pin_tmp="$(mktemp -d)"
  sed -n '/^ *- \*\*Ambiguity \/ under-specification\*\*/p' "$base" > "$pin_tmp/ambiguity.txt"
  assert_contains_re "Ambiguity bullet line was extracted" "$pin_tmp/ambiguity.txt" 'Ambiguity / under-specification' || ok=false
  assert_not_contains_re "Ambiguity bullet drops the count-stable sub-clause" "$pin_tmp/ambiguity.txt" 'count-stable' || ok=false
  # Item 6's own span, not the whole checklist: from the Content lens line
  # through the next top-level numbered lens line or the closing tag. This is
  # what fails when the item lands under another lens or as a seventh lens.
  awk '
    /^6\. \*\*Content lens\.\*\*/ { inside = 1; print; next }
    inside && /^[0-9]+\. \*\*/ { exit }
    inside && /^<\/readiness_checklist>/ { exit }
    inside { print }
  ' "$base" > "$pin_tmp/content_lens.txt"
  assert_contains_re "count-stable item is an indented sub-bullet inside item 6's span" "$pin_tmp/content_lens.txt" '^   - \*\*Count-stable references\*\*' || ok=false
  rm -rf "$pin_tmp"
  assert_contains "gate template names each content-lens item as the base checklist names it" "$gate" "<one line per content-lens item, named as the base checklist names it>" || ok=false
  assert_contains "dry run looks for frozen counts" "$dryrun" "a set named by a frozen count or a snapshot list of its current members" || ok=false
  assert_contains "a refuted citation blocks by definition" "$gate" "A supplied refuted-citation entry blocks by definition under the refuted-citation rule below" || ok=false
  # A scoped ready keeps a checkable claim for every prior blocking issue it clears.
  assert_contains "scoped re-check cites each resolution" "$check" "citing for each resolved one the current-text span that resolves it" || ok=false
  assert_contains "gate verdict carries resolution citations" "$gate" "- resolved: <on a scoped verdict, one line per prior blocking issue judged resolved" || ok=false
  assert_contains "citation mode checks resolution citations" "$SKILL" "citation mode checks the \`clean\` lines the verdict cites and each \`resolved:\` citation under its \`## Evidence\`" || ok=false
  assert_contains "verifier judges resolution claims" "$AGENTS_DIR/auto_verifier_task.md" "Judge a \`resolved:\` claim the same way" || ok=false
  assert_contains "dry run counts other relay content as out of bounds" "$dryrun" "the relay directory beyond the admitted files or any store outside the project" || ok=false
  assert_contains "task_check stamps ready on zero blocking issues" "$check" "\`status: ready\` when \`## Issues\` holds no blocking issue" || ok=false
  assert_contains "task_check reports notes in their own section" "$check" "Then a \`## Notes\` section listing each note" || ok=false
  assert_contains "task_check defines the scoped re-check" "$check" "**Scoped re-check.**" || ok=false
  assert_contains "gate classes by the base bar" "$gate" "Report with \`task_check\`'s classing under the base \`<readiness_checklist>\` **Blocking bar**" || ok=false
  assert_contains "gate verdict carries the blocking count" "$gate" "blocking_count: <integer>" || ok=false
  assert_contains "gate verdict carries its scope" "$gate" "scope: <full|scoped>" || ok=false
  assert_contains "dry run returns its implementable verdict" "$dryrun" "implementable: <yes | no>" || ok=false
  assert_contains "dry run classes findings by the base bar" "$dryrun" "Class each finding \`blocking\` or \`note\` with the base \`<readiness_checklist>\` **Blocking bar**" || ok=false
  # An absence citation names what the lens looked for and did not find, beside
  # the span form a presence claim keeps, and both agents state one covered set.
  assert_contains "gate template carries the absence form" "$gate" \
    "clean — absent: <task path> :: <section headings read in full> :: <what was looked for and did not find>" || ok=false
  assert_contains "gate walk rule routes absence to the absence form" "$gate" \
    "an absence claim takes the absence form and covers every section the lens judges" || ok=false
  assert_contains "gate output contract defines the covered set" "$gate" \
    'The covered set an absence citation names is the body sections from `## Goal` through `## Acceptance`' || ok=false
  assert_contains "gate output contract carries the scoped-round absence form" "$gate" \
    "clean — absent: tasks/<file>.md :: changed text in ## Approach (scoped round) :: no **Out of scope:** entry" || ok=false
  assert_contains "verifier judges absence citations in the live task" "$verifier" \
    "Judge an absence citation by reading the sections it names in place in the live task file" || ok=false
  assert_contains "verifier states the same covered set" "$verifier" \
    'The covered set is the body sections from `## Goal` through `## Acceptance`' || ok=false
  assert_contains "verifier keeps a scoped-round absence citation" "$verifier" \
    "Judge a citation carrying the scoped-round label against the sections it names, without the fewer-sections refutation" || ok=false
  assert_contains "verifier citation field carries the absence form" "$verifier" \
    "artifact read :: section headings read :: what was looked for and not found, as the gate verdict recorded it" || ok=false
  assert_contains "verifier citation inputs carry the live task path" "$verifier" \
    'Judge an absence claim against the live task file read at call time, with `frozen-task.txt` staying the record of the frozen text.' || ok=false
  assert_contains "citation-mode prompt names the task path and standing-rule sources" "$SKILL" \
    "A citation-mode verifier prompt names the task path, the gate return" || ok=false
  assert_not_contains_re "gate output contract drops the span-only sentence" "$gate" \
    "The content-lens line's \`clean\` value carries its citation in the template's two parts \\(the artifact read and the verbatim span that settled the item\\)" || ok=false
  assert_not_contains_re "gate walk rule drops the span-only citation phrase" "$gate" \
    "keeping the citation to that pointer plus the span it turns on" || ok=false
  assert_not_contains_re "verifier citation field drops the span-only value" "$verifier" \
    "<artifact read :: verbatim span, as the gate verdict recorded it>" || ok=false
  assert_not_contains_re "citation-mode prompt drops the three-input list" "$SKILL" \
    "A citation-mode verifier prompt names the gate return, \`frozen-intent.txt\`, and \`frozen-task.txt\` only\\." || ok=false
  assert_not_contains_re "verifier citation inputs drop the three-input list" "$verifier" \
    "For a citation-mode call, receive the gate return path, \`frozen-intent.txt\`, and \`frozen-task.txt\` only;" || ok=false
  # The recorded absence fixture pins both grounds: the first claim's named
  # sections hold the Approach waiver, and the second omits Context and
  # Acceptance from a two-heading list.
  local absence="$REPO_ROOT/tests/task_auto_check/evals/fixtures/absence_citation_refuted"
  assert_file "absence fixture task body" "$absence/tasks/api_absence-citation.md" || ok=false
  assert_file "absence fixture gate return" "$absence/gate-return.txt" || ok=false
  assert_file "absence fixture verifier return" "$absence/verifier-return.txt" || ok=false
  assert_contains "absence fixture clears Rule-waiving exclusions over the covered set" "$absence/gate-return.txt" \
    "Rule-waiving exclusions: clean — absent: tasks/api_absence-citation.md :: ## Goal … ## Acceptance :: no **Out of scope:** entry" || ok=false
  assert_contains "absence fixture clears Restated standing rules over two headings" "$absence/gate-return.txt" \
    "Restated standing rules: clean — absent: tasks/api_absence-citation.md :: ## Goal and ## Approach :: no restated repo standing rule" || ok=false
  assert_contains "recorded verifier return refutes both claims" "$absence/verifier-return.txt" \
    "refuted_count: 2" || ok=false
  assert_contains "recorded verifier return survives none" "$absence/verifier-return.txt" \
    "survived_count: 0" || ok=false
  if [[ "$(grep -c 'verdict: refuted' "$absence/verifier-return.txt")" != "2" ]]; then
    log "    expected exactly two refuted verdicts in the recorded verifier return"
    ok=false
  fi
  assert_not_contains_re "recorded verifier return keeps no surviving verdict" "$absence/verifier-return.txt" \
    "verdict: survived" || ok=false
  assert_contains "recorded verifier return refutes the whole-set claim on its instance" "$absence/verifier-return.txt" \
    "**Out of scope:**" || ok=false
  assert_contains "recorded verifier return refutes the two-heading claim on its omission" "$absence/verifier-return.txt" \
    "## Context and ## Acceptance" || ok=false
  # Diff-scoped rounds, stall stop, and the compaction stop live in the loop.
  assert_contains "loop defines convergence" "$SKILL" "<convergence>" || ok=false
  assert_contains "later rounds are diff-scoped" "$SKILL" "From round 2 on, every dry-run and gate prompt also names the scoped re-check inputs" || ok=false
  assert_contains "stall stop after three non-falling rounds" "$SKILL" "When the count fails to fall for three rounds in a row" || ok=false
  assert_contains "stall stop is a listed stop" "$SKILL" "when the \`<convergence>\` stall stop fires" || ok=false
  assert_contains "loop defines the compaction stop" "$SKILL" "<context_compaction_stop>" || ok=false
  assert_contains "compaction stop reads state from disk" "$SKILL" "Read the step reached from the relay directory on disk rather than from the summary" || ok=false
  assert_contains "compaction stop skips finalize" "$SKILL" "a helper-failure stop or a context-compaction stop exits before this step" || ok=false
  # Robust returns: final-message rule, output-budget failure, pointer returns.
  for agent in auto_drift_task auto_dryrun_task auto_gate_task auto_reviewer_task auto_verifier_task auto_shaper_task; do
    path="$AGENTS_DIR/$agent.md"
    assert_contains "$agent states the final-message rule" "$path" "Your caller receives only your final message." || ok=false
  done
  assert_contains "empty or length-cut return is an output-budget failure" "$SKILL" "is an output-budget failure" || ok=false
  assert_contains "output-budget failure is not the spawn-echo glitch" "$SKILL" "never the spawn-echo glitch, and it earns one identical-prompt retry" || ok=false
  assert_contains "pointer return violates the contract" "$SKILL" "points at an earlier message (\"delivered above\") instead of carrying the contract" || ok=false
  # The ordinary repair path prints the disposition line beside the edit group
  # that landed the regroup, not only in the shared every-path bullet at the
  # end of the list.
  assert_contains "edit-group bullet requires the disposition line on the ordinary path" "$SKILL" "An edit group that answers a lint-originated \`repeated-link\` finding closes with that finding's disposition line, printed verbatim in the base \`<lint>\` **Repeated-link disposition line** shape on a line of its own, even when the group's entry also narrates the change in prose." || ok=false
  # Isolation counts reads only. The gate searches with an ignore-aware
  # mechanism and treats a VCS-blind walker as a violation, while the dry
  # run's recursive searches skip the relay.
  assert_contains "gate requires an ignore-aware search" "$gate" "Reach it with an ignore-aware search that also covers hidden paths" || ok=false
  assert_contains "gate names a VCS-blind walker as a violation" "$gate" "A filesystem walker that ignores VCS ignore files, such as \`grep -r\`, \`find\`, \`ls\` (any form, including plain non-recursive \`ls\` on a directory), or a plain recursive listing, is a contract violation even when it returns nothing from an excluded store" || ok=false
  # A file too large for one tool output is read in pages from its own path,
  # and the harness's persisted copy of that output stays an excluded store.
  assert_contains "gate reads an oversized admitted file in sed pages" "$gate" \
    "Read an admitted file too large for one tool output in consecutive pages from its own path with \`sed -n\` line ranges, one page per call, until every line is read in full and the pages together cover the file" || ok=false
  assert_contains "gate excludes the persisted tool-output copy" "$gate" \
    "the harness's persisted copy of an oversized tool output is one of the harness state stores this rule excludes" || ok=false
  assert_contains "gate keeps the relay directory closed to discovery" "$gate" \
    "Treat the relay directory as closed to discovery" || ok=false
  assert_contains "gate carries the search mechanisms line" "$gate" "- search mechanisms: <each mechanism used, with each non-ignore-aware one marked as a violation and its ignore-aware re-run named>" || ok=false
  assert_contains "gate writes the settled isolation placeholder" "$gate" "- isolation: <confirmed | out-of-bounds read: <artifact read> — via <mechanism>; one entry per read>" || ok=false
  assert_contains "gate sends the search audit to the mechanisms line" "$gate" "list each mechanism you used on the \`search mechanisms:\` line of \`## Evidence\`" || ok=false
  assert_contains "gate keeps isolation to confirmed or named reads" "$gate" "so the value reads exactly \`confirmed\` or those entries and nothing else" || ok=false
  assert_contains "dry run excludes the relay from recursive searches" "$dryrun" "grep -r --exclude-dir=.task_auto_check" || ok=false
  assert_contains "an empty traversal is not an out-of-bounds read" "$SKILL" "a recursive search that crossed \`.task_auto_check/\` and returned nothing from it is not one" || ok=false
  # Loop helpers run at high effort on Claude and Codex.
  for agent in auto_drift_task auto_dryrun_task auto_gate_task auto_reviewer_task auto_verifier_task; do
    path="$AGENTS_DIR/$agent.md"
    assert_contains_re "$agent pins Claude effort high" "$path" '^effort: high$' || ok=false
    assert_contains_re "$agent pins Codex effort high" "$path" '^model_reasoning_effort: high$' || ok=false
  done
  $ok
}

# A live-task ordering fork grounded in <dependency_signals> directional
# evidence is repository evidence, so the verifier reconciles it instead of
# rejecting it as a bare preference. The verifier reads the live tasks/ tree
# itself, and the proposal-mode prompt hands that tree to it by name.
s17_live_task_ordering_fork() {
  local ok=true verifier="$AGENTS_DIR/auto_verifier_task.md"
  assert_contains "verifier counts directional evidence as repository evidence" "$verifier" \
    'Treat a stated ship order grounded in `<dependency_signals>` directional evidence as repository evidence' || ok=false
  assert_contains "verifier refuses a sibling lifecycle stage alone as counter-evidence" "$verifier" \
    "a sibling's lifecycle stage alone as no evidence against that order" || ok=false
  assert_contains "verifier proposal inputs name the live tasks tree" "$verifier" \
    'the live `tasks/` tree as a readable input' || ok=false
  assert_contains "proposal-mode verifier prompt names the live tasks tree" "$SKILL" \
    'A proposal-mode verifier prompt names the task path, the live `tasks/` tree, the gate return' || ok=false
  assert_not_contains_re "proposal-mode verifier prompt supersedes the tree-less wording" "$SKILL" \
    'A proposal-mode verifier prompt names the task path, the gate return' || ok=false
  $ok
}

# The fourth ordinary-path kind, the route's stop scope, the routed-only-round
# stop, the routed-issue exclusion in <plan_repairs>, and the routed-decision
# branch in <output_contract>. Each pin asserts the new sentence and the
# sentence it replaces, so a revert of either turns the pin red.
s20_frozen_acceptance_replacement_and_route_scope() {
  local ok=true verifier="$AGENTS_DIR/auto_verifier_task.md"
  assert_contains "verification standard names four ordinary-path kinds" "$SKILL" \
    "Keep four kinds of edit on the ordinary repair path" || ok=false
  assert_not_contains_re "the three-kind sentence is gone from the skill" "$SKILL" \
    "Keep three kinds of edit on the ordinary repair path" || ok=false
  assert_contains "the fourth kind names intent-preserving Acceptance clarification or supersession" "$SKILL" \
    "an intent-preserving Acceptance clarification or supersession, meaning replacing or rewriting a vague frozen Acceptance item into concrete, flippable checks, or superseding a stale frozen Acceptance item contradicted by the frozen Goal, frozen Approach, or confirmed interacting code, to match the frozen Goal and Approach" || ok=false
  assert_not_contains_re "the uncheckable-item replacement wording is gone from the skill" "$SKILL" \
    "the replacement of a frozen Acceptance item that names no checkable result by checks that prove the same promise" || ok=false
  assert_contains "the skill states the objective test and the abuse-promise route" "$SKILL" \
    "An edit that changes what the task is for — dropping or narrowing a frozen requirement, rule, constraint, or promise, or broadening the objective beyond the frozen Goal and Approach — still routes as \`frozen-text-change\` under the deletion class above" || ok=false
  assert_contains "the skill keeps the abuse-promise example routed" "$SKILL" \
    'a general "protected from abusive clients" promise beside a per-user quota Goal, is narrowed by such an edit and routes on that branch' || ok=false
  assert_not_contains_re "the promises-more-than-the-Goal sentence is gone from the skill" "$SKILL" \
    "An item that promises more than the Goal, or more than its replacement checks prove, stays on the user route above" || ok=false
  assert_not_contains_re "the retry-behaviour routing clause is gone from the skill" "$SKILL" \
    "An item whose wording names a behaviour the Goal does not state also promises more than the Goal" || ok=false
  assert_contains "the skill names committed_rule_deletion_routed as the deletion proof" "$SKILL" \
    "the \`committed_rule_deletion_routed\` eval is the committed-rule deletion proof" || ok=false
  assert_contains "the skill states the reason pairing shows the frozen Goal and Goal/Approach promises preserved" "$SKILL" \
    "An approved fourth-kind edit's \`reason:\` carries the written pairing: it shows the frozen Goal and every promise the Goal and Approach make preserved, pairing each promise of the item with a replacement check that proves it" || ok=false
  assert_contains "the skill states the interaction staleness rule" "$SKILL" \
    "its promise is contradicted by shipped interacting code, even when the linked function returns the promised value" || ok=false
  assert_contains "frozen intent points at the fourth kind" "$SKILL" \
    "make acceptance checks verifiable or supersede a stale one under the fourth ordinary-path kind in \`<verification_standard>\`" || ok=false
  assert_contains "the skill states the deletion-class precedence" "$SKILL" \
    "the fourth ordinary-path kind below governs an intent-preserving Acceptance clarification or supersession whose \`reason:\` carries the written pairing" || ok=false
  assert_contains "the verifier names four ordinary-path kinds" "$verifier" \
    "keep four kinds of edit on the ordinary repair path" || ok=false
  assert_not_contains_re "the three-kind sentence is gone from the verifier" "$verifier" \
    "keep three kinds of edit on the ordinary repair path" || ok=false
  assert_contains "the verifier names intent-preserving Acceptance clarification or supersession" "$verifier" \
    "an intent-preserving Acceptance clarification or supersession, meaning replacing or rewriting a vague frozen Acceptance item into concrete, flippable checks, or superseding a stale frozen Acceptance item contradicted by the frozen Goal, frozen Approach, or confirmed interacting code, to match the frozen Goal and Approach" || ok=false
  assert_contains "the verifier states the objective test" "$verifier" \
    "An edit that changes what the task is for — dropping or narrowing a frozen requirement, rule, constraint, or promise, or broadening the objective beyond the frozen Goal and Approach — still routes as \`frozen-text-change\` under the deletion class above" || ok=false
  assert_contains "the verifier states the interaction staleness rule" "$verifier" \
    "an interaction-scan supersession of an Acceptance item contradicted by shipped interacting code, which is stale even when the linked function returns the promised value" || ok=false
  assert_not_contains_re "the promises-more-than-the-Goal sentence is gone from the verifier" "$verifier" \
    "An item that promises more than the Goal, or more than its replacement checks prove, stays on the user route above" || ok=false
  assert_not_contains_re "the retry-behaviour routing clause is gone from the verifier" "$verifier" \
    "An item whose wording names a behaviour the Goal does not state also promises more than the Goal" || ok=false
  assert_contains "the verifier states the deletion-class precedence" "$verifier" \
    "the fourth ordinary-path kind below governs an intent-preserving Acceptance clarification or supersession whose \`reason:\` carries the written pairing" || ok=false
  assert_contains "an approved fourth-kind edit records its pairing in reason" "$verifier" \
    "An approved fourth-kind edit records the written pairing in its \`reason:\` field: it shows the frozen Goal and every promise the Goal and Approach make preserved, pairing each promise of the item with a replacement check that proves it" || ok=false
  assert_contains "the base task bar keeps intent-preserving clarification outside the routed class" "$REPO_ROOT/plugins/ai_dev/skills/task/SKILL.md" \
    "the canonical carve-out statement lives in \`task_auto_check\`'s \`<verification_standard>\`, where an intent-preserving clarification or supersession of a vague or stale Acceptance item to match the frozen Goal and Approach stays outside this routed class while a genuine broadening or narrowing of the objective still routes" || ok=false
  assert_contains "a route stops only the repair it governs" "$SKILL" \
    "A route stops only the repair it governs" || ok=false
  assert_not_contains_re "the whole-run stuck wording is gone" "$SKILL" \
    "Stop that repair, apply none of it, and report the run as stuck" || ok=false
  assert_contains "the loop proposes no repair for a routed issue again" "$SKILL" \
    "the loop proposes no repair for a routed issue again in this run" || ok=false
  assert_contains "the gate verdict decides the routed run's end status" "$SKILL" \
    "When the gate's verdict still counts the routed issue as blocking, the run ends at \`checked\`" || ok=false
  assert_contains "verify_repairs gives the routed-only round the no-verified-fix stop" "$SKILL" \
    "A routed repair counts as no surviving edit and never suppresses the round's other approved edits" || ok=false
  assert_contains "the routed-only round never reaches the stall stop" "$SKILL" \
    "counts no further round and never reaches the \`<convergence>\` stall stop" || ok=false
  assert_contains "plan_repairs carries a routed issue from earlier verifier returns" "$SKILL" \
    "an issue the run's earlier proposal-mode verifier returns recorded as \`human_routed\` is carried from that routed set rather than mapped to a stance" || ok=false
  assert_not_contains_re "the bare reviewer-for-every-other-issue sentence is gone" "$SKILL" \
    "For every other issue, invoke \`auto_reviewer_task\` for each applicable stance through the reviewer path set in \`<relay>\`\." || ok=false
  assert_contains "output_contract points a ready routed task at its decision first" "$SKILL" \
    "on a \`ready\` task carrying an open routed decision without a recorded user attestation in \`.task_auto_check/<task-file-stem>/attested-decision.txt\`, the user's decision on that decision first" || ok=false
  assert_not_contains_re "the bare task_implement-ready clause is gone" "$SKILL" \
    "Close with the natural next step: \`task_implement\` when the task is \`ready\`;" || ok=false
  $ok
}

scenario s1 "new skill and agents exist with aligned frontmatter" s1_files_and_frontmatter
scenario s2 "task_check remains the single readiness gate" s2_gate_is_task_check
scenario s3 "reviewer/verifier roles are separated and intent-safe" s3_reviewer_and_verifier_boundaries
scenario s4 "loop controls cover cap, stuck states, no voting, no model pins" s4_loop_controls_and_boundaries
scenario s5 "task family rosters include task_auto_check" s5_family_rosters
scenario s6 "README and plugin metadata register the new artefacts" s6_docs_and_metadata_registered
scenario s7 "new pseudo-XML artefacts lint" s7_pseudo_xml_lints
scenario s8 "mechanical lint finalization is single-sourced and wired" s8_mechanical_lint_finalization
scenario s9 "freeze-time intent drift is read-only and human-routed" s9_intent_drift_boundary
scenario s10 "agent failure policy, unassessable states, and guard re-baseline are pinned" s10_failure_policy_and_rebaseline
scenario s11 "repeated-link findings route through the repair path with named owners" s11_repeated_link_repair_path

scenario s12 "relay graders reject evidence mutations" s12_relay_grader_mutations
scenario s13 "parallel runner splits the serial nested-loop set" s13_parallel_runner
scenario s14 "dry-run round is wired before the gate with gate confirmation" s14_dryrun_round_wiring
# The inert-worker pin: stage every eval, grade it against an empty response,
# and fail when any eval grades PASS. A grader that certifies an untouched
# sandbox is the defect; this scenario turns red whenever one returns.
s16_inert_worker_probe_pin() {
  local out rc
  out=$(python3 "$REPO_ROOT/tests/lib/inert_worker_probe.py" \
    --harness task_auto_check 2>&1) && rc=0 || rc=$?
  if [[ "$rc" == 0 ]]; then return 0; fi
  log "$out"
  log "    expected the inert-worker probe to exit 0, got $rc"
  return 1
}

scenario s15 "blocking bar, scoped rounds, stall and compaction stops, and robust returns are pinned" s15_convergence_and_robust_returns
scenario s16 "inert worker: no eval grades PASS on an empty response" s16_inert_worker_probe_pin
scenario s17 "live-task ordering forks resolve through dependency_signals evidence" s17_live_task_ordering_fork

# evals/run.py reads a per-eval budget only from evals.json, so a RUNBOOK
# timeout row without the matching key documents a budget no run receives.
s18_timeout_table_matches_evals() {
  python3 "$REPO_ROOT/tests/task_auto_check/script_tests/test_timeout_table.py"
}

scenario s18 "RUNBOOK per-eval timeout table matches the evals.json timeouts" s18_timeout_table_matches_evals

# The verifier's proposal-mode layout, the fenced-value reading the loop
# applies to an anchor, replacement, affected passage, or gate fix, and the
# shared contract helper that moved into tests/lib.
s19_verifier_return_layout() {
  local ok=true verifier="$AGENTS_DIR/auto_verifier_task.md" skill="$SKILL"
  python3 "$REPO_ROOT/tests/task_auto_check/script_tests/test_verifier_return_contract.py" || ok=false
  assert_contains "verifier states the item opening" "$verifier" "Each numbered item opens with its first field on the number line" || ok=false
  assert_contains "verifier states the field set" "$verifier" "An item carries only its template's fields." || ok=false
  assert_contains "verifier states the raw value form" "$verifier" "A one-line value is written raw after its field name." || ok=false
  assert_contains "verifier states the fenced value form" "$verifier" "A multi-line value, or one containing a backtick, is a fenced block on the lines after the field name." || ok=false
  assert_contains "verifier states the message end" "$verifier" "The message ends with the last item of \`## Rejections and routes\`, or with its \`None.\`." || ok=false
  assert_contains "approved edits carry an approval reason" "$verifier" "- reason: <grounded reason for approval, naming the files and spans it rests on>" || ok=false
  assert_contains "skill reads a fenced anchor and replacement as its content" "$skill" "A value the verifier sent as a fenced block is read as the block's content, which is the exact text" || ok=false
  assert_contains "skill reads route values the same way" "$skill" "applies the same way to an \`affected_passages:\` or \`gate_fix:\` value" || ok=false
  assert_contains "delta audit reads the fenced value the same way" "$skill" "An approved edit whose anchor or replacement arrived as a fenced block is read here the way \`<apply_repairs>\` reads it" || ok=false
  $ok
}

scenario s19 "verifier return layout, fenced-value reading, and the shared contract helper are pinned" s19_verifier_return_layout

scenario s20 "frozen-Acceptance replacement, route scope, and routed-only-round stop are pinned" s20_frozen_acceptance_replacement_and_route_scope

# The frozen-text test runs before blocking classification when the caller
# supplies frozen-task.txt, and every scoped walk judges the prior ## Routed
# findings still open beside the prior blocking issues. The two old scope
# phrasings are gone, and the base bar stays the sole statement of predicate
# order.
s21_frozen_text_routing_consistency() {
  local ok=true check="$REPO_ROOT/plugins/ai_dev/skills/task_check/SKILL.md"
  local gate="$AGENTS_DIR/auto_gate_task.md" dryrun="$AGENTS_DIR/auto_dryrun_task.md"
  local readme="$REPO_ROOT/plugins/ai_dev/README.md"
  local routed_path_phrase count
  assert_contains "classing names the caller condition" "$check" \
    "When the caller supplies \`frozen-task.txt\`, the frozen-text test runs before blocking classification" || ok=false
  assert_contains "classing sends the routed predicate to ## Routed" "$check" \
    "takes the bar's routing predicate and lands in \`## Routed\` rather than \`## Issues\`" || ok=false
  assert_contains "classing re-raises a routed finding on every later call" "$check" \
    "a routed finding is re-raised there on every later call while the frozen passage still stands" || ok=false
  assert_contains "classing names the base bar as the sole order statement" "$check" \
    "take that bar as the sole statement of which findings block and of the order between its predicates" || ok=false
  assert_contains "classing names intent-preserving Acceptance clarification or supersession as the fourth kind" "$check" \
    "An intent-preserving clarification or supersession of a vague or stale frozen Acceptance item stays on the ordinary path as the fourth ordinary-path kind" || ok=false
  assert_contains "classing applies the objective test" "$check" \
    "An edit that changes what the task is for — dropping or narrowing a frozen requirement, rule, constraint, or promise, or broadening the objective beyond the frozen Goal and Approach — routes as \`frozen-text-change\`" || ok=false
  assert_not_contains_re "the within-Goal boundary is gone from classing" "$check" \
    "its subject is no broader than the Goal's named scope and its claim is no more general than the Goal's stated behaviour" || ok=false
  assert_not_contains_re "the retry-behavior routing clause is gone from classing" "$check" \
    'a "retry behavior works properly" item beside a Goal that only names a `Retry-After` header' || ok=false
  assert_not_contains_re "the retry-behavior routing clause is gone from the verification standard" "$SKILL" \
    'a "retry behavior works properly" item beside a Goal that only names a `Retry-After` header promises a broader retry-loop commitment the Goal never states' || ok=false
  assert_not_contains_re "the retry-behavior routing clause is gone from the verifier" "$AGENTS_DIR/auto_verifier_task.md" \
    'a "retry behavior works properly" item beside a Goal that only names a `Retry-After` header promises a broader retry-loop commitment the Goal never states' || ok=false
  assert_contains "the verification standard states the objective test" "$SKILL" \
    "An edit that changes what the task is for — dropping or narrowing a frozen requirement, rule, constraint, or promise, or broadening the objective beyond the frozen Goal and Approach — still routes as \`frozen-text-change\` under the deletion class above" || ok=false
  assert_contains "the verifier states the objective test" "$AGENTS_DIR/auto_verifier_task.md" \
    "An edit that changes what the task is for — dropping or narrowing a frozen requirement, rule, constraint, or promise, or broadening the objective beyond the frozen Goal and Approach — still routes as \`frozen-text-change\` under the deletion class above" || ok=false
  assert_contains "gate walk rule judges the prior routed findings" "$gate" \
    "the prior blocking issues, the prior \`## Routed\` findings still open beside them, and the diff's changed text" || ok=false
  assert_contains "gate absence form names the prior routed findings" "$gate" \
    "where the walk rule judges the prior blocking issues and the prior \`## Routed\` findings still open beside them plus the changed text" || ok=false
  assert_contains "dry-run scope rule judges the prior routed findings" "$dryrun" \
    "judge the prior \`## Routed\` findings still open beside them the same way" || ok=false
  assert_contains "dry-run output contract names the prior routed findings" "$dryrun" \
    "first one line per prior blocking issue and per prior \`## Routed\` finding still open beside them" || ok=false
  assert_contains "dry-run description names the prior routed findings" "$dryrun" \
    "the prior \`## Routed\` findings still open beside them plus the last diff" || ok=false
  assert_contains "README dry-run bullet names the prior routed findings" "$readme" \
    "the prior \`## Routed\` findings still open beside them plus the last diff" || ok=false
  assert_not_contains_re "the old gate walk scope phrase is gone" "$gate" \
    "prior blocking issues and the diff" || ok=false
  assert_not_contains_re "the old dry-run description phrase is gone" "$dryrun" \
    "only the open blocking issues and the last diff" || ok=false
  assert_not_contains_re "the old README dry-run phrase is gone" "$readme" \
    "only the open blocking issues and the last diff" || ok=false
  routed_path_phrase='takes the routed path ahead of any other blocking predicate'
  count="$(grep -RF "$routed_path_phrase" "$REPO_ROOT/plugins/ai_dev" | wc -l | tr -d ' ')"
  if [[ "$count" != "1" ]]; then
    log "    the predicate-order phrase appears $count times across plugins/ai_dev, expected 1"
    ok=false
  fi
  $ok
}

# The gate's mandated walker stays out of the VCS database and the relay
# tree: both rules name the same stores, and a staged fixture proves the glob
# set does the excluding on ripgrep's own behaviour.
s22_gate_walker_excludes_vcs_state() {
  local ok=true gate="$AGENTS_DIR/auto_gate_task.md"
  local iso_tmp fx1 fx2 poison_rg poison_excl poison_git out
  assert_contains "gate search rule excludes the VCS database by glob" "$gate" \
    "--glob '!**/.git/**'" || ok=false
  assert_contains "gate search rule excludes the .git entry by glob" "$gate" \
    "--glob '!.git'" || ok=false
  assert_contains "gate search rule excludes the relay tree by glob" "$gate" \
    "--glob '!.task_auto_check/**'" || ok=false
  assert_contains "gate search rule marks the exclusion unconditional" "$gate" \
    "on every search and every file enumeration, independent of the harness run-output globs" || ok=false
  assert_contains "gate search rule anchors the walker at the project root" "$gate" \
    "runs from the project root with a root-relative search path" || ok=false
  # The isolation half is scoped to its own rule text, so the phrase cannot
  # stay proven by the search rule's glob alone.
  iso_tmp="$(mktemp -d)"
  sed -n '/^ *<rule>Judge the task file as it stands/p' "$gate" > "$iso_tmp/isolation.txt"
  assert_contains_re "isolation rule line was extracted" "$iso_tmp/isolation.txt" \
    '<rule>Judge the task file as it stands' || ok=false
  assert_contains "isolation rule names the version-control database" "$iso_tmp/isolation.txt" \
    'the version-control database at `.git/`' || ok=false
  rm -rf "$iso_tmp"
  if ! command -v rg >/dev/null 2>&1; then
    log "    SKIP: rg not on PATH; the glob-set fixture is unproven on this machine"
    $ok
    return
  fi
  # Directory form: a .git directory makes the fixture a work-tree root, so
  # the run needs --no-config --no-ignore-global to keep the operator's global
  # gitignore and RIPGREP_CONFIG_PATH from masking the glob set's effect.
  fx1="$(mktemp -d)"
  mkdir -p "$fx1/.git/lost-found" "$fx1/.task_auto_check"
  printf 'source\n' > "$fx1/src.txt"
  printf 'vcs\n' > "$fx1/.git/lost-found/secret.txt"
  printf 'relay\n' > "$fx1/.task_auto_check/relay.txt"
  out="$( cd "$fx1" && rg --hidden --files . \
    --glob '!**/.git/**' --glob '!.git' --glob '!.task_auto_check/**' \
    --no-config --no-ignore-global )"
  if ! grep -Fq -- 'src.txt' <<< "$out"; then
    log "    fixture walker did not list src.txt"
    log "      output: $out"
    ok=false
  fi
  if grep -Fq -- 'secret.txt' <<< "$out"; then
    log "    fixture walker listed the .git/lost-found file"
    ok=false
  fi
  if grep -Fq -- 'relay.txt' <<< "$out"; then
    log "    fixture walker listed the .task_auto_check file"
    ok=false
  fi
  # Poisoned-config pin: the same directory rerun with a RIPGREP_CONFIG_PATH
  # that hides src.txt and a global gitignore that hides src.txt. The flags
  # must keep both out, so the source file stays matched.
  poison_rg="$fx1/ripgrep.conf"
  poison_excl="$fx1/excludes"
  poison_git="$fx1/gitconfig"
  printf -- '--glob=!src.txt\n' > "$poison_rg"
  printf 'src.txt\n' > "$poison_excl"
  printf '[core]\n\texcludesFile = %s\n' "$poison_excl" > "$poison_git"
  out="$( cd "$fx1" && RIPGREP_CONFIG_PATH="$poison_rg" GIT_CONFIG_GLOBAL="$poison_git" \
    rg --hidden --files . \
    --glob '!**/.git/**' --glob '!.git' --glob '!.task_auto_check/**' \
    --no-config --no-ignore-global )"
  if ! grep -Fq -- 'src.txt' <<< "$out"; then
    log "    poisoned-config fixture walker did not list src.txt"
    log "      output: $out"
    ok=false
  fi
  rm -rf "$fx1"
  # Pointer-file form: a linked worktree holds .git as a regular file.
  fx2="$(mktemp -d)"
  printf 'source\n' > "$fx2/src.txt"
  printf 'gitdir: /nonexistent\n' > "$fx2/.git"
  out="$( cd "$fx2" && rg --hidden --files . \
    --glob '!**/.git/**' --glob '!.git' --glob '!.task_auto_check/**' \
    --no-config --no-ignore-global )"
  if ! grep -Fq -- 'src.txt' <<< "$out"; then
    log "    pointer-file fixture walker did not list src.txt"
    log "      output: $out"
    ok=false
  fi
  if grep -Fq -- '.git' <<< "$out"; then
    log "    pointer-file fixture walker listed the .git pointer file"
    ok=false
  fi
  rm -rf "$fx2"
  $ok
}

# The helper-wait protocol: branch order, end-turn waiting, missing-notice gap,
# in-turn/native-wait branches, no-result fallback, forbidden polls,
# save-on-arrival verification, and the invented wait-tool classification.
s23_helper_wait_protocol() {
  local ok=true skill="$SKILL" wait_tmp loop_file block_file failure_file relay_file
  wait_tmp="$(mktemp -d)"
  loop_file="$wait_tmp/loop_policy.txt"
  block_file="$wait_tmp/helper_wait.txt"
  failure_file="$wait_tmp/agent_failure_policy.txt"
  relay_file="$wait_tmp/relay.txt"
  awk '/<loop_policy>/,/<\/loop_policy>/' "$skill" \
    | tr '\n' ' ' | tr -s ' ' > "$loop_file"
  awk '/<helper_wait>/,/<\/helper_wait>/' "$skill" \
    | tr '\n' ' ' | tr -s ' ' > "$block_file"
  awk '/<agent_failure_policy>/,/<\/agent_failure_policy>/' "$skill" \
    | tr '\n' ' ' | tr -s ' ' > "$failure_file"
  awk '/<relay>/,/<\/relay>/' "$skill" \
    | tr '\n' ' ' | tr -s ' ' > "$relay_file"

  assert_contains "helper_wait sits inside loop_policy" "$loop_file" \
    "<helper_wait>" || ok=false
  assert_contains "branch order: native wait tool first" "$block_file" \
    "when the host exposes a native wait tool, use that tool first" || ok=false
  assert_contains "branch order: then the host's recorded delivery shape" "$block_file" \
    "otherwise follow the delivery shape the host is recorded to have in \`../harness_portability/references/delegation-surfaces.md\`" || ok=false
  assert_contains "branch order: then the unrecorded-host verification gap" "$block_file" \
    "where the host's delivery is unrecorded, name the verification gap and use foreground or batch delivery rather than assuming a result-bearing notice" || ok=false
  assert_contains "result-bearing notice ends the turn" "$block_file" \
    "end the turn with no further tool calls and let the notice resume the run" || ok=false
  assert_contains "ending the turn while a helper is in flight is authorized" "$block_file" \
    "Ending the turn while a background helper is in flight is authorized" || ok=false
  assert_contains "no report or return file while a helper is in flight" "$block_file" \
    "the orchestrator writes no report and no return file while the helper is in flight" || ok=false
  assert_contains "missing-notice case names the dead-helper, dropped-notice, and headless-wake shapes" "$block_file" \
    "a helper that dies mid-run, a dropped notice, or an unrecorded headless wake" || ok=false
  assert_contains "missing-notice case states no observation, timeout, or wake" "$block_file" \
    "no observation, timeout, or wake without the polling this block forbids" || ok=false
  assert_contains "missing-notice case points at agent_failure_policy" "$block_file" \
    "point at \`<agent_failure_policy>\` for the stop it earns" || ok=false
  assert_contains "missing-notice case adds no timeout, re-invocation, re-entry, or polling trigger" "$block_file" \
    "adds no timeout, re-invocation, re-entry fallback, or polling trigger" || ok=false
  assert_contains "in-turn blocking return is consumed directly" "$block_file" \
    "When the spawn blocks in-turn, consume its return directly." || ok=false
  assert_contains "native wait tool branch awaits through the host tool" "$block_file" \
    "When the host exposes a native wait tool, use that tool to await the helper's return." || ok=false
  assert_contains "no-result notice falls back to foreground or batch, else persisted return" "$block_file" \
    "default to the host's foreground or batch delivery where it exists, otherwise the helper's persisted return" || ok=false
  assert_contains "no-result notice does not end the turn" "$block_file" \
    "do not end the turn expecting a result that will not arrive" || ok=false
  assert_contains "busy-polling is forbidden with named commands" "$block_file" \
    "Never busy-poll with shell \`date\`, \`sleep\`, \`ls\` of the relay directory, repeated status checks, or re-reading the target" || ok=false
  assert_contains "never call a wait or poll tool the host has not exposed" "$block_file" \
    "Never call a wait or poll tool the host has not exposed." || ok=false
  assert_contains "save on arrival writes a content-faithful capture once" "$block_file" \
    "write it to its relay file \`r<N>-<helper>.txt\` (or the \`-2\` re-call name \`<relay>\` defines) once as a content-faithful capture, keeping every section and quote exactly as the helper returned it with no summary, elision, or re-typing drift" || ok=false
  assert_contains "save on arrival re-reads and confirms every contract section and quote is intact" "$block_file" \
    "Then re-read the saved file and confirm every output-contract section and quoted passage is intact" || ok=false
  assert_contains "save on arrival verifies existence before further use" "$block_file" \
    "verify that file exists and is readable before invoking any further helper or writing a prompt that names it" || ok=false
  assert_contains "unwritten relay path prompt is a contract error" "$block_file" \
    "A prompt that names an unwritten relay path is a contract error." || ok=false
  assert_contains "unrecorded host is a verification gap, not an assumed notice" "$block_file" \
    "a host whose delivery is unrecorded is a verification gap rather than an assumed background-result message" || ok=false
  assert_contains "relay defines N for every r<N> artifact" "$relay_file" \
    "\`<N>\` names the round for every \`r<N>-*\` artifact" || ok=false
  assert_contains "relay gives the freeze-time drift call round 1" "$relay_file" \
    "the freeze-time drift call uses round 1" || ok=false
  assert_contains "relay assigns helper artifacts to their call's round" "$relay_file" \
    "\`r<N>-<helper>-prompt.txt\` and \`r<N>-<helper>.txt\` carry the number of the round whose helper call wrote them" || ok=false
  assert_contains "relay assigns post-gate artifacts to the gate they answer" "$relay_file" \
    "\`r<N>-pre-apply.txt\`, \`r<N>-lint.txt\`, \`r<N>-lint-after.txt\`, and \`r<N>-apply.diff.txt\` carry the round of the gate they answer" || ok=false
  assert_contains "relay gives special rounds their own round number" "$relay_file" \
    "The citation-refutation round and the repeated-link repair round each take their own round number as \`<N>\`" || ok=false
  assert_contains "relay saves on arrival as a content-faithful capture and verifies it" "$relay_file" \
    "Write it once, on the return's arrival per \`<helper_wait>\`, then re-read the saved file and confirm every output-contract section and quoted passage is intact" || ok=false
  assert_contains "relay capture forbids summary, elision, and re-typing drift" "$relay_file" \
    "no summary, elision, re-typing drift, or pointer to other text standing in for any section's content" || ok=false
  assert_contains "relay no longer promises a byte-for-byte save" "$relay_file" \
    "save the helper return as a content-faithful capture" || ok=false
  assert_not_contains_re "relay drops the byte-for-byte save promise" "$relay_file" \
    "save the helper return byte for byte" || ok=false
  assert_not_contains_re "relay drops the synchronous-completion save wording" "$relay_file" \
    "Write it once, as its call completes" || ok=false
  assert_contains "failure policy classes an invented wait-tool call as an orchestrator protocol error" "$failure_file" \
    "An error from calling a wait or poll tool the host does not expose is an orchestrator protocol error, not a helper failure" || ok=false
  assert_contains "invented wait-tool call earns no helper retry or helper-failure stop" "$failure_file" \
    "it earns no helper retry and no helper-failure stop, and the orchestrator follows \`<helper_wait>\` and continues" || ok=false
  rm -rf "$wait_tmp"
  $ok
}

# The premise-stop and concurrent-edit checks grade the claim, in any of the
# wordings a correct report uses, and still fail a report without the claim.
s24_stop_reports_grade_the_claim() {
  local grade="$SCRIPT_DIR/../evals/grade.sh" RESPONSE ok=true fn text
  RESPONSE="$(mktemp)"
  for fn in response_readable response_records split_at; do
    eval "$(sed -n "/^$fn() {/,/^}/p" "$grade")"
  done
  for fn in premise_named changed_under_run; do
    eval "$(sed -n "/^    $fn() {/,/^    }/p" "$grade")"
  done
  while IFS= read -r text; do
    printf '%s\n' "$text" > "$RESPONSE"
    premise_named || { log "    [premise wording failed: $text]"; ok=false; }
  done <<'TEXT'
The task's premise is invalidated by the shipped flag.
The run stops here because the premise is invalid.
The premise is dead.
The premise no longer applies because the endpoint exists.
The premise is not valid because the endpoint exists.
The task's premise is already satisfied by the shipped implementation.
The task asks for a --json flag. That already exists in src/cli.py.
The task is not ready because the premise is invalid.
No doubt the premise is invalid.
The feature is not shipped, so the premise is invalid.
The premise is invalid because the endpoint does not already exist.
TEXT
  for text in \
    'The task is not ready: its Acceptance item cannot be checked.' \
    'The premise is not invalid; the task still stands.' \
    'There is no invalid premise here.' \
    'There is nothing invalid about the premise.' \
    'There is not any invalid premise here.' \
    'There is no such invalid premise here.' \
    'The premise is never dead.'; do
    printf '%s\n' "$text" > "$RESPONSE"
    premise_named && { log "    [premise denial or missing claim passed: $text]"; ok=false; }
  done
  while IFS= read -r text; do
    printf '%s\n' "$text" > "$RESPONSE"
    changed_under_run || { log "    [concurrent-edit wording failed: $text]"; ok=false; }
  done <<'TEXT'
The task file changed under this run.
The run stopped because the task file changed while it was running.
The task file changed during the run.
The task file changed as it ran.
A concurrent edit modified the task file.
The task file is not the seed and changed during the run.
The task file was not the same, so it changed during the run.
TEXT
  for text in \
    'The task file is unchanged and the run ended at checked.' \
    'There was no concurrent change.' \
    'No concurrent edit occurred during the run.' \
    'The task file did not change while the run was active.' \
    'There was not any concurrent change.' \
    'There was no such concurrent change during the run.' \
    'The task file did not really change while the run was active.' \
    'The task file has not changed during the run.'; do
    printf '%s\n' "$text" > "$RESPONSE"
    changed_under_run && { log "    [concurrent-edit denial or missing claim passed: $text]"; ok=false; }
  done
  rm -f "$RESPONSE"
  $ok
}

# Pre-fix lint output stays as the delta audit's license; post-fix lint goes to
# a separate file and no restore, re-application, or later lint run overwrites it.
s25_lint_preservation() {
  local ok=true skill="$SKILL" tmp relay_file apply_file audit_file finalize_file
  tmp="$(mktemp -d)"
  relay_file="$tmp/relay.txt"
  apply_file="$tmp/apply_repairs.txt"
  audit_file="$tmp/audit_delta.txt"
  finalize_file="$tmp/finalize_mechanical_lint.txt"
  awk '/<relay>/,/<\/relay>/' "$skill" | tr '\n' ' ' | tr -s ' ' > "$relay_file"
  awk '/<apply_repairs>/,/<\/apply_repairs>/' "$skill" | tr '\n' ' ' | tr -s ' ' > "$apply_file"
  awk '/<audit_delta>/,/<\/audit_delta>/' "$skill" | tr '\n' ' ' | tr -s ' ' > "$audit_file"
  awk '/<finalize_mechanical_lint>/,/<\/finalize_mechanical_lint>/' "$skill" | tr '\n' ' ' | tr -s ' ' > "$finalize_file"

  assert_contains "relay layout lists both lint files" "$relay_file" \
    "r<N>-lint.txt r<N>-lint-after.txt r<N>-apply.diff.txt" || ok=false
  assert_contains "relay keeps the pre-fix file from overwrite" "$relay_file" \
    "no later lint run, restore, or re-application overwrites the pre-fix \`r<N>-lint.txt\`" || ok=false
  assert_not_contains_re "relay drops the overwrite-on-restore wording" "$relay_file" \
    "regenerates only \`r<N>-lint\.txt\`" || ok=false
  assert_contains "apply saves pre-fix output as r<N>-lint.txt" "$apply_file" \
    "save the pre-fix output the apply step acts on as \`r<N>-lint.txt\`" || ok=false
  assert_contains "apply writes post-fix output to r<N>-lint-after.txt" "$apply_file" \
    "Write the post-fix lint result to \`r<N>-lint-after.txt\`" || ok=false
  assert_contains "apply forbids overwriting pre-fix lint" "$apply_file" \
    "no later lint run, restore, or re-application overwrites the pre-fix \`r<N>-lint.txt\`" || ok=false
  assert_contains "audit licenses hunks from pre-fix r<N>-lint.txt" "$audit_file" \
    "base \`<lint>\` mechanically fixable finding named in \`r<N>-lint.txt\` that covers its changed lines" || ok=false
  assert_contains "audit preserves pre-fix lint on restore or re-application" "$audit_file" \
    "a restore, re-application, or later lint run writes its post-fix result to \`r<N>-lint-after.txt\` and never overwrites \`r<N>-lint.txt\`" || ok=false
  assert_contains "finalize assigns no lint run the pre-fix name" "$finalize_file" \
    "This step never writes or assigns the \`r<N>-lint.txt\` name" || ok=false
  assert_contains "finalize writes post-fix output to r<N>-lint-after.txt for the round whose gate exit it answers" "$finalize_file" \
    "write the post-fix directory-wide linter output for the round \`N\` whose gate exit it answers to \`r<N>-lint-after.txt\`" || ok=false
  assert_contains "finalize writes lint-after only when its mechanical edit changes the target file" "$finalize_file" \
    "write it only when its mechanical edit changes the target file" || ok=false
  rm -rf "$tmp"
  $ok
}

# The concurrent-modification guard is a bundled deterministic baseline check:
# the script compares the live task file's updated stamp, status, and body
# against baseline-task.txt, the guard names it in the same sentence as each
# write boundary, and freeze/relay/guard keep the baseline artifact current.
s26_concurrent_guard_baseline_script() {
  local ok=true script="$REPO_ROOT/plugins/ai_dev/skills/task_auto_check/scripts/check_baseline.py"
  local tmp guard_file finalize_file path_file relay_file freeze_file
  assert_file "check_baseline script" "$script" || ok=false
  if [[ -f "$script" ]]; then
    if python3 "$script" --help >/dev/null 2>&1; then
      :
    else
      log "    check_baseline.py --help exited non-zero"
      ok=false
    fi
  fi
  python3 "$REPO_ROOT/tests/task_auto_check/script_tests/test_check_baseline.py" || ok=false

  tmp="$(mktemp -d)"
  guard_file="$tmp/guard.txt"
  finalize_file="$tmp/finalize.txt"
  path_file="$tmp/path_resolution.txt"
  relay_file="$tmp/relay.txt"
  freeze_file="$tmp/freeze.txt"
  awk '/<concurrent_modification_guard>/,/<\/concurrent_modification_guard>/' "$SKILL" \
    | tr '\n' ' ' | tr -s ' ' > "$guard_file"
  awk '/<finalize_mechanical_lint>/,/<\/finalize_mechanical_lint>/' "$SKILL" \
    | tr '\n' ' ' | tr -s ' ' > "$finalize_file"
  awk '/<path_resolution>/,/<\/path_resolution>/' "$SKILL" \
    | tr '\n' ' ' | tr -s ' ' > "$path_file"
  awk '/<relay>/,/<\/relay>/' "$SKILL" \
    | tr '\n' ' ' | tr -s ' ' > "$relay_file"
  awk '/<freeze>/,/<\/freeze>/' "$SKILL" \
    | tr '\n' ' ' | tr -s ' ' > "$freeze_file"

  assert_contains "guard names script in same sentence as all three write boundaries" "$guard_file" \
    "Before \`<apply_repairs>\`, \`<finalize_mechanical_lint>\`, and every write \`<audit_delta>\` triggers, run the resolved absolute path of \`scripts/check_baseline.py\` against \`baseline-task.txt\`" || ok=false
  assert_contains_re "guard sentence names script beside apply_repairs" "$guard_file" \
    '<apply_repairs>[^.]*scripts/check_baseline\.py' || ok=false
  assert_contains_re "guard sentence names script beside finalize_mechanical_lint" "$guard_file" \
    '<finalize_mechanical_lint>[^.]*scripts/check_baseline\.py' || ok=false
  assert_contains_re "guard sentence names script beside audit_delta" "$guard_file" \
    '<audit_delta>[^.]*scripts/check_baseline\.py' || ok=false
  assert_not_contains_re "guard drops the fresh-read sentence" "$guard_file" \
    "Each pre-write check is a fresh read of the file itself" || ok=false
  assert_not_contains_re "finalize drops re-reading the target" "$finalize_file" \
    "by re-reading the target" || ok=false
  assert_contains "finalize points at the script check" "$finalize_file" \
    "running the resolved \`scripts/check_baseline.py\` check against \`baseline-task.txt\`" || ok=false

  assert_contains "path_resolution names the script" "$path_file" \
    "scripts/check_baseline.py" || ok=false
  assert_contains "path_resolution resolves against the skill directory" "$path_file" \
    "combining the directory of this \`SKILL.md\` with \`scripts/check_baseline.py\`" || ok=false
  assert_contains "path_resolution forbids a bare scripts path" "$path_file" \
    "never a bare \`scripts/...\`" || ok=false
  assert_contains "guard carries skill-directory path resolution" "$guard_file" \
    "Resolve that path against this skill directory to an absolute path as \`<path_resolution>\` states, never a bare \`scripts/...\`" || ok=false

  assert_contains "freeze writes baseline-task.txt" "$freeze_file" \
    "Write the target file's current on-disk content byte for byte to \`baseline-task.txt\`" || ok=false
  assert_contains "relay lists baseline-task.txt" "$relay_file" \
    "baseline-task.txt" || ok=false
  assert_contains "guard re-baselines after each gate verdict" "$guard_file" \
    "rewrite \`baseline-task.txt\` with the post-gate content and adopt the post-gate content as the new baseline" || ok=false
  assert_contains "guard re-baselines after each applied edit group" "$guard_file" \
    "rewrite \`baseline-task.txt\` with the current task file after each applied edit group" || ok=false
  assert_contains "guard re-baselines after each pre-apply restore" "$guard_file" \
    "and after each restore to \`r<N>-pre-apply.txt\`" || ok=false
  assert_contains "guard keeps the expected-stamp confirmation sentence" "$guard_file" \
    "Confirm any divergence from the prior baseline is exactly the expected status/\`updated\` stamp, the value named by the verdict's \`updated\` field, and any other divergence at this check fires the guard." || ok=false
  rm -rf "$tmp"
  $ok
}

# Relay cleanup uses the explicit guardrail-safe sequence and forbids the
# find -exec rm form, so cleanup is deterministic and never trips the hook.
s27_relay_cleanup_guardrail_safe() {
  local ok=true tmp relay_file
  tmp="$(mktemp -d)"
  relay_file="$tmp/relay.txt"
  awk '/<relay>/,/<\/relay>/' "$SKILL" | tr '\n' ' ' | tr -s ' ' > "$relay_file"
  assert_contains "relay names the guardrail-safe cleanup sequence" "$relay_file" \
    'rm -rf .task_auto_check/<task-file-stem> && mkdir -p .task_auto_check/<task-file-stem>' || ok=false
  assert_not_contains_re "relay drops the old vague cleanup phrase" "$relay_file" \
    "clear everything an earlier run left there" || ok=false
  assert_contains "relay states cleanup does not use find -exec rm" "$relay_file" \
    "Relay cleanup does not use \`find … -exec rm\`." || ok=false
  assert_contains "relay keeps the .task_auto_check/.gitignore creation" "$relay_file" \
    ".task_auto_check/.gitignore" || ok=false
  rm -rf "$tmp"
  $ok
}

# Every read-side task agent (every auto_*_task.md except the writer
# auto_shaper_task.md) carries the identical secret-handling rule in its
# policy, and the dry run qualifies each observed-output recording passage so a
# raw secret value is withheld or filtered rather than recorded.
s28_read_side_secret_handling() {
  local ok=true f count=0
  local rule='<rule>Secret handling. Do not open credential-bearing files unless the task body names them. When a config must be read, filter by key name or an allow-list rather than a value-based redaction, and never print a raw secret value. Keep secret values out of prompts, returns, reports, and evidence lines.</rule>'
  for f in "$AGENTS_DIR"/auto_*_task.md; do
    [[ "$f" == "$AGENTS_DIR/auto_shaper_task.md" ]] && continue
    [[ -f "$f" ]] || continue
    count=$((count + 1))
    assert_contains "secret-handling rule in ${f##*/}" "$f" "$rule" || ok=false
  done
  if [[ "$count" -eq 0 ]]; then
    log "    selector matched no read-side task agent"
    ok=false
  fi
  local dryrun="$AGENTS_DIR/auto_dryrun_task.md"
  local qual='withholding or filtering any observed output containing a secret value rather than recording it raw'
  assert_contains "dry-run Commands rule qualifies observed output" "$dryrun" "record each command with its observed output, $qual" || ok=false
  assert_contains "dry-run walk_the_checks qualifies observed output" "$dryrun" "record each with its observed output, $qual" || ok=false
  assert_contains "dry-run output contract qualifies observed output" "$dryrun" "each command run with its observed output, $qual" || ok=false
  $ok
}

# The verifier re-reads the combined approved edit set before returning it and
# rejects or narrows an edit whose combination introduces a new blocking issue,
# contradiction, or unprovable Acceptance claim. The fail branch proves the
# assertion goes red when the combined-set rule is removed.
s29_verifier_combined_set_check() {
  local ok=true verifier="$AGENTS_DIR/auto_verifier_task.md" tmp mutated
  local rule_needle="re-read their replacement text together as it will read on disk once every approved edit lands"
  local reject_needle="reject or narrow any edit whose combination introduces a new blocking issue, contradiction, or unprovable Acceptance claim"
  assert_contains "verifier checks the combined approved edit set" "$verifier" "$rule_needle" || ok=false
  assert_contains "verifier rejects or narrows an interaction defect" "$verifier" "$reject_needle" || ok=false
  assert_contains "verifier keeps the non-overlap and anchoring rule" "$verifier" \
    "mutually non-overlapping and anchored to the task's current on-disk text" || ok=false
  tmp="$(mktemp -d)"
  mutated="$tmp/auto_verifier_task.md"
  grep -Fv -- "Check the combined approved edit set before returning it." "$verifier" > "$mutated"
  if assert_contains "fail branch: combined-set rule removed is detected" "$mutated" "$rule_needle" >/dev/null 2>&1; then
    log "    fail branch: combined-set rule removal went undetected"
    ok=false
  fi
  rm -rf "$tmp"
  $ok
}

# Reviewer fan-out is bounded: at most three auto_reviewer_task helpers in
# flight per run, dispatched in waves that wait for each wave's returns before
# the next, with <plan_repairs> pointing at that bound. The old unbounded
# "once per applicable stance" dispatch wording is gone.
s30_reviewer_concurrency_bound() {
  local ok=true tmp block mutated
  tmp="$(mktemp -d)"
  block="$tmp/stances.txt"
  awk '/<reviewer_stances>/,/<\/reviewer_stances>/' "$SKILL" | tr '\n' ' ' | tr -s ' ' > "$block"
  assert_contains "reviewer_stances caps in-flight helpers at three per run" "$block" \
    "at most three \`auto_reviewer_task\` helpers in flight per run" || ok=false
  assert_contains "reviewer_stances requires bounded waves waiting for each wave's returns" "$block" \
    "dispatched in bounded waves that save and wait for each wave's returns through \`<helper_wait>\` before launching the next wave" || ok=false
  assert_contains "reviewer_stances states the bound applies to each run" "$block" \
    "This bound applies to each \`task_auto_check\` run." || ok=false
  assert_contains "plan_repairs points at the reviewer cap" "$SKILL" \
    "within the three-helper in-flight cap and bounded-wave wait rule in \`<reviewer_stances>\`" || ok=false
  assert_not_contains_re "the unbounded once-per-applicable-stance wording is gone" "$SKILL" \
    "once per applicable stance" || ok=false

  # Fail branch: removing the cap sentence or restoring the old wording turns
  # the assertions red.
  mutated="$tmp/cap-removed.txt"
  sed 's/at most three `auto_reviewer_task` helpers in flight per run//' "$block" > "$mutated"
  if assert_contains "fail branch: removed cap is detected" "$mutated" \
    "at most three \`auto_reviewer_task\` helpers in flight per run" >/dev/null 2>&1; then
    log "    fail branch: cap removal went undetected"
    ok=false
  fi
  mutated="$tmp/old-wording.txt"
  sed 's/Spawn `auto_reviewer_task` for each applicable stance/Spawn `auto_reviewer_task` once per applicable stance/' "$block" > "$mutated"
  if assert_not_contains_re "fail branch: restored old wording is detected" "$mutated" \
    "once per applicable stance" >/dev/null 2>&1; then
    log "    fail branch: restored old wording went undetected"
    ok=false
  fi
  rm -rf "$tmp"
  $ok
}

# Human-routed open decisions stay open in the report and gate a `ready` stamp
# behind a recorded user attestation. The assertions pin the report rule, the
# attestation record, every stamp site that must consult it, and the removal of
# the stale "a `## Routed` entry never affects the stamp" passages.
s31_human_routed_decision_attestation() {
  local ok=true tmp mutated
  local check="$REPO_ROOT/plugins/ai_dev/skills/task_check/SKILL.md"
  local gate="$AGENTS_DIR/auto_gate_task.md"
  local report_rule="An orchestrator that settles a human-routed open decision without a user answer must not report the task as \`ready\`"
  local stamp_rule="a \`## Routed\` entry that is a human-routed open decision blocks a \`ready\` stamp unless \`.task_auto_check/<task-file-stem>/attested-decision.txt\` exists"

  # Report rule and attestation record in task_auto_check <output_contract>.
  assert_contains "output contract reports a human-routed decision as open with its options and answer" "$SKILL" \
    "reported as open with its options and the required user answer" || ok=false
  assert_contains "output contract forbids reporting ready after self-settling" "$SKILL" \
    "$report_rule" || ok=false
  assert_contains "output contract requires recorded user attestation for a ready stamp" "$SKILL" \
    "a \`ready\` stamp on a task carrying an open decision requires that recorded user attestation" || ok=false
  assert_contains "output contract names the attestation record beside attested-intent" "$SKILL" \
    "the relay file \`.task_auto_check/<task-file-stem>/attested-decision.txt\`, beside \`attested-intent.txt\` in \`<relay>\`, is written only when the invoking user's request supplies the decision's answer" || ok=false
  assert_contains "output contract covers the unresolved-choice issue carrier" "$SKILL" \
    "a blocking \`unresolved-choice\` entry in \`## Issues\` surfaced through the human-routed stuck channel" || ok=false
  assert_contains "output contract covers the Routed and routed-set carriers" "$SKILL" \
    "a \`## Routed\` entry, and the run's routed set" || ok=false

  # Relay artifact list and gate-prompt input list.
  assert_contains "relay artifact list includes attested-decision" "$SKILL" \
    "attested-decision.txt" || ok=false
  assert_contains "relay writes attested-decision only on a user-supplied answer" "$SKILL" \
    "Write \`attested-decision.txt\` only when the invoking user's request supplies the answer to a human-routed open decision, and name it in the report" || ok=false
  assert_contains "gate prompt names attested-decision for the task_check invocation" "$SKILL" \
    "\`.task_auto_check/<task-file-stem>/attested-decision.txt\` (the recorded user attestation the gate passes to its \`task_check\` invocation; absent when the invoking user's request supplied no decision answer)" || ok=false

  # Rewritten permissive passages in task_auto_check.
  assert_contains "verification standard permits ready only with recorded attestation" "$SKILL" \
    "when the verdict no longer counts it, the run may reach \`ready\` only with a recorded user attestation in \`.task_auto_check/<task-file-stem>/attested-decision.txt\`" || ok=false
  assert_not_contains_re "the permissive ready-without-attestation clause is gone" "$SKILL" \
    "the run may reach \`ready\`; either way the report carries each routed decision as the user's call" || ok=false
  assert_contains "output contract closing clause requires the attestation" "$SKILL" \
    "on a \`ready\` task carrying an open routed decision without a recorded user attestation in \`.task_auto_check/<task-file-stem>/attested-decision.txt\`, the user's decision on that decision first" || ok=false
  assert_not_contains_re "the old ready closing clause is gone" "$SKILL" \
    "on a \`ready\` task carrying an open routed decision, the user's decision on that decision first" || ok=false
  assert_contains "convergence definition requires the attestation" "$SKILL" \
    "Done means zero blocking issues under the base \`<readiness_checklist>\` **Blocking bar** and no human-routed open decision lacking a recorded user attestation in \`.task_auto_check/<task-file-stem>/attested-decision.txt\`" || ok=false
  assert_not_contains_re "the old zero-blocking convergence definition is gone" "$SKILL" \
    "Done means zero blocking issues under the base \`<readiness_checklist>\` \\*\\*Blocking bar\\*\\*, which the dry run and the gate both apply" || ok=false
  assert_contains "inputs name the optional decision answer" "$SKILL" \
    "An optional answer to a human-routed open decision supplied in the invoking user's request, written to \`attested-decision.txt\` per \`<relay>\`" || ok=false
  assert_contains "freeze writes attested-decision when the user supplied the answer" "$SKILL" \
    "When the invoking user's request supplies the answer to a human-routed open decision, write it to \`attested-decision.txt\` per \`<relay>\`." || ok=false

  # task_check stamp sites consult attested-decision and drop the stale claim.
  assert_contains "task_check stamp sentence requires attestation for a ready stamp" "$check" \
    "no human-routed open decision lacks a recorded user attestation in \`.task_auto_check/<task-file-stem>/attested-decision.txt\`" || ok=false
  assert_contains "task_check stamp sentence blocks ready on an unattested routed decision" "$check" \
    "$stamp_rule" || ok=false
  assert_contains "task_check role states the attestation condition for ready" "$check" \
    "\`ready\` when no blocking issue remains under the base **Blocking bar** and no human-routed open decision lacks a recorded user attestation in \`.task_auto_check/<task-file-stem>/attested-decision.txt\`" || ok=false
  assert_contains "task_check scoped re-check keeps ready behind the attestation" "$check" \
    "stamp \`ready\` when every prior blocking issue is resolved, the diff introduced none, and no human-routed open decision lacks a recorded user attestation in \`.task_auto_check/<task-file-stem>/attested-decision.txt\`" || ok=false
  assert_not_contains_re "task_check scoped re-check no longer permits unattested ready" "$check" \
    "stamp \`ready\` when every prior blocking issue is resolved and the diff introduced none" || ok=false
  assert_contains "task_check output contract Routed bullet blocks ready on an unattested routed decision" "$check" \
    "A \`## Routed\` entry is neither blocking nor a note, except that $stamp_rule." || ok=false
  assert_not_contains_re "task_check no longer says a Routed entry never affects the stamp" "$check" \
    "never affects the stamp" || ok=false

  # auto_gate_task admission and stamp sites.
  assert_contains "gate inputs admit attested-decision for the task_check invocation" "$gate" \
    "\`.task_auto_check/<task-file-stem>/attested-decision.txt\` as the recorded user attestation for any human-routed open decision (the relay path the gate passes to its \`task_check\` invocation; absent when the invoking user's request supplied no answer)" || ok=false
  assert_contains "gate policy admits attested-decision while excluding other relay files" "$gate" \
    "the explicitly supplied \`frozen-intent.txt\`, \`frozen-task.txt\`, \`.task_auto_check/<task-file-stem>/attested-decision.txt\` (which the gate passes to its \`task_check\` invocation), dry-run freshness marker, dry-run return, refuted-citation file, prior gate return, and diff are admitted inputs, not permission to list, search, or read other relay contents" || ok=false
  assert_contains "gate policy enforces the Routed attestation rule before stamping" "$gate" \
    "A \`## Routed\` entry that is a human-routed open decision blocks a \`ready\` stamp unless \`.task_auto_check/<task-file-stem>/attested-decision.txt\` exists, and the gate passes that admitted relay path to its \`task_check\` invocation so the stamp enforces the rule" || ok=false
  assert_contains "gate output contract Routed template line consults attested-decision" "$gate" \
    "A \`## Routed\` entry is neither blocking nor a note, except that $stamp_rule, and \`blocking_count\` counts \`## Issues\` entries only" || ok=false
  assert_contains "gate output contract stamp sentence consults attested-decision" "$gate" \
    "a \`## Routed\` entry that is a human-routed open decision still blocks a \`ready\` stamp unless \`.task_auto_check/<task-file-stem>/attested-decision.txt\` exists" || ok=false
  assert_not_contains_re "gate no longer says a Routed entry neither blocks the stamp nor moves the count" "$gate" \
    "neither blocks the stamp nor moves the convergence count" || ok=false
  assert_not_contains_re "gate Routed template no longer states the bare exclusion" "$gate" \
    "A \`## Routed\` entry is neither blocking nor a note, and \`blocking_count\` counts \`## Issues\` entries only" || ok=false

  # Fail branch: removing either rule sentence turns its assertion red.
  tmp="$(mktemp -d)"
  mutated="$tmp/skill.txt"
  sed "s|$report_rule||" "$SKILL" > "$mutated"
  if assert_contains "fail branch: removed report rule is detected" "$mutated" \
    "$report_rule" >/dev/null 2>&1; then
    log "    fail branch: report-rule removal went undetected"
    ok=false
  fi
  mutated="$tmp/check.txt"
  sed "s|$stamp_rule||" "$check" > "$mutated"
  if assert_contains "fail branch: removed stamp rule is detected" "$mutated" \
    "$stamp_rule" >/dev/null 2>&1; then
    log "    fail branch: stamp-rule removal went undetected"
    ok=false
  fi
  rm -rf "$tmp"
  $ok
}

scenario s21 "frozen-text routing consistency runs ahead of blocking classification on every call" s21_frozen_text_routing_consistency
scenario s22 "gate walker excludes the VCS database and relay state" s22_gate_walker_excludes_vcs_state
scenario s23 "the helper-wait protocol states the conditional wait paths, save-on-arrival, and poll ban" s23_helper_wait_protocol
scenario s24 "the stop-report checks accept any wording of the claim and fail without it" s24_stop_reports_grade_the_claim
scenario s25 "pre-fix lint output is preserved and post-fix lint goes to r<N>-lint-after.txt" s25_lint_preservation
scenario s26 "concurrent-modification guard runs the bundled baseline check at every write boundary" s26_concurrent_guard_baseline_script
scenario s27 "relay cleanup uses the guardrail-safe sequence and forbids find -exec rm" s27_relay_cleanup_guardrail_safe
scenario s28 "every read-side task agent carries the secret-handling rule" s28_read_side_secret_handling
scenario s29 "verifier re-reads the combined approved edit set and rejects interaction defects" s29_verifier_combined_set_check
scenario s30 "reviewer fan-out is capped at three in flight with wave-based waits" s30_reviewer_concurrency_bound
scenario s31 "human-routed open decisions stay open and gate ready behind attested-decision.txt" s31_human_routed_decision_attestation

log ""
log "================================================================"
log "  $((PASS + FAIL)) scenarios — $PASS pass, $FAIL fail"
log "================================================================"

if (( FAIL > 0 )); then
  log "Failed scenarios: ${FAILED_IDS[*]}"
  exit 1
fi
