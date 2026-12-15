---
description: "State a conditional helper-wait protocol in git_auto_review so spawned helpers are awaited through the harness instead of busy-polled with date, sleep, or relay status checks."
scope: plugins/ai_dev/skills/git_auto_review
created: 2026-12-15T09:52:01Z
updated: 2026-12-15T19:57:19Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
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
   - State the branch order once at the top of `<helper_wait>`: when the host exposes a native wait tool, use that tool first; otherwise follow the delivery shape the host is recorded to have in `delegation-surfaces.md`; where the host's delivery is unrecorded (Antigravity, VS Code, and Codex's own delivery property), do not assume a result-bearing notice — name the verification gap and use foreground/batch delivery.
   - When a spawn returns a handle before the helper's result and the host delivers a result-bearing completion notice, end the turn with no further tool calls and let the notice resume the run; while the helper is in flight, do not write `report.txt`, reprint the run's answer to the caller, or otherwise take the stop path. Phrase the clause in `git_auto_review`'s own stop vocabulary and name no host-specific return tool: `macro_return` belongs to the OpenCode macro-loop plugin outside this skill's harness-agnostic scope, and the block cites no tool the skill does not otherwise mention.
   - When the spawn blocks in-turn, consume its return directly.
   - When the host exposes a native wait tool, use it.
   - When a completion notice carries no result, use foreground/batch delivery or the helper's persisted return; do not end the turn expecting a result that will not arrive.
   - Never busy-poll with shell `date`, `sleep`, `ls` of the relay, repeated `git status` or other status checks; a poll cannot observe the helper and consumes a turn and context.
   - Name the harness gaps as verification gaps where the host's delivery is unrecorded rather than asserting a universal background-result message.
   - When no completion notice arrives — a helper that dies mid-run, a dropped notice, or an unrecorded headless wake — state that the orchestrator has no observation, timeout, or wake without the polling this block forbids, so the block names the case as a verification gap and points at `<agent_failure_policy>` class 2 (`mid-run-death`) for the stop a host-observed helper death earns; it adds no timeout, re-invocation, or re-entry fallback and no polling trigger.
2. Record the verified OpenCode delivery fact on `wiki/entities/sst-opencode.md` through the wiki's raw-sidecar channel: capture the session observation as a `raw/notes/<slug>.md` sidecar whose frontmatter carries `ingested:` and the body-only `sha256:` from `python3 "$WIKI_SKILL/scripts/compute_sha256.py"`, with neither `source_url:` nor `source_path:` (the session record is machine-local and out of repo), carrying enough excerpted content to be useful without the session record, and add the sidecar's wiki-root-relative path to the entity page's existing `sources:` list in place beside `raw/notes/auto-check-open-weight-run-observations-2026-10-27.md` (one rewritten YAML list line, no second `sources:` key); cite the sidecar as an inline link beside the delivery claim while keeping session provenance out of the page body prose. List the new sidecar and the updated entity page in `wiki/log.md` per the repo wiki rules, and keep the harness facts in the skill rule conditional so an unrecorded host does not inherit an unsafe claim.
3. Pin the block and its load-bearing clauses in `tests/git_auto_review/script_tests/run.sh`: add `helper_wait` to the expected block list in `s5_carryover_blocks`, and add a new scenario asserting the end-turn authorization, the no-busy-poll command names, the in-turn and native-wait branches, the no-result-notice fallback, and the verification-gap wording including the no-notice/dead-helper clause naming `<agent_failure_policy>` class 2. The existing pseudo-XML lint covers the block shape.
4. Keep runtime compliance out of the acceptance claim: session `ses_d949` shows a prompt-level poll ban did not stop polling, and the default Cursor print-mode worker's foreground `Task` delivery does not reproduce OpenCode's background polling, so a behavioral scenario on the default vendor would not buy the signal. The shipped proof is the deterministic contract pin; the implementation notes the remaining compliance gap.

**Out of scope:**

- Changing the harness's subagent transport or adding a new harness plugin for background delivery.
- Reworking the macro-loop prompt bound rule that fired in `ses_d949`.
- Adding a general wait protocol to skills outside `git_auto_review`; the `agent_spinner` protocol already owns its own surface.

## Acceptance

- `git_auto_review/SKILL.md` carries the `<helper_wait>` block inside `<loop_policy>`, covering end-the-turn waiting on a result-bearing notice, in-turn blocking returns, native wait tools in the stated native-wait-first branch order, the unrecorded-host default of naming the verification gap and using foreground/batch delivery, no-result notice fallback, forbidden shell poll commands, no `report.txt` write or run-answer return while a helper is in flight, unrecorded-host gaps, and the no-notice/dead-helper verification-gap clause pointing at `<agent_failure_policy>` class 2 with no timeout, fallback, or polling trigger.
- The OpenCode subagent delivery observation exists as a `wiki/raw/notes/<slug>.md` sidecar whose frontmatter carries `ingested:` and a body-only `sha256:` written by `compute_sha256.py`, and its wiki-root-relative path is listed in `wiki/entities/sst-opencode.md`'s `sources:` frontmatter.
- `wiki/entities/sst-opencode.md` records the OpenCode subagent delivery fact with its date, cited by an inline link to that sidecar beside the claim, with session provenance absent from the page body prose.
- `wiki/log.md` lists the new sidecar and the updated entity page, and `python3 "$WIKI_SKILL/scripts/lint.py"` exits clean on the wiki.
- `bash tests/git_auto_review/script_tests/run.sh` passes, with `s5_carryover_blocks` including `helper_wait` and a new scenario asserting the protocol clauses and named forbidden commands.
