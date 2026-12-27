---
description: "Make task_create's prior-art gate script-backed: a Tier 1 hit blocks creation until a recorded classification and user decision exist, with a cross-link rule."
scope: plugins/ai_dev
created: 2026-12-27T10:34:14Z
updated: 2026-12-27T23:14:17Z
status: open
reported-by: "Andreas Hoffmann"
---

# Enforce the task_create prior-art gate before writing

## Goal

`task_create` runs a deterministic prior-art scan over `tasks/` and `tasks/archive/` before writing a task file. A non-empty Tier 1 hit blocks file creation until a recorded overlap classification and the user's decision exist, and when creation proceeds against a related archived or live task the new body links that precedent in `## Context`. A session therefore cannot skip the gate and write a duplicate task with no overlap report or cross-link.

## Context

- `plugins/ai_dev/skills/task_create/SKILL.md` step 3 "Prior-art gate" is prose only: run the base `<prior_art>` scan, surface an overlap class, and let the user decide before writing. `plugins/ai_dev/skills/task/SKILL.md` `<prior_art>` defines the Tier 1 fast scan and Tier 2 classes, with no script or recorded decision artifact.
- In session `ses_d67fa35c4ffdbNc49UezkEjwLN` (2026-12-21, llm-gateway), Tier 1 hit `tasks/archive/gateway_cold-token-bound.md`, the agent read archived finished `tasks/archive/gateway_accounting-reconciliation.md`, then wrote `tasks/gateway_abort-reconcile-burst-floor.md` with no overlap report, no proposed split, no user decision, and no cross-link to the archived task it extended.
- Archive [the prior-art delta task](archive/task-family_prior-art-delta-and-cohesion-sizing.md) and [the related-precedent task](archive/task-family_prior-art-related-precedent-is-novel.md) define the classification classes and delta rule this task enforces; no live task covers the script-backed gate.

## Approach

- Add a deterministic prior-art scanner under `plugins/ai_dev/skills/task/scripts/` (Python 3, no new dependency) that takes distinctive terms and a classification, searches `tasks/` and `tasks/archive/`, and exits non-zero when a hit exists without a recorded overlap classification/decision. Update `task_create`'s **Prior-art gate.** step and the base `<prior_art>` section to invoke the script before `<write>` and to stop when it blocks.
- Add the missing cross-link rule: when creation proceeds against a related archived `finished` task or live task, the new file's `## Context` links that precedent per the base `<markdown_policy>` cross-link discipline.
- Write the new `<prior_art>` script invocation in the resolved absolute-path form the base `<path_resolution>` rule requires, not a bare `scripts/...`; coordinate with [the lint path examples task](task-family_lint-path-examples.md), which rewrites every bare `scripts/...` invocation in `plugins/ai_dev/skills/task/SKILL.md`.
- Add deterministic tests under `tests/task_create/script_tests/` (or the existing `tests/task/script_tests/contract_run.sh` if that owns the shared gate) covering a blocking hit with no decision, a proceeding hit with a recorded decision and cross-link, and a clean no-hit creation.
- **Out of scope:** changing the Tier 2 classification definitions or the prior-art disposition list; this task makes the existing gate enforceable and adds the cross-link requirement.

## Acceptance

- A script under `plugins/ai_dev/skills/task/scripts/` scans `tasks/` and `tasks/archive/`, reports Tier 1 hits, and exits non-zero on a hit without a recorded classification/decision; `--help` exits 0.
- `plugins/ai_dev/skills/task_create/SKILL.md` **Prior-art gate.** and `plugins/ai_dev/skills/task/SKILL.md` `<prior_art>` require running that script before writing and stopping on its non-zero exit; the cross-link rule is stated for a proceeding related precedent.
- Deterministic script tests cover the blocked-hit, recorded-decision-with-cross-link, and no-hit cases, and pass; the pre-change prose has no script invocation and fails the blocked-hit case.
