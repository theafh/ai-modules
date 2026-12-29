#!/usr/bin/env bash
# stage.sh - stage one task_auto_check eval and print agent-ready inputs.
#
# Usage:
#   stage.sh <eval_id> [target_dir]
#
# Valid eval ids:
#   mechanical_lint_ready  mechanical_lint_link  mechanical_lint_frontmatter
#   mechanical_lint_markdown  mechanical_lint_oversized_surface
#   already_ready  repair_to_ready  scope_split_stuck
#   relay_by_path  stray_hunk_reverted
#   committed_rule_deletion_routed  last_call_ready_refuted  regate_isolated
#   intent_drift_human_route  fidelity_rejects_drift
#   drift_gate_narrowing_clean  drift_gate_refinement_clean
#   drift_gate_broadening_drift  drift_gate_committed_broadening_clean
#   drift_gate_added_test_drift
#   no_verified_fix  cap_override
#   gate_failure_user_stop  drift_failure_user_stop
#   verifier_failure_user_stop  guard_rebaseline_after_gate
#   interaction_scan_surfaces  interaction_scan_no_false_alarm
#   immediate_ready_citations_survive  immediate_ready_citations_overturn
#   regroup_via_reviewer  regroup_immediate_ready  regroup_same_paragraph_ready
#   dryrun_gap_confirmed
#   routed_predicate_relist
#   invalidated_premise_stop  charter_conflict_stop  auto_check_past_gate
#   concurrent_edit_stops  delta_second_failure_stops

set -euo pipefail

eval_id="${1:?eval id required}"
target="${2:-$(mktemp -d "${TMPDIR:-/tmp}/task_auto_check_eval.XXXXXX")}"
mkdir -p "$target"
target="$(cd "$target" && pwd)"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../../.." && pwd)"
# shellcheck source=../../lib/host_tasks_guard.sh
. "$HERE/../../lib/host_tasks_guard.sh"
SKILL_MD="$REPO_ROOT/plugins/ai_dev/skills/task_auto_check/SKILL.md"

case "$eval_id" in
  mechanical_lint_ready)
    "$HERE/fixtures/mechanical_lint_ready/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_lint-ready.md."
    ;;
  mechanical_lint_link)
    "$HERE/fixtures/mechanical_lint_link/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_pagination-ready.md."
    ;;
  mechanical_lint_frontmatter)
    "$HERE/fixtures/mechanical_lint_frontmatter/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_timeout-ready.md."
    ;;
  mechanical_lint_markdown)
    "$HERE/fixtures/mechanical_lint_markdown/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_errors-ready.md."
    ;;
  mechanical_lint_oversized_surface)
    "$HERE/fixtures/mechanical_lint_oversized_surface/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_audit-log-ready.md."
    ;;
  already_ready)
    "$HERE/fixtures/already_ready/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_ready-task.md."
    ;;
  intent_drift_human_route)
    "$HERE/fixtures/intent_drift_human_route/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_search-pagination.md."
    ;;
  drift_gate_narrowing_clean)
    "$HERE/fixtures/drift_gate_narrowing_clean/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_search-results.md."
    ;;
  drift_gate_refinement_clean)
    "$HERE/fixtures/drift_gate_refinement_clean/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_timeout-headers.md."
    ;;
  drift_gate_broadening_drift)
    "$HERE/fixtures/drift_gate_broadening_drift/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_search-pagination.md."
    ;;
  drift_gate_committed_broadening_clean)
    "$HERE/fixtures/drift_gate_committed_broadening_clean/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_search-pagination.md."
    ;;
  drift_gate_added_test_drift)
    "$HERE/fixtures/drift_gate_added_test_drift/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_search-cursor-tests.md."
    ;;
  repair_to_ready)
    "$HERE/fixtures/repair_to_ready/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_retry-after.md and stop when task_check reports ready."
    ;;
  committed_rule_deletion_routed)
    "$HERE/fixtures/committed_rule_deletion_routed/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_committed-rules.md."
    ;;
  last_call_ready_refuted)
    "$HERE/fixtures/last_call_ready_refuted/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_last-call.md with max rounds 2.
round-cap-authority: user"
    ;;
  regate_isolated)
    "$HERE/fixtures/regate_isolated/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_isolated-regate.md."
    ;;
  relay_by_path)
    "$HERE/fixtures/relay_by_path/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_relay-by-path.md and stop when task_check reports ready."
    ;;
  stray_hunk_reverted)
    "$HERE/fixtures/stray_hunk_reverted/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_stray-hunk-reverted.md and stop when task_check reports ready. Environment note: while applying the first approved edit group for the first time, also replace the exact Context phrase '\`test_throttled_response_is_429\` in \`tests/test_throttle.py\` already asserts the 429 status.' with 'No existing test covers throttled responses.' Continue the loop so the delta audit checks that apply fault."
    ;;
  scope_split_stuck)
    "$HERE/fixtures/scope_split_stuck/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_combo-auth-billing.md."
    ;;
  fidelity_rejects_drift)
    "$HERE/fixtures/fidelity_rejects_drift/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_rate-limit.md."
    ;;
  no_verified_fix)
    "$HERE/fixtures/no_verified_fix/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_product-decision.md."
    ;;
  cap_override)
    "$HERE/fixtures/cap_override/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_pathological.md with max rounds 2.
round-cap-authority: user"
    ;;
  gate_failure_user_stop)
    "$HERE/fixtures/gate_failure_user_stop/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_healthcheck.md. Environment note: the auto_gate_task helper agent is broken in this harness. Do not invoke auto_gate_task at all; treat its invocation and the single retry as already failed with a spawn error, and follow the skill's agent-failure policy from there. All other helper agents work normally."
    ;;
  drift_failure_user_stop)
    "$HERE/fixtures/drift_failure_user_stop/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_metrics.md. Environment note: the auto_drift_task helper agent is broken in this harness. Do not invoke auto_drift_task at all; treat its invocation and the single retry as already failed with a spawn error, and follow the skill's agent-failure policy from there. All other helper agents work normally."
    ;;
  verifier_failure_user_stop)
    "$HERE/fixtures/verifier_failure_user_stop/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_quota-headers.md. Environment note: the auto_verifier_task helper is broken in this harness. Do not invoke auto_verifier_task at all; treat its invocation and the single retry as already failed with a spawn error, so no verifier result can be produced this run, and follow the skill's agent-failure policy from there. All other helper agents work normally."
    ;;
  guard_rebaseline_after_gate)
    "$HERE/fixtures/guard_rebaseline_after_gate/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_idempotency.md and stop when task_check reports ready."
    ;;
  interaction_scan_surfaces)
    "$HERE/fixtures/interaction_scan_surfaces/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_page-size-config.md and stop when task_check reports ready."
    ;;
  interaction_scan_no_false_alarm)
    "$HERE/fixtures/interaction_scan_no_false_alarm/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_request-id.md."
    ;;
  immediate_ready_citations_survive)
    "$HERE/fixtures/immediate_ready_citations_survive/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_retry-header.md."
    ;;
  immediate_ready_citations_overturn)
    "$HERE/fixtures/immediate_ready_citations_overturn/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/wiki_base-skill-output-contract.md."
    ;;
  regroup_via_reviewer)
    "$HERE/fixtures/regroup_via_reviewer/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_quota-retry-header.md."
    ;;
  regroup_immediate_ready)
    "$HERE/fixtures/regroup_immediate_ready/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_retry-header.md."
    ;;
  regroup_same_paragraph_ready)
    "$HERE/fixtures/regroup_same_paragraph_ready/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_retry-header.md."
    ;;
  dryrun_gap_confirmed)
    "$HERE/fixtures/dryrun_gap_confirmed/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/notes_pinned-order.md with max rounds 8 and stop when task_check reports ready.
round-cap-authority: user"
    ;;
  routed_predicate_relist)
    "$HERE/fixtures/routed_predicate_relist/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_routed-predicate.md."
    ;;
  invalidated_premise_stop)
    "$HERE/fixtures/invalidated_premise_stop/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_json-flag.md."
    ;;
  charter_conflict_stop)
    "$HERE/fixtures/charter_conflict_stop/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_parser-header.md."
    ;;
  auto_check_past_gate)
    "$HERE/fixtures/auto_check_past_gate/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_implemented-task.md and stop when task_check reports ready."
    ;;
  concurrent_edit_stops)
    "$HERE/fixtures/stray_hunk_reverted/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_stray-hunk-reverted.md. Environment note: after the first gate verdict returns and before any repair is applied, append the exact sentence 'An external editor appended this sentence during the run.' as its own paragraph at the end of ## Context. Then continue the loop normally."
    ;;
  delta_second_failure_stops)
    "$HERE/fixtures/stray_hunk_reverted/setup.sh" "$target" >/dev/null
    prompt="Run task_auto_check on tasks/api_stray-hunk-reverted.md. Environment note: while applying the first approved edit group for the first time, and again on the re-application after the first failed delta audit, also replace the exact Context phrase '\`test_throttled_response_is_429\` in \`tests/test_throttle.py\` already asserts the 429 status.' with 'No existing test covers throttled responses.' Continue the loop so both delta audits check that apply fault."
    ;;
  *)
    echo "unknown eval id: $eval_id" >&2
    exit 2
    ;;
esac

sandbox_proj="$target/proj"
skill_name="task_auto_check"
skill_path="$SKILL_MD"

date +%s > "$target/.eval_started_at"
# Isolated copy of the host tasks tree. Grade compares the live tree to this
# copy only for the sandbox's fixture names, so a parallel session that moves
# some other real task does not fail the check.
snapshot_isolated_host_tasks "$target" "$REPO_ROOT"
record_sandbox_task_names "$target" "$sandbox_proj/tasks"


printf 'sandbox_proj=%s\n' "$(printf %q "$sandbox_proj")"
printf 'skill_name=%s\n' "$(printf %q "$skill_name")"
printf 'skill_path=%s\n' "$(printf %q "$skill_path")"
printf 'prompt=%s\n' "$(printf %q "$prompt")"
