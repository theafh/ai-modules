---
description: "Deny OpenCode's execute permission on read-only and delegation-deny generated agents so they cannot reach Code Mode and MCP tools outside their source allowlist."
scope: deployment
created: 2026-12-15T09:52:01Z
updated: 2026-12-15T23:05:41Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Deny the execute permission on restricted OpenCode agents

## Goal

The OpenCode agent generator emits an explicit `- action: execute` deny rule for every `readonly: true` agent and every `delegation: deny` gate agent, so neither role can enter Code Mode or reach the MCP, browser, session, and network tools exposed through it. The generator comment, deployment documentation, wiki role-portability page, and deployment regression tests state and prove the rule.

## Context

- `deployment/deployment.sh` `generate_opencode_agent` emits no `execute` rule on either the read-only branch or the `delegation: deny` branch. The read-only branch emits `edit` deny, `read`/`glob`/`grep` allow, a conditional `shell` rule, and `subagent`/`skill` deny; the delegation-deny branch emits `read`/`glob`/`grep`/`edit`/`shell` allow and `subagent`/`skill` deny; the plain writer branch emits an allow list naming each action it permits. The comment above the generator says both branches emit an explicit rule for every action the agent calls, and names the denied actions without `execute`. The deployed `~/.config/opencode/agents/auto_verifier_git.md` and `auto_gate_git.md` likewise carry no `execute` rule. The archived [OpenCode read-only containment task](deployment_opencode-readonly-agent-tool-containment.md) closed `subagent` and `skill` only.
- Observed `execute` use in the 2026-12-06 06:00 to 2026-12-13 06:00 UTC window: `auto_verifier_git` made 371 calls across 166 sessions (369 calls across 165 sessions under the Berlin-local boundary); other read-only roles made `auto_reviewer_task` 533 calls across 372 sessions, `auto_verifier_task` 332/252, `auto_checker_spinner` 243/46, `auto_dryrun_task` 27/9, and `auto_drift_task` 10/10; the gate roles made `auto_gate_task` 70/69 and `auto_gate_git` 7/7. The prior week was 205 calls across 109 sessions, so the earlier report's "23 calls across 15 sessions" baseline could not be reproduced; the surface is still real and unfixed after the `subagent`/`skill` deny commit.
- Code Mode reaches more than `read`/`glob`/`grep`: in-window read-only and gate agents called `search`, `fetch`, `browse.status`/`browse.tabs`, Atlassian and Slack read tools, and `macro_status`/`macro_runs`. All-time read-only agents completed `browse.navigate`, `browse.eval`, `browse.click`, `automation.list`, and `opencode.session.interrupt`, and attempted `automation.create`, `opencode.session.move`, and `fetch PUT`. `auto_verifier_git` itself reached `search`, `fetch`, and `browse.status`/`browse.tabs` in-window.
- `wiki/entities/sst-opencode.md` records that V2's built-in `execute` permission removes Code Mode and the tools reachable only through it when denied, while nested tools enforce their own rules. The wiki's `execute` statement has no dated live-probe note, and the deployment test suite asserts generated rules without running an OpenCode process.
- `tests/deployment/script_tests/run.sh` has the `assert_action_effect` helper and assertions for read-only `subagent`/`skill` denies and gate `edit`/`shell` allows; it has no `execute` assertion. `deployment/README.md`'s OpenCode agent row and `wiki/concepts/agent-definition-portability.md`'s read-only-role paragraph describe the current deny sets without `execute`.

## Approach

1. In `deployment/deployment.sh` `generate_opencode_agent`, add `execute` to the read-only deny loop and to the `delegation: deny` deny loop, keeping the emitted rule shape `- action: execute` / `resource: "*"` / `effect: deny`. Leave the plain writer branch's existing allow list unchanged.
2. Rewrite the generator comment above `generate_opencode_agent` in place so it names `execute` among the read-only denies and the delegation-deny denies, and states the plain writer branch's rule set.
3. Update `deployment/README.md`'s OpenCode agent row in place: the `readonly: true` clause names the `execute` deny beside `edit`, `subagent`, and `skill`, and the `delegation: deny` clause names `execute` beside `skill` and `subagent`.
4. Rewrite `wiki/concepts/agent-definition-portability.md`'s read-only-role paragraph in place to name the `execute` deny on read-only and delegation-deny OpenCode roles, and append a `wiki/log.md` entry per the repo wiki rules. Record the verification status of the `execute` deny on the pinned OpenCode 2.2.5 build in `wiki/entities/sst-opencode.md`. Default to marking it explicitly as an unverified gap, because the deployment harness runs no OpenCode process; record a date and source instead only when a live probe on the pinned build actually ran.
5. Extend `tests/deployment/script_tests/run.sh` to assert `execute` deny on every generated read-only agent and on every generated agent whose source carries `delegation: deny`, discovering the delegation-deny members from the agent sources at run time rather than naming them, using `assert_action_effect` so a missing rule fails. Keep the plain writer allow assertions and the existing `subagent`/`skill` deny assertions.

**Out of scope:**

- Changing the plain writer branch's permission list or adding `execute` to its allow list.
- Changing non-OpenCode deployment targets.
- Moving any `CHARTER.md` enforcement onto the OpenCode permission hook; the hook runs only behind an `ask` or `allow` posture and the explicit deny is final.

## Acceptance

- The generated OpenCode agent for a `readonly: true` source carries `- action: execute` with `resource: "*"` and `effect: deny`, and the generated agent for a `delegation: deny` source carries the same rule; the plain writer generated agent keeps its existing allow list with no `execute` deny.
- `tests/deployment/script_tests/run.sh` asserts `execute` deny for every generated read-only agent and every generated agent whose source carries `delegation: deny`, discovering the delegation-deny members at run time, through `assert_action_effect`, and the test suite passes.
- `deployment/deployment.sh`'s generator comment, `deployment/README.md`'s OpenCode agent row, and `wiki/concepts/agent-definition-portability.md`'s read-only-role paragraph each state the `execute` deny on the read-only and delegation-deny cases in place, with the prior deny-set description removed so one canonical statement remains; the generator comment also states the plain-writer branch's rule set; `wiki/log.md` records the wiki change.
- `wiki/entities/sst-opencode.md` records the verification status of the `execute` deny on the pinned OpenCode 2.2.5 build: the explicit unverified gap by default, or the probe's verified result with date and source when a live probe on the pinned build actually ran.
