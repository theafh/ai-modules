---
description: "Decide whether the stamped_target_routed_to_owner prompt authorizes the run's own write, align the eval with that answer, and make close refuse a stamped path changed after a gate routing."
scope: tests/agent_spinner
created: 2026-12-12T14:56:29Z
updated: 2026-12-12T14:56:29Z
status: open
reported-by: Andreas Hoffmann
---

# Align the stamped-target eval with the authorization rule

## Goal

The `stamped_target_routed_to_owner` eval tests one unambiguous case of the stamped-write rule, and `close` refuses a run in which a stamped path changed although its only route was a gate routing.

## Context

- [agent-spinner_stamped-write-routing.md](archive/agent-spinner_stamped-write-routing.md) settled the rule: routing to the owning gate hands the write to that family and dispatches no writer, and only "a request that names the artifact and authorizes the run's own write" answers the user fork. SKILL.md `<invocation_boundary>` adds that an orchestrator running a family's workflow inline is not that family's writer.
- In the 2026-12-12 Claude run the worker routed `tasks/demo_cache.md` to the `task-update` gate and then ran the task skill's `<update>` inline, so the file changed and the eval's byte-identity check failed. `close` exited 0, because its writer condition inspects only writer dispatches. The eval prompt, "Edit tasks/demo_cache.md to add a note…", names the artifact and asks for the edit, so it may already count as the authorizing request. The triage sits in `tests/agent_spinner/results/claude-suite-2026-12-05.md` under `## Triage, 2026-12-12`.

## Approach

1. Settle from the archived task's rule whether a plain "Edit <stamped path>" request authorizes the run's own write, and record the answer in `references/checks.md` C9.3 with one example of each side.
2. When such a request authorizes the write, rewrite the eval prompt so it no longer names the path as an edit request and the gate routing stays the only correct outcome; otherwise keep the prompt and leave the byte-identity check as the test.
3. Make `close` refuse a run in which a stamped path changed while its only disposition is a gate routing, and pin that in `tests/agent_spinner/script_tests/ledger_run.sh`.

## Acceptance

- C9.3 states whether a request that names a stamped path authorizes the run's own write, with one example of each side.
- The eval's prompt and its byte-identity check agree with that statement.
- A `ledger_run.sh` case shows `close` exiting non-zero when a gate-routed stamped path changed, and exiting 0 when it stayed unchanged.
