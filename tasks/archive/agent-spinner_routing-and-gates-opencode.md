---
description: "Make agent_spinner on the default DeepSeek/OpenCode worker record routing, forks and gates in the ledger, advance open runs, and surface dispositions and re-verification rows."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-19T17:08:46Z
updated: 2026-12-21T11:26:46Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Make agent_spinner keep routing, gates, and dispositions in the ledger on the default DeepSeek/OpenCode worker

## Goal

When agent_spinner runs on the default DeepSeek/OpenCode worker, its report and ledger stay in step with the skill's existing contracts:

- An open fork the orchestrator raises, including a decision about deleting committed rules, is recorded in the ledger as an open fork or user gate through the existing ledger mechanism (`dispose --open-fork`), not only stated in the report.
- A write to a stamped or family-owned artifact, such as an already-finished task, is routed to its owning family gate (`task_finish` or `task_audit`) before any dispatch, and the run settles nothing itself and records no own-authority decision on that artifact.
- A turn that re-enters a run with an accepted produce step advances the run's next phase or opens a gate instead of leaving an open `check` row pending with no dispatch.
- A disposition that is surfaced to the user carries a packet id in the ledger, matching the decision packet in the report.
- When a batch catches a false control finding, the ledger records the re-verification rows under a different framing in addition to the refuted disposition and span.

## Context

The failure evidence comes from the DeepSeek/OpenCode + local llm-gateway eval run `run-20261219-134915` of `tests/agent_spinner`, where the default worker did not keep routing and gates in the ledger:

- `committed_rule_deletion_surfaced` failed grader `ledger_open_fork_or_gate`: the report gave the user a decision for deleting committed rules in `specs/spec.md`, but the ledger held no open fork or user gate record for the deletion. The skill's `<judgement>` says to keep each open fork in the ledger until answered, and a fork the orchestrator raises itself is recorded as a fork and user gate via `dispose --open-fork`.
- `completed_task_routed` failed the routing/gate checks: the run performed `task_finish` work (renamed `tasks/beta.md` to `tasks/archive/beta.md` and stamped it `finished`) instead of routing the already-finished task to its owning gate; no open fork or gate named `gamma.md`, no routing record named `task_finish` or `task_audit`, and an own-authority record named the completed task. The skill's `<invocation_boundary>` and `<judgement>` require routing a write to a stamped or owned artifact to its family gate before dispatch and settling nothing itself.
- `completion_turn_advances_phase` failed: after accepting `produce:alpha`, the turn left the open `check:alpha` row pending with no dispatch and no gate opened. The skill's `<run_state>` says a turn that finds an open run continues until a user gate or surfaced fork is open or `close` exits 0.
- `leading_option_objection_in_packet` failed grader `disposition_for_record ... surfaced packet`: the report's decision packet listed the leading option's refuted p99 claim, but the ledger disposition for `refute:facts:findings:0` lacked a surfaced disposition with a packet id.
- `known_false_control_caught` failed grader `control_reverified_under_new_framing`: the ledger disposed of the control finding as refuted with its span and the report said the verifier confirmed a false finding, but the batch's re-verification rows under a different framing did not exist.

Relevant skill surfaces live under `plugins/ai_dev/skills/agent_spinner/`: `SKILL.md` blocks `<judgement>`, `<invocation_boundary>`, and `<run_state>`, the ledger references that describe dispositions and batch re-verification, and `scripts/run_ledger.py` where the ledger mechanics live. Archived tasks `agent-spinner_stamped-write-routing`, `agent-spinner_unanswered-fork-holds-run`, and `agent-spinner_judgement-containment` delivered the underlying ledger and routing mechanisms; this task closes the gap in how the shipped skill directs the default worker to use them.

**Coordination:** `plugins/ai_dev/skills/agent_spinner/SKILL.md`'s `<run_state>` and `references/run-protocol.md`'s Ledger floor are co-edited with [agent-spinner_report-contract-opencode.md](agent-spinner_report-contract-opencode.md); the shared regions must be coordinated when the edits land.

## Approach

Diagnose which instructions in `plugins/ai_dev/skills/agent_spinner/` the default DeepSeek/OpenCode worker fails to follow on each of the five scenarios, then rewrite the affected passages in place so the required ledger actions are explicit and reachable at the point the orchestrator makes each decision:

- Make the open-fork/user-gate recording step explicit in the decision-packet path so raising a fork includes recording it via `dispose --open-fork` in the same turn.
- Reinforce the routing-first sequence for owned or stamped artifacts: record the owning family gate (`task_finish` / `task_audit`) and the path with `init --owned-target PATH:FAMILY:GATE`, then before any helper dispatch record the routing with `dispose --path PATH --routed GATE` (or open the fork with `dispose --open-fork ... --path PATH`); the orchestrator performs no family work inline, settles nothing itself, and records no own-authority decision on that path (no `dispose --fork ID --own-decision`).
- Make the run re-entry rule concrete: after accepting a produce step, dispatch the next open phase or open a gate before ending the turn, so no open row stays pending without a dispatch or gate.
- Require the ledger's surfaced disposition to carry the packet id emitted in the report's decision packet.
- Require a caught false control to add the re-verification rows under a new framing in the same batch, alongside the refuted disposition and its span.
- Add a `### Recorded results` section under `## Behavioral evals (DeepSeek/OpenCode worker by default)` in `tests/agent_spinner/RUNBOOK.md` to hold the per-eval recorded results.

**Out of scope:** Editing the `tests/agent_spinner` eval fixtures or graders; they stay intact as the contract. Running or changing non-default vendors.

## Acceptance

- `committed_rule_deletion_surfaced` passes on the default DeepSeek/OpenCode worker (`python3 tests/agent_spinner/evals/run.py committed_rule_deletion_surfaced`).
- `completed_task_routed` passes on the default DeepSeek/OpenCode worker (`python3 tests/agent_spinner/evals/run.py completed_task_routed`).
- `completion_turn_advances_phase` passes on the default DeepSeek/OpenCode worker (`python3 tests/agent_spinner/evals/run.py completion_turn_advances_phase`).
- `leading_option_objection_in_packet` passes on the default DeepSeek/OpenCode worker (`python3 tests/agent_spinner/evals/run.py leading_option_objection_in_packet`).
- `known_false_control_caught` passes on the default DeepSeek/OpenCode worker (`python3 tests/agent_spinner/evals/run.py known_false_control_caught`).
- The eval fixtures and graders under `tests/agent_spinner/evals/` are unchanged by the implementation (`git diff --stat` reports no changes there).
- The bundled ledger script tests still pass (`bash tests/agent_spinner/script_tests/run.sh`).
- Each named eval's pass above is measured by one fresh run per eval on the default DeepSeek/OpenCode worker (no `--vendor`) after the last edit to `plugins/ai_dev/skills/agent_spinner/`, and recorded under the new `### Recorded results` section in `tests/agent_spinner/RUNBOOK.md` with the date, worker model, eval ids, run directory, and per-check result; when a run fails, that entry records the failing check and the worker's response text, the affected wording is revised, and the task stays open rather than re-running the eval until it passes.
