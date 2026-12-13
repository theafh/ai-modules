---
description: "Put a refute-by-default verify step ahead of every writer-row command in the agent_spinner repair recipes, so they match <remediation>'s verify-before-write rule."
scope: plugins/ai_dev/skills/agent_spinner/references/recipes
created: 2026-12-13T03:40:39Z
updated: 2026-12-13T03:40:39Z
status: open
reported-by: Andreas Hoffmann
---

# Verify findings before the recipes build writer rows

## Goal

Every agent_spinner recipe that builds writer rows from findings first gives each write-driving finding a refute-by-default verify row, so a worker that follows a recipe's ledger steps literally meets the rule `<remediation>` in `plugins/ai_dev/skills/agent_spinner/SKILL.md` states.

## Context

- `<remediation>` requires a verify row per write-driving finding, through `rows --phase verify --from-records <pattern>`, before any writer brief, and repair rows only for confirmed findings. `references/checks.md` C5 step 2 has asked for that check since the recipes shipped.
- The recipes still run `rows --phase write --role writer --from-records` straight from findings: `grep -n -- '--role writer --from-records' plugins/ai_dev/skills/agent_spinner/references/recipes/*.md` lists the sites (in `artifact-repair.md`, `fidelity-review.md`, `multi-file-task.md` and `prose-sweep.md` at the time of filing).
- A 2026-12-12 Claude draw of `repair_list_keyed_on_severity` followed SKILL.md over `artifact-repair.md` and added the verify rows anyway; the review of that change raised this gap.

## Approach

1. Add a `rows --phase verify --from-records <finding-pattern>` step ahead of each writer-row command the selector finds, and build the writer rows from the findings those verify rows confirm.
2. Keep each recipe's other steps as they are.

## Acceptance

- Every hit of the selector above sits after a verify step over the same findings in its recipe.
- `bash tests/agent_spinner/script_tests/run.sh` passes, with any static pin that quotes an edited recipe step updated in the same change.
