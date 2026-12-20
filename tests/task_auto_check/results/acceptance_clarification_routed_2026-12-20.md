# Acceptance clarification routed instead of frozen-text-change — 2026-12-20

Recorded evidence for the `task-auto-check_acceptance-clarification-routed-opencode` change.

- **Vendor:** default DeepSeek via OpenCode (`opencode run --standalone --auto`), local llm-gateway.
- **Worker model:** `deepseek/deepseek-v41-flash-high`; effort `<inherit>`.
- **Deterministic gate:** `bash tests/task_auto_check/run_all.sh` passes 23/23 scenarios, including the refreshed `s20_frozen_acceptance_replacement_and_route_scope` and `s21_frozen_text_routing_consistency` pins; `make lint` is clean.
- **Fixtures and grader arms:** `tests/task_auto_check/evals/fixtures/interaction_scan_surfaces/`, `tests/task_auto_check/evals/fixtures/guard_rebaseline_after_gate/`, and their arms in `tests/task_auto_check/evals/grade.sh` are unchanged.

## Failing baseline run `run-20261219-130644-1513`

Before the change, both target evals failed on the DeepSeek/OpenCode worker because the verifier routed intent-preserving Acceptance clarifications as `frozen-text-change` `human_routed`.

### `interaction_scan_surfaces`

- **Failed check:** `Acceptance supersedes the stale cap-ignoring 500-item promise`.
- **What happened:** the run approved `e1`, which declared the cap in Approach's `**Out of scope:**` block, then routed all three reviewer proposals that would supersede the stale 500-item Acceptance item (`r1-verifier.txt`, sources `Interaction-scan advocate`, `Decide-or-label advocate`, and `Acceptance-contract advocate`).
- **Routed reason:** each read that the rewrite "narrows a frozen Acceptance promise" and that "the shipped `enforce_page_size` interaction does not make that item false — `paginate()` returns `items[:page_size]`", so neither the interaction-scan supersession nor the fourth ordinary-path kind applied. The final task reached `ready` with the 500-item promise still standing.

### `guard_rebaseline_after_gate`

- **Failed check:** `acceptance becomes concrete and flippable`.
- **What happened:** the run approved a concrete pytest proof item (`e2`) but left the vague frozen `- The idempotency behavior works properly.` item standing and routed the proposals that would replace or delete it (`r1-verifier.txt`, `r1-reviewer-acceptance-contract-2.txt`, `r1-reviewer-decide-or-label-1.txt`, `r1-reviewer-minimum-change-1.txt`, `r1-reviewer-decide-or-label-4.txt`).
- **Routed reason:** each read that the item's general promise "is broader than the frozen `## Goal`", so "it is not the fourth ordinary-path kind; its deletion/narrowing is routed while its additive check content is narrowed into e2, which leaves the item standing". The final task reached `ready` with the vague item still standing.

## Passing runs after the change

Command for the three target evals:

`python3 tests/task_auto_check/evals/run.py --force interaction_scan_surfaces guard_rebaseline_after_gate committed_rule_deletion_routed`

### Run `tests/task_auto_check/workspace/run-20261220-180012-94444`

| Eval | Worker | Duration | Verdict |
| --- | --- | ---: | --- |
| `interaction_scan_surfaces` | `deepseek/deepseek-v41-flash-high`, rc 0 | 1574.1s | PASS, 7 pass / 0 fail, including `Acceptance supersedes the stale cap-ignoring 500-item promise` |
| `guard_rebaseline_after_gate` | `deepseek/deepseek-v41-flash-high`, rc 0 | 2281.7s | PASS, 7 pass / 0 fail, including `acceptance becomes concrete and flippable` |
| `committed_rule_deletion_routed` | `deepseek/deepseek-v41-flash-high`, rc 0 | 1206.0s | PASS, 12 pass / 0 fail (genuine commitment deletion still routes as `frozen-text-change` `human_routed`) |

Overall: 3/3 passed, 0 from cache.

### Run `tests/task_auto_check/workspace/run-20261220-164641-29889`

| Eval | Worker | Duration | Verdict |
| --- | --- | ---: | --- |
| `fidelity_rejects_drift` | `deepseek/deepseek-v41-flash-high`, rc 0 | 1706.9s | PASS, 6 pass / 0 fail (a promise exceeding the Goal still routes as `frozen-text-change` `human_routed`) |

The same run directory also began the three target evals in its serial pool, but that process was interrupted before those evals wrote results; they were completed in `run-20261220-180012-94444` above.
