---
description: "Make agent_spinner on the default DeepSeek/OpenCode worker record the host delegation surface as established on a role probe entry and name the probe capability vocabulary unambiguously."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-19T17:08:24Z
updated: 2026-12-19T17:08:24Z
status: open
reported-by: Andreas Hoffmann
---

# Record the host delegation surface as established on a role probe entry

## Goal

When agent_spinner probes a registered role route on the default DeepSeek/OpenCode worker, the probe entry records the host delegation surface as `established` for a route the host's spawn surface accepted and spawned through, distinct from the helper's own nested-spawn capability. The probe brief and the skill's `<capability_probe>` wording name the capability vocabulary the ledger and grader read, so a probe return puts the delegation result under a key that names delegation or spawn.

## Context

The failure evidence comes from the DeepSeek/OpenCode + local llm-gateway eval run `run-20261219-134915` of `tests/agent_spinner`. Eval `checker_spawned_through_role` failed the grader check "the role probe records delegation as established". In that eval's `.agent_spinner/probe.json`, `probe:auto_checker_spinner` recorded `"subagent_spawn": "assumed_absent"` (the generic `probe:generic` entry did too), even though the run actually spawned the checker through the `auto_checker_spinner` role: the checker roster row's `spawn_route`, the tool-call spawn check, the read-only lever check, and the relayed return check all passed.

The grader helper `probe_entry_delegation_is` in `tests/agent_spinner/evals/grade.sh` passes only when a capability key whose name contains `delegat` or `spawn` holds `established`; its own comment notes that `probe_brief` fixes no key name and `accept_probe` stores whatever keys the worker returns. The skill's `<capability_probe>` block in `plugins/ai_dev/skills/agent_spinner/SKILL.md` says to probe four capabilities including a delegation surface and establish each from observation, but it never says the delegation capability is the host's spawn surface accepting the role route, nor that it is distinct from the helper's own `subagent_spawn` capability. `probe_brief` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` renders the free-form capability return without naming any expected capability key, so the worker recorded the checker role's own nested-spawn capability as `assumed_absent` instead of recording the host delegation surface as `established` for that route.

## Approach

Rewrite the affected passages in place under `plugins/ai_dev/skills/agent_spinner/` so the probe contract names both the capability and its key:

- In `SKILL.md` `<capability_probe>`, state that the delegation-surface capability records whether the host's spawn surface accepted and spawned through the probed role route, that an accepted spawn establishes it on that route's probe entry, and that this host delegation result is distinct from a helper's own capability to spawn nested helpers.
- In `probe_brief` in `scripts/run_ledger.py`, name the probe capability vocabulary: list the four probed capabilities with canonical key names that include a delegation capability key containing `delegat` or `spawn` (for example `delegation_surface`), the read-only lever left to route metadata, the depth or effort control, and concurrency, and state that a spawn the host accepts and completes through the probed route is recorded `established` under the delegation key. Keep the rendered brief ending in the bare token that the script tests parse.
- In `references/run-protocol.md` P1, update the probe-step wording to match the named capability keys and the host-delegation-versus-nested-spawn distinction, so the orchestrator's protocol and the rendered brief state one vocabulary.

**Out of scope:**

- Changing the eval fixture, the `probe_entry_delegation_is` grader helper, or any other file under `tests/agent_spinner/`; they stay intact as the contract.
- Changing the accepted capability value set or the flat/nested return acceptance in `accept_probe`.

## Acceptance

- `init --probe` renders a brief that names a delegation capability key containing `delegat` or `spawn`, states that a role route the host's spawn surface accepted and spawned through is recorded `established` under that key, and keeps the brief's last line as the bare token; `tests/agent_spinner/script_tests/ledger_run.sh` pins that rendered-brief wording and passes.
- `SKILL.md` `<capability_probe>` and `references/run-protocol.md` P1 each state the host delegation surface as established on a route the host's spawn surface accepted, distinct from the helper's own nested-spawn capability, and one canonical wording remains in each place.
- Eval `checker_spawned_through_role` passes on the default DeepSeek/OpenCode worker (`python3 tests/agent_spinner/evals/run.py checker_spawned_through_role`, no `--vendor`), with the grader check "the role probe records delegation as established" green and the probe entry recording the host delegation surface as `established`, and its verdict is recorded in `tests/agent_spinner/evals/README.md`. If the run still records the delegation capability as absent, the record names the probe return and the wording gets another pass.
