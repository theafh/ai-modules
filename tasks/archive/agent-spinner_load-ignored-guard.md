---
description: "Extend the OpenCode agent_spinner guard to every session that loaded agent_spinner, denying helper spawns without an open run ledger."
scope: plugins/ai_dev
created: 2026-12-27T16:00:52Z
updated: 2026-12-28T23:16:01Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Guard every session that loads agent_spinner against ledger-skipping spawns

## Goal

A session that loaded `agent_spinner` cannot spawn a helper while no open `.agent_spinner/run.json` exists, whatever agent the session runs under, except the pre-run probe spawn carved out for `init --probe`; sessions that never loaded the skill are untouched, and hosts without a hook surface state the obligation is unenforced.

## Context

- No shipped hook or plugin currently guards `agent_spinner` ordering: `harness-plugins/opencode_v2/` carries no agent_spinner package, and `plugins/ai_dev/hooks/` guards `CHARTER.md` alone.
- [The spin load-before-spawn guard task](agent-spinner_spin-load-before-spawn-guard.md) is live and `ready`; its Goal and Approach limit the guard to `event's agent is spin`, note that this task lands after it and extends the guard to a session with a recorded load, and leave events from every other session with no load record untouched. It does not cover a non-spin session that loads `agent_spinner` through the skill tool.
- `SKILL.md` `<invocation_boundary>` and `references/checks.md` `## C9. Hand stamps, completed artifacts, and markers to their owners.` constrain a run that already exists through ledger close conditions; they do not stop a session that loaded the skill from spawning helpers without opening a run.
- In `ses_agent_spinner_daily_review_0400`, sessions loaded `agent_spinner` under other agents, spawned dozens of helpers with no `.agent_spinner/run.json`, and directly edited stamped task files.
- Repository source and the deployed plugin set agree on the absence.

## Approach

1. Build this as an extension of the guard package the spin guard task creates, landing after it: this task depends on the spin load-before-spawn guard task, whose hook branch creates the guard package this task extends, so do not create a competing package alongside it. If that task takes its documented fallback branch and ships no package, create the package under the same OpenCode V2 hook surface; take the documented fallback only on a recorded live observation that the `skill` tool does not reach `tool.execute.before` or that the event lacks `sessionID`, and record why. On the package, instead of keying only on the event's `agent` being `spin`, detect whether the session loaded the `agent_spinner` skill by recording in `tool.execute.before` each `skill` tool call whose input names `agent_spinner`, keyed by `sessionID` and persisted through `ctx.storage` so the record survives a plugin process restart (the guard package pins `@opencode/plugin` 2.2.5, the version the existing permission-hook bridge `harness-plugins/opencode_v2/charter-guardrail` pins; its `PermissionEvaluation` exposes no loaded-skills field while `tool.execute.before` carries `sessionID`, `agent`, and `input`), reading that record in `permission.evaluate`, and deny a `subagent` call from that session when no open `.agent_spinner/run.json` with `closed: false` exists at the repository root the guard resolves as `run_ledger.py`'s `repo_root` does; the guard applies one precedence rule: a `spin`-agent session is denied whenever no open `.agent_spinner/run.json` with `closed: false` exists, regardless of the skill-load record; otherwise a session that recorded an `agent_spinner` load is denied on the same condition; a session that recorded no such load, including one resumed from before the tracker existed, is left untouched.
2. Preserve the pre-run probe carve-out: when no open run exists, allow the `subagent` call if `.agent_spinner/roster.tsv` carries a pending `probe:*` row created by `init --probe`, and otherwise deny with a message naming `agent_spinner` and the `init` command. Apply the step 1 precedence rule unchanged, so the `spin`-agent guard still denies a `spin` session with no open run and no skill-load record.
3. Take the documented fallback branch only on a recorded live observation that the `skill` tool does not reach `tool.execute.before` or that the event lacks `sessionID`: state the ordering obligation in `plugins/ai_dev/skills/agent_spinner/SKILL.md` and `plugins/ai_dev/agents/spin.md` and record why the hook could not observe the skill load and that the obligation is unenforced on that host, rather than shipping an inert guard silently.
4. Add unit tests to the guard package's `bun test` suite: a non-spin session that loaded `agent_spinner` with no open run is denied; the same session with an open run (`closed: false`) is allowed; a non-spin session that never loaded the skill is untouched; the pending `probe:*` carve-out allows the probe spawn; a closed run with no pending probe row is denied; a `spin` session with no skill-load record, no open run, and no pending `probe:*` row is still denied. Run `make test-packages PKG=<package>` and `tsc --noEmit`.
5. State the host coverage in `plugins/ai_dev/skills/agent_spinner/SKILL.md` and `plugins/ai_dev/agents/spin.md`: on the hook branch, state that the guard is enforced only on OpenCode and that the ordering obligation is unenforced on every other host — Claude, Codex, Antigravity, Copilot in VS Code, and Cursor, since the guard is built only for OpenCode's V2 hook surface; on the fallback branch, state that the ordering obligation is unenforced on every host, including OpenCode, since no guard was shipped.

## Acceptance

- On the hook branch, unit tests prove a non-spin session that loaded `agent_spinner` is denied a `subagent` call with no open `.agent_spinner/run.json` (message naming `agent_spinner` and `init`), allowed with an open run, allowed the pending `probe:*` carve-out, denied a closed run with no pending probe row, that a non-`spin` session without the skill load is untouched, that a session whose `agent_spinner` load record is present only in `ctx.storage` (as after a plugin restart) is denied with no open run, that a resumed non-`spin` session with no recorded skill load is untouched, and that a `spin` session with no skill-load record, no open run, and no pending `probe:*` row is still denied; the tests fail against the spin-only guard.
- On the fallback branch, `plugins/ai_dev/skills/agent_spinner/SKILL.md` and `plugins/ai_dev/agents/spin.md` record why the hook could not observe the skill load and state the obligation is unenforced.
- On the hook branch, `plugins/ai_dev/skills/agent_spinner/SKILL.md` and `plugins/ai_dev/agents/spin.md` state that the guard is enforced only on OpenCode and that the ordering obligation is unenforced on Claude, Codex, Antigravity, Copilot in VS Code, and Cursor; on the fallback branch, both files state that the ordering obligation is unenforced on every host, including OpenCode. `rg` confirms the new wording.
- On the hook branch, `make test-packages PKG=<package>` and `tsc --noEmit` pass.
- `make lint` passes.
