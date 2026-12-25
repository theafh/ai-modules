---
description: "Enforce spin's load-before-spawn order on OpenCode, refusing a spin subagent call without an open agent_spinner run, or record the unenforced fallback."
scope: plugins/ai_dev
created: 2026-12-25T13:05:57Z
updated: 2026-12-25T13:05:57Z
status: open
reported-by: "Andreas Hoffmann"
---

# Guard the spin agent's load-before-spawn order

## Goal

A `spin` session cannot spawn its first helper until it has loaded `agent_spinner` and opened a run ledger: on OpenCode, a shipped plugin refuses a `subagent` call from the `spin` agent while no open `.agent_spinner/run.json` exists; on a host with no pre-tool hook, the agent definition and its documentation state the ordering obligation and that it is unenforced there.

## Context

- `plugins/ai_dev/agents/spin.md` says `Before you spawn, delegate to, resume, or coordinate any helper agent, load the agent_spinner skill and follow it end to end.` and requires the probe, announcement, `status` evidence, and clean close; no shipped hook or plugin checks it. `harness-plugins/opencode_v2/` has only the concurrency cap, and `plugins/ai_dev/hooks/` guards `CHARTER.md` alone.
- In `ses_agent_spinner_daily_review_0400` the review verified session `ses_d72242101ffds9oTgdF0jSTowR` (agent `spin`, ai-modules): 25 `subagent` tool calls, one `skill` call whose `state.input.id` is `git_commit`, and no `run_ledger.py` call or `.agent_spinner/run.json`.
- [The archived spin-primary-agent task](archive/agent-spinner_spin-primary-agent.md) explicitly deferred `a prompt hook or any harness-level enforcement` as a later decision; this task takes that later decision using the new session evidence. The deployed `~/.config/opencode/agents/spin.md` carries the same body with generated frontmatter.

## Approach

1. Verify the shipped OpenCode 2 permission-hook surface can see the session's agent and a `subagent` call (`PermissionEvaluation` exposes `sessionID` and `agent`; confirm the action and resources for the `subagent` tool on the pinned version). If it can, add the guard to a package under `harness-plugins/opencode_v2/` (a new package if none fits, or the existing permission-hook bridge) that denies a `subagent` call when `agent` is `spin` and no open `.agent_spinner/run.json` with `closed: false` exists, with a message naming `agent_spinner` and the `init` command.
2. If the hook surface cannot observe the `spin` agent or the `subagent` call, strengthen `plugins/ai_dev/agents/spin.md` so the first instruction before any reply requires loading `agent_spinner` and opening the run, and state in the spin agent documentation that the order is unenforced on hosts without a pre-tool hook. Record which branch was taken in the task's change report.
3. Add a unit test for the guard (the package's `bun test` and `tsc --noEmit`) covering a `spin` session with no run denied, a `spin` session with an open run allowed, and a non-spin session untouched; update the package README and `harness-plugins/opencode_v2/README.md` plugin table when a package is added, with the lockstep `package.json` version and `bun.lock` entry.

## Acceptance

- If the hook branch is taken: a unit test drives the guard with a `spin` session and no open `.agent_spinner/run.json` and asserts the `subagent` permission is denied with a message naming `agent_spinner` and `init`; a second test with an open run (`closed: false`) allows it; a third with another agent is untouched. `make test-packages PKG=<package>` passes and `tsc --noEmit` is clean.
- If the fallback branch is taken: `plugins/ai_dev/agents/spin.md` carries the strengthened first-line obligation before any reply, the spin documentation states the order is unenforced on hosts without a pre-tool hook, and `rg` confirms the new wording; the task report names why the hook surface could not be used.
- The change report names the branch taken and cites the OpenCode permission-event type or hook behavior that decided it.
