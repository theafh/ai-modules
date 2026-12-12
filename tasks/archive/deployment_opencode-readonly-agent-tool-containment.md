---
description: "Deny subagent and skill in the OpenCode read-only agent generator so a checker cannot spawn helpers or load skills, closing the containment breach that lets auto_checker_spinner fan out."
scope: deployment
created: 2026-12-09T22:04:45Z
updated: 2026-12-12T18:57:45Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: true
---

# Deny delegation to read-only OpenCode helper roles

## Goal

The OpenCode agent generator emits an explicit deny for the `subagent` and `skill` actions on every read-only agent it writes, so a spawned `auto_checker_spinner` or `auto_verifier_*` / `auto_gate_*` / `auto_reviewer_task` / `auto_dryrun_task` / `auto_drift_task` helper cannot spawn its own helpers or load a skill. A read-only role that attempts to delegate is refused at the tool surface instead of relying on prose alone.

## Context

The generator `generate_opencode_agent` in `deployment/deployment.sh` writes the OpenCode agent file. Its read-only branch prints a `permissions:` block with `edit` denied, `read`/`glob`/`grep` allowed, and `shell` allowed or denied by the source's `tools:` list, under the loop `for action in read glob grep; do` and the following `shell` rule. It emits no rule for `subagent` or `skill`, and an unmatched action falls to V2's no-match default of `ask`; the writable branch instead writes explicit `effect: allow` rules for all six actions `read glob grep edit shell skill subagent`, which say nothing about that default. With no agent-level rule for either action, nothing overrides the broader rule that already matches, because agent rules are appended after global rules and the last match wins — the same ordering that makes the `edit` and `shell` denies effective. The deployed `~/.config/opencode/agents/auto_checker_spinner.md` therefore carries no `subagent` rule.

This is not theoretical. On 2026-12-09 a capability probe spawned as `auto_checker_spinner` called the `subagent` tool twice and returned two live helper sessions, so a role the doctrine calls read-only could fan out. The skill's `<delegation_depth>` block states that "the helper performs its own item and delegates no part of it", and `<containment>` gives each pass only the paths its brief admits; a spawnable checker breaks both.

The repo source `plugins/ai_dev/agents/auto_checker_spinner.md` declares `tools: Read, Grep, Glob`, which the Claude harness honors as an allowlist. The OpenCode translation is where the allowlist stops being enforced.

## Approach

In the read-only branch of `generate_opencode_agent`, after the `shell` rule, emit `- action: subagent` with `effect: deny` and `- action: skill` with `effect: deny`. Keep the `edit` deny, the `read`/`glob`/`grep` allow, and the `shell` conditional as they are. Cover the two gate roles in the same change: `plugins/ai_dev/agents/auto_gate_task.md` and `auto_gate_git.md` carry no `readonly:` line, so the writable branch would otherwise hand them `skill` and `subagent` as `allow`. Give both sources a `delegation: deny` frontmatter line, read that key beside `readonly` in `generate_opencode_agent`, and on the writable branch emit `- action: skill` and `- action: subagent` with `effect: deny` for a source carrying it, keeping `read`, `glob`, `grep`, `edit`, and `shell` as `allow` exactly as that branch writes them today, so `edit` stays for `auto_gate_task`'s status stamp and `shell` for `auto_gate_git`. Every other non-read-only source keeps the six-action allow loop unchanged, so `spin`, `auto_shaper_task`, `auto_writer_spinner`, and `auto_fixer_git` keep their spawn and skill access. Select the gate roles by the `delegation: deny` line rather than `readonly: true`, because `tests/git_auto_review/script_tests/run.sh` asserts the gate agent carries no `readonly:` line.

Prefer a default-deny shape only if it stays within the actions OpenCode V2 recognizes; the minimal fix is the two explicit deny rules, which match how the `edit` and `shell` denies are already written.

Rewrite the OpenCode agent row in `deployment/README.md`'s `## Generated Formats` table in place, so its `readonly: true` clause carries the two new denies beside the `edit` deny it already names: `readonly: true` maps to `- action: edit` / `resource: "*"` / `effect: deny`, `- action: subagent` / `effect: deny`, and `- action: skill` / `effect: deny`, plus `effect: allow` rules for `read`, `glob`, and `grep`, and a `shell` allow when the source allowlist includes `Bash` (a `shell` deny otherwise); its clause for an agent without `readonly: true` states that a source carrying `delegation: deny` maps `skill` and `subagent` to `effect: deny` while keeping `read`, `glob`, `grep`, `edit`, and `shell` as `effect: allow`, and its source-key clause names `delegation` among the keys the generator reads. Leave the row's V2 format note as it is.

Rewrite the comment sentence above `generate_opencode_agent` in `deployment/deployment.sh` in place — currently "A read-only agent allows `read`, `glob`, and `grep`, denies `edit`, and allows `shell` only when the source allowlist carries `Bash`; a writer agent allows every action it calls." — so it states the read-only policy in its post-change form, naming `subagent` and `skill` among the read-only denies and the `delegation: deny` writer case. Edit that sentence rather than appending a separate note about the new denies, so the documented contract and the emitted rules stay one statement.

## Acceptance

- The generator run over a `readonly: true` source emits both `- action: subagent` with `effect: deny` and `- action: skill` with `effect: deny`; a script test in `tests/deployment/script_tests/run.sh` asserts the two deny pairs on a generated read-only agent, beside the existing `^permissions:$` and `^  - action: edit$` assertions.
- The two documentation surfaces state the emitted policy: `deployment/README.md`'s OpenCode agent row carries the two read-only denies, the `delegation: deny` writer case, and `delegation` among the source keys the generator reads, and the comment above `generate_opencode_agent` in `deployment/deployment.sh` names `subagent` and `skill` among the read-only denies and states the `delegation: deny` writer case, each rewritten in place rather than supplemented by a trailing note.
- A generated agent from a `delegation: deny` source emits both `- action: subagent` with `effect: deny` and `- action: skill` with `effect: deny` while keeping `- action: edit` with `effect: allow` for `auto_gate_task` and `- action: shell` with `effect: allow` for `auto_gate_git`; `tests/deployment/script_tests/run.sh` asserts the two deny pairs on both generated gate agents.
- A generated non-read-only agent that carries no `delegation: deny` still lists `read glob grep edit shell skill subagent` as `allow`, proven by the same harness on the `auto_shaper_task` fixture.
- A spawn or a skill load from a `readonly: true` OpenCode agent resolves to a refusal at the tool surface: `tests/deployment/script_tests/run.sh` reads the generated `auto_reviewer_task` (shell denied) and `auto_drift_task` (shell allowed) agent files in its scratch project and asserts that the two lines under `^  - action: subagent$` and under `^  - action: skill$` show `^    effect: deny$`, and that no later rule for either action carries `^    effect: allow$`, so the last matching rule for each action is the deny; the deployment harness runs no OpenCode process, so the refusal is proven on the generated rule list rather than by a live spawn, and a violation fails the run through the harness's `fail` helper under `bash tests/deployment/script_tests/run.sh`, which `make test` reaches.
