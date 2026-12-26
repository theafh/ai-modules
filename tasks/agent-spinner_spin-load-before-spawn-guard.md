---
description: "Enforce spin's load-before-spawn order on OpenCode, refusing a spin subagent call without an open agent_spinner run, or record the unenforced fallback."
scope: plugins/ai_dev
created: 2026-12-25T13:05:57Z
updated: 2026-12-26T00:39:08Z
status: ready
reported-by: "Andreas Hoffmann"
---

# Guard the spin agent's load-before-spawn order

## Goal

A `spin` session cannot spawn its first helper until it has loaded `agent_spinner` and opened a run ledger: on OpenCode, a shipped plugin refuses a `subagent` call from the `spin` agent while no open `.agent_spinner/run.json` exists; on a host other than OpenCode, the agent definition and its documentation state the ordering obligation and that it is unenforced there.

## Context

- `plugins/ai_dev/agents/spin.md` says `Before you spawn, delegate to, resume, or coordinate any helper agent, load the agent_spinner skill and follow it end to end.` and requires the probe, announcement, `status` evidence, and clean close; no shipped hook or plugin checks it. `harness-plugins/opencode_v2/` ships `charter-guardrail` (the existing permission-hook bridge that runs `charter_guardrail.sh` from an OpenCode permission hook), `request-concurrency-queue` (the model-request concurrency scheduler, which also carries a subagent fan-out gate), `macro-loop`, `smart-compacting`, and `slash-skill-autocomplete`; none of them checks the spin ordering, and `plugins/ai_dev/hooks/` guards `CHARTER.md` alone.
- In `ses_agent_spinner_daily_review_0400` the review verified session `ses_d72242101ffds9oTgdF0jSTowR` (agent `spin`, ai-modules): 25 `subagent` tool calls, one `skill` call whose `state.input.id` is `git_commit`, and no `run_ledger.py` call or `.agent_spinner/run.json`.
- [The archived spin-primary-agent task](archive/agent-spinner_spin-primary-agent.md) explicitly deferred `a prompt hook or any harness-level enforcement` as a later decision; this task takes that later decision using the new session evidence. The deployed `~/.config/opencode/agents/spin.md` carries the same body with generated frontmatter.

## Approach

1. Build the guard on the OpenCode 2 `permission.evaluate` hook: `wiki/entities/sst-opencode.md` records that `subagent` replaced `task` as a built-in V2 permission action and that `permission.evaluate` runs for `allow` and `ask` decisions, so the guard keys on the event's `subagent` action and reads the session's agent from the event's `agent` field. Add it as a new package under `harness-plugins/opencode_v2/` rather than extending `charter-guardrail`, whose README scopes that package to running the shared `charter_guardrail.sh` and says it carries no policy of its own. The new package denies a `subagent` call when the event's `agent` is `spin` and no open `.agent_spinner/run.json` with `closed: false` exists at the repository root the guard resolves the way `run_ledger.py`'s `repo_root` does (the git toplevel of the session's `location.directory`, falling back to that directory when it is not inside a git work tree), with a message naming `agent_spinner` and the `init` command, and treats an absent `agent` field as non-spin (allow). Whether the pinned runtime populates `PermissionEvaluation.agent` on a `subagent` event, and what `resources` carries, is not recorded in the repository: take the hook branch, record that verification gap in the new package's `README.md` (and note the guard is inert if `agent` is never populated), and take the fallback branch only when a recorded live OpenCode 2.2.5 observation shows `agent` is absent on a `subagent` event.
2. On both branches, strengthen `plugins/ai_dev/agents/spin.md` so the first instruction before any reply requires loading `agent_spinner` and opening the run, and state in `plugins/ai_dev/README.md`'s `**spin**` bullet that the order is unenforced on hosts other than OpenCode; on the fallback branch this documentation is the whole deliverable. Record which branch was taken and the OpenCode permission-event type or hook behavior that decided it in the shipped artifact named in `## Acceptance` (the new guard package's `README.md` on the hook branch, `plugins/ai_dev/agents/spin.md` on the fallback branch).
3. Add a unit test for the guard (the package's `bun test` and `tsc --noEmit`) covering a `spin` session with no run denied, a `spin` session with an open run allowed, and a non-spin session untouched; when a package is added, register it in `harness-plugins/opencode_v2/package.json`'s `workspaces`, `scripts.test`, and `scripts.typecheck`, refresh `bun.lock` with a plain `bun install`, and update the package README and `harness-plugins/opencode_v2/README.md` plugin table with the lockstep `package.json` version.

## Acceptance

- On either branch: `plugins/ai_dev/agents/spin.md` carries the strengthened first-line obligation before any reply, `plugins/ai_dev/README.md`'s `**spin**` bullet states the order is unenforced on hosts other than OpenCode, and `rg` confirms the new wording.
- If the hook branch is taken: a unit test drives the guard with a `spin` session and no open `.agent_spinner/run.json` and asserts the `subagent` permission is denied with a message naming `agent_spinner` and `init`; a second test with an open run (`closed: false`) allows it; a third with another agent is untouched; a fourth with the session directory below the repository root and an open run (`closed: false`) at the repository root allows the `subagent` call. `make test-packages PKG=<package>` passes and `tsc --noEmit` is clean.
- If the fallback branch is taken: `plugins/ai_dev/agents/spin.md` states why the hook surface could not be used.
- The branch's shipped artifact names the branch taken and cites the OpenCode permission-event type or hook behavior that decided it: the new guard package's `README.md` on the hook branch, or `plugins/ai_dev/agents/spin.md` on the fallback branch.
