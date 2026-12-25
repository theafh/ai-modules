---
description: "Give every read-side task agent a secret-handling rule: never open credential-bearing files unless named, filter configs by key name, and never print raw values."
scope: plugins/ai_dev/agents
created: 2026-12-25T11:02:32Z
updated: 2026-12-25T22:20:37Z
status: open
reported-by: "Andreas Hoffmann"
---

# Add secret-handling rules to the read-side task agents

## Goal

Every read-side task agent (`auto_dryrun_task`, `auto_drift_task`, `auto_gate_task`, `auto_reviewer_task`, `auto_verifier_task`) carries one secret-handling rule: it does not open credential-bearing files unless the task names them; when a config must be read, it filters by key name or allow-list rather than by value and never prints raw values; and no credential value enters a helper prompt, return, report, or evidence line. A task-family helper therefore cannot print a provider client key or other secret into model context.

## Context

- `plugins/ai_dev/agents/auto_dryrun_task.md` grants `readonly: true` and `tools: Read, Grep, Glob, Bash`; its `<policy>` **Commands.** rule says "Read, search, and run read-only commands of the kind `task_check` already runs... record each command with its observed output" and states no secret-handling rule. `plugins/ai_dev/agents/auto_drift_task.md` carries the same read-only plus Bash surface and no secret rule; `auto_gate_task`, `auto_reviewer_task`, and `auto_verifier_task` read files with no secret rule either. Searching `plugins/ai_dev/agents/` for secret, credential, apiKey, password, or token finds only the dry run's knowledge-work prompt naming "steps that need credentials or the user" and an advocate name, not a handling rule.
- In a round-1 dry run on 2026-12-19 (`ses_d70fd64dcffevkiaqrw9m6h3gR`), a `jq` redaction filter missed `.settings.apiKey`, so one tool output printed the `local-gateway` client key from the OpenCode config into model context. The exposed key needs rotation by the operator; the repo task owns the agent rule that prevents the leak path.
- No live task covers secret handling in the task-family agents; archive `tasks/archive/git-review_credential-scan-false-positives.md` and `tasks/archive/git-review_secret-scan-gaps.md` cover a different family.

## Approach

- Add one canonical secret-handling rule to `plugins/ai_dev/agents/auto_dryrun_task.md`, `auto_drift_task.md`, `auto_gate_task.md`, `auto_reviewer_task.md`, and `auto_verifier_task.md`, placed in each agent's `<policy>` beside its read/search rules. State: do not open credential-bearing files unless the task body names them; when a config must be read, filter by key name or allow-list rather than a value-based redaction, and never print a raw secret value; keep secret values out of prompts, returns, reports, and evidence lines.
- Keep the wording shared and identical across the read-side agents rather than divergent variants; the agents are deployed as separate markdown files, so repeat the canonical paragraph verbatim in each. This is not a new skill-family base rule; it is the agent-definition surface that owns each helper's own read policy.
- Add a deterministic content assertion to `tests/task_auto_check/script_tests/run.sh` that selects the read-side task agents and asserts the secret-handling rule is present in each, and run the task_auto_check deterministic gate. Coordinate with [the concurrent guard check task](task-family_auto-check-concurrent-guard-check.md) and [the relay cleanup task](task-family_relay-cleanup-guardrail-safe.md): all three edit `tests/task_auto_check/script_tests/run.sh`, so keep each other's assertions when adding the secret-handling check.
- **Out of scope:** rotating the exposed `local-gateway` client key; the operator owns that credential action outside the repository.

## Acceptance

- Every read-side task agent file under `plugins/ai_dev/agents/` carries the secret-handling rule. Verify with a selector over `auto_dryrun_task.md`, `auto_drift_task.md`, `auto_gate_task.md`, `auto_reviewer_task.md`, and `auto_verifier_task.md`: `for f in plugins/ai_dev/agents/auto_dryrun_task.md plugins/ai_dev/agents/auto_drift_task.md plugins/ai_dev/agents/auto_gate_task.md plugins/ai_dev/agents/auto_reviewer_task.md plugins/ai_dev/agents/auto_verifier_task.md; do rg -q "credential-bearing|raw secret|key name" "$f" || echo "missing: $f"; done` prints no `missing:` line.
- Each rule names all three obligations: do not open credential-bearing files unless the task names them; filter configs by key name or allow-list rather than a value-based redaction; and never print raw secret values into prompts, returns, reports, or evidence. Check with `rg -n "credential-bearing|filter.*key name|never print.*raw"` over the selector and confirm each file carries all three.
- `tests/task_auto_check/script_tests/run.sh` asserts the rule across the selector and fails when any read-side agent lacks it; `bash tests/task_auto_check/script_tests/run.sh` exits 0.
- No task body, agent file, or test embeds a concrete secret value from the incident; `rg -n "local-gateway.*key|apiKey.*[A-Za-z0-9]{20}" plugins/ai_dev tests` finds no literal credential.
