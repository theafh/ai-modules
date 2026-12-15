---
description: "State a conditional helper-wait protocol in git_auto_review so spawned helpers are awaited through the harness instead of busy-polled with date, sleep, or relay status checks."
scope: plugins/ai_dev/skills/git_auto_review
created: 2026-12-15T09:52:01Z
updated: 2026-12-15T09:52:01Z
status: open
reported-by: Andreas Hoffmann
---

# Give git_auto_review a helper-wait protocol

## Goal

`git_auto_review` states one `<helper_wait>` block in `<loop_policy>` that tells the orchestrator how to wait for a spawned helper on each harness delivery shape: when the spawn returns a handle before the helper's result and the host delivers a result-bearing completion notice, end the turn with no further tool calls and let the notice resume the run; when the spawn blocks in-turn, consume its return; use a native wait tool where the host exposes one; when the notice carries no result, use foreground/batch delivery or the persisted return. It forbids busy-polling with shell `date`, `sleep`, relay `ls`, repeated status checks, or writing the report or returning while a helper is in flight, and explicitly authorizes ending the turn while a background helper is in flight.

## Context

- `plugins/ai_dev/skills/git_auto_review/SKILL.md` has no `wait`, `poll`, `background`, `async`, or `sleep` guidance. Its `<loop_policy>` blocks cover the gate, modes, lanes, convergence, relay, verification, audit, concurrent modifications, failures, bounds, snapshots, and CHARTER checks, but not how a spawned helper's result arrives.
- Observed busy-polling in the 2026-12-06..13 window:
  - Session `ses_d949c4098ffedb8yEnM5M39uZu` made 338 `date`/`sleep` shell calls across 531 assistant turns; nine subagent calls returned in seconds, while their results arrived minutes later as synthetic background-result messages. Its prompt already carried the macro-loop bound rule "never sleep, poll, or wait for a clock time inside a step", and it still polled 338 times, so the rule must do more than forbid clock waits: it must explicitly authorize ending the turn while the helper is in flight and name the allowed harness wait path.
  - Session `ses_db4146d42ffekd8mALShgqd7fl` made 40 `sleep` calls between rounds.
  - Session `ses_da3d4fa32ffelJ1Fli6A6StLhb` wrote "I'll wait for the gate subagent rather than poll" and polled 0.6 seconds later, making 47 poll calls before it finally ended the turn; the background result resumed the session 14 minutes later. Its reasoning worried that ending the turn would end the macro step prematurely.
- Delivery differs across the skill's target harnesses. OpenCode's subagent tool returns at launch and a result-bearing background-result message resumes the session after the turn ends. Cursor foreground Task calls return inside the turn as a batch, while a background Task notice carries no result and re-invokes the parent only after the turn ends. Claude's background Workflow notice carries a result, while background spawn outside Workflow and headless wake behavior are unrecorded. Codex exposes a native `wait_agent` tool; its delivery property and notice result are unrecorded. Antigravity and VS Code have no recorded subagent delivery facts. `plugins/ai_dev/skills/harness_portability/references/delegation-surfaces.md` records the non-OpenCode facts, and `wiki/entities/sst-opencode.md` does not yet record the OpenCode delivery fact.
- The existing `agent_spinner` skill already uses a conditional wait protocol, including bounded `accept --wait` polls and foreground batch delivery where a notice carries no result. `tests/git_auto_review/script_tests/run.sh` pins skill prose and its `s5_carryover_blocks` scenario enumerates expected `<loop_policy>` blocks; no eval covers helper waiting.

## Approach

1. Add a `<helper_wait>` block to `plugins/ai_dev/skills/git_auto_review/SKILL.md` inside `<loop_policy>` beside `<agent_failure_policy>` and `<loop_bounds>`. State the conditional protocol once:
   - When a spawn returns a handle before the helper's result and the host delivers a result-bearing completion notice, end the turn with no further tool calls and let the notice resume the run; do not call the return tool or write the report while the helper is in flight.
   - When the spawn blocks in-turn, consume its return directly.
   - When the host exposes a native wait tool, use it.
   - When a completion notice carries no result, use foreground/batch delivery or the helper's persisted return; do not end the turn expecting a result that will not arrive.
   - Never busy-poll with shell `date`, `sleep`, `ls` of the relay, repeated `git status` or other status checks; a poll cannot observe the helper and consumes a turn and context.
   - Name the harness gaps as verification gaps where the host's delivery is unrecorded rather than asserting a universal background-result message.
2. Record the verified OpenCode delivery fact in `wiki/entities/sst-opencode.md` with its date and session source, and update `wiki/log.md` per the repo wiki rules. Keep the harness facts in the skill rule conditional so an unrecorded host does not inherit an unsafe claim.
3. Pin the block and its load-bearing clauses in `tests/git_auto_review/script_tests/run.sh`: add `helper_wait` to the expected block list in `s5_carryover_blocks`, and add a new scenario asserting the end-turn authorization, the no-busy-poll command names, the in-turn and native-wait branches, the no-result-notice fallback, and the verification-gap wording. The existing pseudo-XML lint covers the block shape.
4. Keep runtime compliance out of the acceptance claim: session `ses_d949` shows a prompt-level poll ban did not stop polling, and the default Cursor print-mode worker's foreground `Task` delivery does not reproduce OpenCode's background polling, so a behavioral scenario on the default vendor would not buy the signal. The shipped proof is the deterministic contract pin; the implementation notes the remaining compliance gap.

**Out of scope:**

- Changing the harness's subagent transport or adding a new harness plugin for background delivery.
- Reworking the macro-loop prompt bound rule that fired in `ses_d949`.
- Adding a general wait protocol to skills outside `git_auto_review`; the `agent_spinner` protocol already owns its own surface.

## Acceptance

- `git_auto_review/SKILL.md` carries the `<helper_wait>` block inside `<loop_policy>`, covering end-the-turn waiting on a result-bearing notice, in-turn blocking returns, native wait tools, no-result notice fallback, forbidden shell poll commands, no report/return write while a helper is in flight, and unrecorded-host gaps.
- `wiki/entities/sst-opencode.md` records the OpenCode subagent delivery fact with its date and source session, and `wiki/log.md` records the wiki change.
- `bash tests/git_auto_review/script_tests/run.sh` passes, with `s5_carryover_blocks` including `helper_wait` and a new scenario asserting the protocol clauses and named forbidden commands.
