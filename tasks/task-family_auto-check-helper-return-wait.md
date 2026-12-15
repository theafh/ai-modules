---
description: "State a conditional helper-wait and save-on-arrival protocol in task_auto_check so orchestrators wait for completion notices, save each return to its relay file, and never invent a wait tool."
scope: plugins/ai_dev/skills/task_auto_check
created: 2026-12-15T10:28:00Z
updated: 2026-12-15T20:16:36Z
status: implemented
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# State the helper-return wait protocol in task_auto_check

## Goal

`task_auto_check` states one conditional wait protocol for spawned helpers: the orchestrator ends its turn to receive a result-bearing completion notice on notice-delivery hosts, consumes an in-turn blocking return on batch-delivery hosts, uses a host-native wait tool where one exists, and uses foreground or persisted returns when a notice carries no result. On arrival it writes the return byte for byte to its relay file and verifies that file exists before any further helper call or prompt naming it. An invented wait-tool call is an orchestrator protocol error rather than a helper failure. Busy-polling with shell `date`, `sleep`, relay `ls`, or repeated status checks is forbidden, and unrecorded host delivery shapes are named as verification gaps.

## Context

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<relay>` says "Write each helper prompt before its call, send the helper exactly the text of that prompt file, and save the helper return byte for byte" and "Write it once, as its call completes." It never says that on some hosts a subagent call returns a handle before the result, that the result arrives later as a completion message after the turn ends, or how the orchestrator should wait. Its `<agent_failure_policy>` covers helper spawn failures, mid-run death, output-contract violations, output-budget failures, and `unassessable` returns; it does not classify an error from calling a wait tool the host does not expose.
- Observed failure: session `ses_d9865e67fffdv2yr2c3ObDsU7f` (2026-12-12) made 14 calls to a nonexistent `background-result` tool, each failing with `No tool named "background-result" is currently available`; its reasoning records the loop trying to wait for a background result and then "Stop making that mistake. Just end the turn with text." Session `ses_da6121c08ffeqnhPrKAgNhegDy` (2026-12-09) received the round-3 dry-run return as a background message but invoked the gate without saving `r3-dryrun.txt`, and later had to write `r3-dryrun.txt` and `r3-gate.txt` after the fact and re-run a delta audit because `r3-gate.txt` was missing. The [gate dry-run task](task-family_auto-check-gate-requires-dry-run.md) owns the gate-side missing-input guard; this task owns the orchestrator-side wait and save contract.
- The adjacent live [git_auto_review helper-wait task](archive/git-auto-review_helper-wait-protocol.md) states the same conditional protocol for that skill and records the harness delivery facts; `plugins/ai_dev/skills/harness_portability/references/delegation-surfaces.md` is the in-repo per-host fact source. The `agent_spinner` skill already carries a conditional wait protocol. This task applies the pattern to `task_auto_check` and keeps unrecorded host delivery shapes as verification gaps instead of asserting one universal background-result message.

## Approach

1. Add one `<helper_wait>` block to `plugins/ai_dev/skills/task_auto_check/SKILL.md` inside `<loop_policy>` beside `<relay>`, and point `<relay>`'s "Write it once, as its call completes." sentence at it so the save happens on the helper return's arrival rather than assuming a synchronous return. State the branch order once at the top of `<helper_wait>`: use the host's native wait tool first when it exposes one; otherwise follow the delivery shape the host is recorded to have in `delegation-surfaces.md`; where the host's delivery is unrecorded, name the verification gap and use foreground or batch delivery. State the conditional protocol once in that block:
   - When a helper spawn returns a handle before the helper's result and the host delivers a result-bearing completion notice, end the turn with no further tool calls and let the notice resume the run; ending the turn while a background helper is in flight is authorized, and the orchestrator writes no report and no return file while the helper is in flight. When no completion notice arrives — a helper that dies mid-run, a dropped notice, or an unrecorded headless wake — the orchestrator has no observation, timeout, or wake without the polling this block forbids, so the block names the case as a verification gap and points at `<agent_failure_policy>` for the stop a host-observed helper death earns, adding no timeout, re-invocation, re-entry fallback, or polling trigger.
   - When the spawn blocks in-turn, consume its return directly; where the host exposes a native wait tool, use that tool; when a completion notice carries no result, default to the host's foreground or batch delivery where it exists, otherwise the helper's persisted return, and do not end the turn expecting a result that will not arrive.
   - Never busy-poll with shell `date`, `sleep`, `ls` of the relay directory, repeated status checks, or re-reading the target; a poll cannot observe the helper and consumes a turn and context. Never call a wait or poll tool the host has not exposed.
   - When a helper result arrives, write it byte for byte to its relay file `r<N>-<helper>.txt` (or the `-2` re-call name `<relay>` defines) once, then verify that file exists and is readable before invoking any further helper or writing a prompt that names it. A prompt that names an unwritten relay path is a contract error.
   - Name the host delivery shapes the repo has recorded, and mark a host whose delivery is unrecorded as a verification gap rather than asserting that every host delivers a background-result message. The in-repo facts live in `plugins/ai_dev/skills/harness_portability/references/delegation-surfaces.md`; the sibling task records the OpenCode fact in the wiki.
2. Add one sentence to `<agent_failure_policy>` that an error from calling a wait or poll tool the host does not expose is an orchestrator protocol error, not a helper failure: it earns no helper retry and no helper-failure stop, and the orchestrator follows `<helper_wait>` and continues.
3. Pin the block and its load-bearing clauses in `tests/task_auto_check/script_tests/run.sh`: add assertions for the `<helper_wait>` block, the end-turn authorization, the missing-notice verification gap and its `<agent_failure_policy>` pointer, the in-turn and native-wait branches, the no-result notice fallback, the forbidden poll command names, the save-on-arrival and existence-verification rule, the invented-tool classification in `<agent_failure_policy>`, and the unrecorded-host verification-gap wording. Update any existing pin whose needle the `<relay>` rewording changes, and keep the suite green.

**Out of scope:**

- Changing the `git_auto_review` or `agent_spinner` wait protocols; the sibling git_auto_review task and that skill own their own text.
- Adding a bundled relay-input-check script; the skill stays prose-only and the deterministic pins cover the contract.
- A behavioral eval reproducing background delivery; the default Cursor worker's foreground delivery does not reproduce OpenCode's background-result path, so the prose pins are the proof surface for this change.

## Acceptance

1. `plugins/ai_dev/skills/task_auto_check/SKILL.md` carries one `<helper_wait>` block in `<loop_policy>` beside `<relay>` covering the branch order among the wait paths (native wait tool first, then the host's recorded delivery shape, then the unrecorded-host verification gap), the notice-delivery end-turn path, the missing-notice verification gap and its `<agent_failure_policy>` pointer with no timeout or polling trigger, in-turn blocking returns, native wait tools, the no-result notice fallback defaulting to foreground or batch delivery where it exists and otherwise the helper's persisted return, the forbidden busy-poll commands (`date`, `sleep`, relay `ls`, repeated status checks), the save-on-arrival and existence-verification rule, and the unrecorded-host verification-gap wording; `<relay>` no longer assumes the return is saved only at a synchronous call completion and points at the wait block.
2. The same file's `<agent_failure_policy>` states that a call to a wait or poll tool the host does not expose is an orchestrator protocol error, not a helper failure, and earns no helper retry or helper-failure stop.
3. `bash tests/task_auto_check/script_tests/run.sh` passes, with new assertions pinning every clause named in items 1 and 2; removing the `<helper_wait>` block or any named clause turns the suite red with a missing-text line, while existing loop-control pins stay green.
