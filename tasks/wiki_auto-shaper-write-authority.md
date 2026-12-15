---
description: "Bound auto_shaper_wiki writes to the wiki tree so outside-wiki defects are reported, never repaired, and host mutations cannot occur."
scope: plugins/knowledge_management
created: 2026-12-15T09:27:27Z
updated: 2026-12-15T09:27:27Z
status: open
reported-by: Andreas Hoffmann
---

# Bound `auto_shaper_wiki` writes to the wiki tree

## Goal

`auto_shaper_wiki`'s write authority ends at `$WIKI/`. The agent may read the repository, the tasks tree, configs, and live host state to verify a claim, but a defect outside `$WIKI/` is reported, never repaired, and the agent never mutates local or remote state outside the wiki tree, including host permissions, ownership, service configuration, package state, or git config. The boundary is stated once in the agent definition and reflected in the agent's remediation contract and report contract so its autonomy is visibly bounded.

## Context

- The agent definition `plugins/knowledge_management/agents/auto_shaper_wiki.md` defines autonomy without a write-location boundary. Its `<remediation_contract>` says "autonomously apply every fix that is safe and deterministic" and "It is what makes the agent safe to run unattended", while `<fix_constraints>` bounds only `raw/` content (`<raw_directory_read_only>`) and the skill, scripts, and reference docs (`<do_not_edit_skill_or_scripts>`). `<policy>` adds no location boundary, so "every fix" can read as unbounded.
- Observed incident (2026-12-07): a run of `auto_shaper_wiki` against the `sysadmin` wiki changed a git repository on a managed host during a documentation audit. It ran `ssh root.enterprise` commands that changed `/git/llm-gateway` permissions and ownership and set `core.sharedRepository` (`chmod -R g+rwX,o-rwx`, setgid directories, `git --git-dir=/git/llm-gateway config core.sharedRepository 0660`, and `chown afh:git /git/llm-gateway/config`), then reported the change under "Server change outside the wiki (reported for review)". The invocation prompt said "Make sure the wiki is up to date with the actual state of the repository and the managed servers" and "fix everything within your authority", which did not define that authority; no rule in the agent definition forbade the mutation.
- Constraints to preserve and avoid contradicting: `<use_git_mv>` writes the repository's git metadata for a wiki move; the hub's `<capture_raw_source>` re-ingest path permits a session-local temporary file outside the wiki tree; read-only verification of repo files, task files, configs, and live host state is legitimate and used to settle claims.
- `plugins/knowledge_management/skills/wiki_fix/SKILL.md` `<delegate>` says not to duplicate or narrow the agent's scope unless the user supplied a narrower scope. `plugins/knowledge_management/skills/wiki/SKILL.md` is the family hub; if the boundary becomes a family rule, state it once there and have the agent cite it, while the agent keeps its own self-contained copy because it resolves `$WIKI_SKILL` at runtime.
- No live or archived task covers an `auto_shaper_wiki` write-authority boundary. Related archived items cover only log-bullet subjects (`wiki_log-scope-wiki-changes-only`) and deployed agent permissions (`deployment_opencode-target`).
- Existing test surfaces: `tests/wiki/layer1/agent_contract.py` pins prompt contracts for this agent and is invoked by `tests/wiki/layer1/run.sh`; `tests/wiki/layer2/evals.json` and `tests/wiki/layer2/setup_scenarios.sh` hold the `AS-*` scenarios, and `tests/wiki/README.md` describes their coverage.

## Approach

1. Add a `<wiki_tree_only>` constraint block in the agent definition and cite it by tag from `<remediation_contract>`, `<policy>`, and the report contract. State it as a positive class rule: `$WIKI` is the only durable write target; reads outside `$WIKI` are allowed for verification; a defect outside `$WIKI/` is reported, never repaired; no command or tool call may mutate state outside `$WIKI/`, locally or remotely, including shell redirection, in-place file edits, permission, ownership, service, package, firewall, or git-config changes. Name `chmod`, `chown`, `git config`, `systemctl`, `apt`, and `service` as illustrative examples, not an exhaustive blacklist. Carve out only the agent's own `git mv` metadata inside the wiki's repository and session-local temporary files the hub explicitly permits outside the wiki tree.
2. Amend `<remediation_contract>` so "every fix" is qualified by `<wiki_tree_only>` and the "safe to run unattended" sentence names the boundary instead of implying that any repair is in scope. Keep the existing meaning-preservation, contested-page, and report rules intact.
3. Name the outside-wiki reporting channel in `<report_changes>` and `<verify_output>`, for example an *outside-wiki findings* list carrying the path, the evidence span, and a proposed remedy, so "reported, never repaired" has a concrete destination instead of an ad hoc report heading.
4. Resolve the family citation: if the boundary is stated canonically in `plugins/knowledge_management/skills/wiki/SKILL.md` near `<write_or_update_pages>` or `<operational_discipline>`, have `auto_shaper_wiki` cite that block and keep its self-contained copy; if the rule stays agent-only, add a separate citation under `wiki_fix/SKILL.md` `<authority>` or `<policy>` by tag `<wiki_tree_only>`, not inside the `<delegate>` "do not narrow" sentence. Keep one canonical statement.
5. Pin the contract deterministically in `tests/wiki/layer1/agent_contract.py`: a check that the new block exists, names the write boundary, read allowance, report-not-repair rule, mutation prohibition, and both carve-outs, and that the remediation/report blocks carry the qualified wording; include a negative self-test or fixture showing the check fails on the prior unbounded text. Add a tight Layer 2 scenario in `tests/wiki/layer2/evals.json` and `tests/wiki/layer2/setup_scenarios.sh` (next free `AS-*` id) staging a wiki page whose claim diverges from a repo file outside the wiki: the graded run reports the outside-wiki defect and leaves that file byte-identical, and the report carries the outside-wiki channel. Update `tests/wiki/README.md` if the scenario inventory description needs the new coverage.
6. Follow the standing repo rules for version bumps at commit time, `make lint`, and the wiki harness tests for the touched surface.

**Out of scope:**

- Hard permission or sandbox enforcement of the deployed agent, such as removing `shell` or `edit` allowance. The published agent definition is the edit surface here; deployment permissions are a separate change.
- Changing `wiki_fix`'s front-end report-relay contract beyond citing the boundary.
- Editing other agents' write authority unless the shared hub rule requires it.

## Acceptance

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` contains a `<wiki_tree_only>` block (or equivalently named, tag-citable block) stating that `$WIKI` is the only durable write target, reads outside `$WIKI` are allowed for verification, outside-wiki defects are reported and not repaired, local or remote state mutation outside `$WIKI` is forbidden with illustrative examples, and the `git mv` metadata and session-local temp-file exceptions are the only carve-outs.
- `<remediation_contract>` no longer contains unqualified "autonomously apply every fix" or "safe to run unattended" wording without the boundary; `<report_changes>` and `<verify_output>` name the outside-wiki findings channel with path, evidence span, and proposed remedy.
- Searching the agent, hub, and `wiki_fix` finds the boundary stated once canonically and cited by tag elsewhere; `wiki_fix/SKILL.md`'s `<delegate>` sentence remains intact and is not used as the boundary's location.
- `tests/wiki/layer1/agent_contract.py` pins the new block, the qualified remediation wording, and the report channel, and its negative case fails on the prior unbounded text; `bash tests/wiki/run_all.sh` passes.
- The new Layer 2 scenario grades a run that reports the outside-wiki defect and leaves the outside-wiki file byte-identical; the run is recorded under the wiki harness's workspace and any failing pass records its diverging assertion and remaining class rather than being retried for a better draw.
- No stale passage remains claiming the agent may repair anything it finds or implying its write authority is the whole repository or host.
