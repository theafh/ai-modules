---
description: "Extend the OpenCode agent_spinner guard to every session that loaded agent_spinner, denying helper spawns without an open run ledger."
scope: plugins/ai_dev
created: 2026-12-27T16:00:52Z
updated: 2026-12-27T23:14:17Z
status: open
reported-by: "Andreas Hoffmann"
---

# Guard every session that loads agent_spinner against ledger-skipping spawns

## Goal

A session that loaded `agent_spinner` cannot spawn a helper while no open `.agent_spinner/run.json` exists, whatever agent the session runs under, except the pre-run probe spawn carved out for `init --probe`; sessions that never loaded the skill are untouched, and hosts without a hook surface state the obligation is unenforced.

## Context

- No shipped hook or plugin currently guards `agent_spinner` ordering: `harness-plugins/opencode_v2/` carries no agent_spinner package, and `plugins/ai_dev/hooks/` guards `CHARTER.md` alone.
- [The spin load-before-spawn guard task](agent-spinner_spin-load-before-spawn-guard.md) is live and `ready`; its Goal and Approach deliberately limit the guard to `event's agent is spin` and leave events from every other agent untouched. It does not cover a non-spin session that loads `agent_spinner` through the skill tool.
- `SKILL.md` `<invocation_boundary>` and `references/checks.md` `## C9. Hand stamps, completed artifacts, and markers to their owners.` constrain a run that already exists through ledger close conditions; they do not stop a session that loaded the skill from spawning helpers without opening a run.
- In `ses_agent_spinner_daily_review_0400`, sessions loaded `agent_spinner` under other agents, spawned dozens of helpers with no `.agent_spinner/run.json`, and directly edited stamped task files.
- Repository source and the deployed plugin set agree on the absence.

## Approach

1. Build this as an extension of the guard package the spin guard task creates, landing after it: this task depends on the spin load-before-spawn guard task, whose hook branch creates the guard package this task extends, so do not create a competing package alongside it. If that task takes its documented fallback branch and ships no package, this task either creates the package under the same OpenCode V2 hook surface or takes the same documented fallback and records why. On the package, instead of keying only on the event's `agent` being `spin`, detect whether the session loaded the `agent_spinner` skill (for example from the host's recorded skill-load state or a skill-load hook event the pinned OpenCode V2 build exposes), and deny a `subagent` call from that session when no open `.agent_spinner/run.json` with `closed: false` exists at the repository root the guard resolves as `run_ledger.py`'s `repo_root` does.
2. Preserve the pre-run probe carve-out: when no open run exists, allow the `subagent` call if `.agent_spinner/roster.tsv` carries a pending `probe:*` row created by `init --probe`, and otherwise deny with a message naming `agent_spinner` and the `init` command. Leave sessions that did not load `agent_spinner` untouched, and keep the spin-agent guard behavior intact.
3. Record the verification gap if the pinned V2 runtime does not expose skill-load state or the session's loaded skills to the permission hook: take the documented fallback branch that states the ordering obligation in `SKILL.md` and `plugins/ai_dev/agents/spin.md` and records that it is unenforced on that host, rather than shipping an inert guard silently.
4. Add unit tests to the guard package's `bun test` suite: a non-spin session that loaded `agent_spinner` with no open run is denied; the same session with an open run (`closed: false`) is allowed; a session that never loaded the skill is untouched; the pending `probe:*` carve-out allows the probe spawn; a closed run with no pending probe row is denied. Run `make test-packages PKG=<package>` and `tsc --noEmit`.

## Acceptance

- On the hook branch, unit tests prove a non-spin session that loaded `agent_spinner` is denied a `subagent` call with no open `.agent_spinner/run.json` (message naming `agent_spinner` and `init`), allowed with an open run, allowed the pending `probe:*` carve-out, denied a closed run with no pending probe row, and that a session without the skill load is untouched; the tests fail against the spin-only guard.
- On the fallback branch, the shipped artifact named in the guard package README or `SKILL.md` records why the hook could not observe the skill load and states the obligation is unenforced.
- `make test-packages PKG=<package>` and `tsc --noEmit` pass.
- `make lint` passes.
