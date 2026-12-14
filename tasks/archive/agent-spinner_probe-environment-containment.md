---
description: "Bound what the agent_spinner capability probe may read: the spawn surface and its own tool list, with environment variables, configuration files, credential files, and secret stores left unread."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-13T17:04:06Z
updated: 2026-12-14T21:48:43Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Keep the capability probe out of the environment and credential stores

## Goal

A capability probe establishes its capabilities from two sources, the host's spawn surface and its own tool list, and records a capability those sources leave open as `unverified`. It reads no environment variable, configuration file, credential file, or secret store, and runs no command that prints one. The rendered probe brief carries that boundary to the helper, and the probe doctrine states it for the orchestrator. Today the probe is the one helper pass with no read boundary, and probes answer the depth-control question by dumping the shell environment.

## Context

- `probe_brief` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` renders the whole probe brief. Its one behavioural bound is `Report what you observed without writing a file`.
- SKILL.md `<capability_probe>` opens with `Establish each capability by observation` and bounds role discovery with `never searches home or configuration directories for definition files`. That bound covers definition files and leaves the environment and credential stores unnamed.
- `references/run-protocol.md` P1 repeats the definition-file bound in the step that begins `Establish the four capabilities through`, and its next step says `Count model and depth as observed only where the host exposes the helper's settings`. That sentence names no place to look, and a helper with a shell looks in its environment.
- The credential boundary exists for a reading pass alone: P5 in `references/run-protocol.md` (`forbids scripts, network access, credentials`) and the `Forgo:` line of the reading-pass template in `references/role-prompts.md`. `init --probe` renders the probe brief from `probe_brief` alone, so neither passage reaches a probe.
- Measured on 2026-12-13 over the local session store. Among the probe sessions that received the rendered brief, three on a shell-capable generic route answered the depth-control question with `env | grep` over model, effort, and agent variable names, one of them with no masking; none happened to match a secret. In a later run the orchestrator wrote its own probe prompt from `<capability_probe>`, and two probes ran the same kind of command with a filter that masked only names containing `TOKEN`; both printed a live provider API key into their transcripts.

## Approach

1. In `probe_brief`, add this sentence directly after the sentence that carries `without writing a file`: `Establish each capability from the host's spawn surface and your own tool list. Read no environment variable, configuration file, credential file, or secret store, and run no command that prints one; record a capability those two sources leave open as unverified.`
2. In SKILL.md `<capability_probe>`, rewrite the sentence that carries `never searches home or configuration directories for definition files` so that the one sentence states both bounds: the probe tries each role through the spawn surface, never searches home or configuration directories for definition files, and reads no environment variable, configuration file, credential file, or secret store, and runs no command that prints one.
3. In `references/run-protocol.md` P1, rewrite the step that begins `Establish the four capabilities through` to carry the same two bounds — the definition-file bound and the read ban on environment variables, configuration files, credential files, and secret stores, including `runs no command that prints one` — and in the following step rewrite `only where the host exposes the helper's settings` to `only where the host's spawn surface exposes the helper's settings`.
4. In `tests/agent_spinner/script_tests/ledger_run.sh`, extend `scenario_probe`, which already checks the rendered brief for `without writing a file`, with a check for the new sentence.

**Out of scope:**

- Enforcing that the prompt the orchestrator dispatches is the rendered brief. SKILL.md already names `init --probe` as the source of the one fixed probe brief, and the ledger sees only the return.
- Recording an incident a probe reports, which [the incident surfacing task](agent-spinner_incident-surfacing.md) owns.

## Acceptance

- `init --probe --cheapest ROUTE` renders a brief that contains `Read no environment variable, configuration file, credential file, or secret store` and `record a capability those two sources leave open as unverified`.
- `scenario_probe` in `tests/agent_spinner/script_tests/ledger_run.sh` checks the rendered brief for that sentence, and `bash tests/agent_spinner/run_all.sh` passes with the check in place.
- SKILL.md `<capability_probe>` contains `reads no environment variable, configuration file, credential file, or secret store, and runs no command that prints one` in the same sentence as the definition-file bound, and the phrase appears once in the file.
- Read with line wraps collapsed, the P1 step in `references/run-protocol.md` that begins `Establish the four capabilities through` names environment variables, configuration files, credential files, and secret stores as unread and forbids a command that prints one, and the file contains `only where the host's spawn surface exposes the helper's settings` while the earlier wording `only where the host exposes the helper's settings` is gone.
