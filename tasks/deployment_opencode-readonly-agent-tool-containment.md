---
description: "Deny subagent and skill in the OpenCode read-only agent generator so a checker cannot spawn helpers or load skills, closing the containment breach that lets auto_checker_spinner fan out."
scope: deployment
created: 2026-12-09T22:04:45Z
updated: 2026-12-09T23:38:13Z
status: checked
reported-by: Andreas Hoffmann
---

# Deny delegation to read-only OpenCode helper roles

## Goal

The OpenCode agent generator emits an explicit deny for the `subagent` and `skill` actions on every read-only agent it writes, so a spawned `auto_checker_spinner` or `auto_verifier_*` / `auto_gate_*` / `auto_reviewer_task` / `auto_dryrun_task` / `auto_drift_task` helper cannot spawn its own helpers or load a skill. A read-only role that attempts to delegate is refused at the tool surface instead of relying on prose alone.

## Context

The generator `generate_opencode_agent` in `deployment/deployment.sh` writes the OpenCode agent file. Its read-only branch prints a `permissions:` block with `edit` denied, `read`/`glob`/`grep` allowed, and `shell` allowed or denied by the source's `tools:` list, under the loop `for action in read glob grep; do` and the following `shell` rule. It emits no rule for `subagent` or `skill`, so OpenCode V2 leaves both at their default, which the generator's own non-read-only branch confirms by listing all six actions `read glob grep edit shell skill subagent` as `allow`. The deployed `~/.config/opencode/agents/auto_checker_spinner.md` therefore carries no `subagent` rule.

This is not theoretical. On 2026-12-09 a capability probe spawned as `auto_checker_spinner` called the `subagent` tool twice and returned two live helper sessions, so a role the doctrine calls read-only could fan out. The skill's `<delegation_depth>` block states that "the helper performs its own item and delegates no part of it", and `<containment>` gives each pass only the paths its brief admits; a spawnable checker breaks both.

The repo source `plugins/ai_dev/agents/auto_checker_spinner.md` declares `tools: Read, Grep, Glob`, which the Claude harness honors as an allowlist. The OpenCode translation is where the allowlist stops being enforced.

## Approach

In the read-only branch of `generate_opencode_agent`, after the `shell` rule, emit `- action: subagent` with `effect: deny` and `- action: skill` with `effect: deny`. Keep the `edit` deny, the `read`/`glob`/`grep` allow, and the `shell` conditional as they are. Leave the non-read-only branch unchanged.

Prefer a default-deny shape only if it stays within the actions OpenCode V2 recognizes; the minimal fix is the two explicit deny rules, which match how the `edit` and `shell` denies are already written.

## Acceptance

- The generator run over a `readonly: true` source emits both `- action: subagent` with `effect: deny` and `- action: skill` with `effect: deny`; a script test in `tests/deployment/script_tests/run.sh` asserts the two deny pairs on a generated read-only agent, beside the existing `^permissions:$` and `^  - action: edit$` assertions.
- A generated non-read-only agent still lists `read glob grep edit shell skill subagent` as `allow`, proven by the same harness on a non-read-only fixture.
- A spawn attempted from a `readonly: true` OpenCode agent is refused, recorded as a probe fixture in the `tests/deployment` harness rather than a live deploy; the fixture's recorded result is the proof artifact.
