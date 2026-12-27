---
description: "Deny webfetch, websearch, and browser/network actions in deployed OpenCode read-only agents and document the mapping."
scope: deployment
created: 2026-12-27T16:00:52Z
updated: 2026-12-27T23:14:17Z
status: open
reported-by: "Andreas Hoffmann"
---

# Deny network actions in OpenCode read-only agents

## Goal

The generated OpenCode agent for a source carrying `readonly: true` denies the V2 network and browser actions (`webfetch`, `websearch`, and any browser/network action the pinned schema exposes), so a read-only checker such as `auto_checker_spinner` cannot reach the network, and the deployment README documents the added deny rules.

## Context

- `generate_opencode_agent` in `deployment/deployment.sh` emits the read-only rule list: deny `edit`, allow `read`/`glob`/`grep`, allow or deny `shell` from the source tools, and deny `subagent`, `skill`, and `execute`. It emits no rule for `webfetch`, `websearch`, or a browser/network action.
- `wiki/entities/sst-opencode.md` lists `webfetch` and `websearch` among the V2 built-in permission actions and records that an unmatched action defaults to `ask`, not deny.
- In `ses_agent_spinner_daily_review_0400`, checker sessions including `ses_d50cce8b5ffbLWwg4fD8cAJt8y` completed `webfetch` calls despite the read-only role.
- `deployment/README.md`'s OpenCode agent mapping row lists the generated rules and omits network actions. The archived `deployment_opencode-readonly-agent-tool-containment` and `deployment_opencode-execute-deny` tasks closed only `subagent`/`skill` and `execute`.
- Repository source and the deployed `~/.config/opencode/agents/auto_checker_spinner.md` agree on the gap.

## Approach

1. In `generate_opencode_agent`'s `readonly: true` branch, emit `deny` rules for `webfetch` and `websearch` with resource `"*"`, alongside the existing denies. Coordinate with [the unmanaged agent report task](deployment_unmanaged-agent-report.md): both edit `deployment/deployment.sh` and `tests/deployment/script_tests/run.sh`, so keep each other's generator rules and scenarios. Add deny rules for any further network or browser permission action the pinned V2 schema names; keep the `execute` deny that already removes Code Mode's MCP, browser, session, and network tools, and do not guess an action name the schema does not list.
2. Extend the deployment script tests to assert a generated read-only agent (using `auto_checker_spinner` as the source) carries deny rules for `webfetch` and `websearch`; a non-readonly agent remains unchanged.
3. Update the OpenCode agent mapping row in `deployment/README.md` to name the network action denies, and note in the row or the surrounding text that this closes the host-boundary gap for the built-in network tools.

## Acceptance

- A deployment script test generates an OpenCode agent from a `readonly: true` source and asserts its permissions carry `effect: deny` rules for `webfetch` and `websearch`; the test fails against the pre-fix generator.
- A generated non-readonly agent carries no new deny rules.
- `deployment/README.md`'s OpenCode agent mapping row names `webfetch` and `websearch` among the read-only denies.
- `bash tests/deployment/script_tests/run.sh` and `make lint` pass.
