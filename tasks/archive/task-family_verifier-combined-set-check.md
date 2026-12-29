---
description: "Require auto_verifier_task to re-read the combined approved edit set and reject a group whose interaction introduces a new blocking issue."
scope: plugins/ai_dev/agents
created: 2026-12-27T10:34:14Z
updated: 2026-12-29T05:39:52Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Check the combined approved edit set in auto_verifier_task

## Goal

`auto_verifier_task`'s proposal-mode policy requires a combined-set review: after selecting the individually approvable edits, the verifier re-reads their replacement text together as it will read on disk and rejects or narrows any edit whose combination introduces a new blocking issue, contradiction, or unprovable Acceptance item. Individually valid edits therefore cannot land as a group that creates a new defect.

## Context

- `plugins/ai_dev/agents/auto_verifier_task.md` `<policy>` requires approved edits to be "mutually non-overlapping and anchored to the task's current on-disk text" and judges each edit against its issue, but no rule checks the combined approved edit set.
- In session `ses_d5f199722ffeZYyjMhUCBnSqPu` (2026-12-22), round 1 approved three edits; round 2's gate reported "five blocking issues, all on the text the last repair round introduced", and round 3 approved an Acceptance item whose falsifiability claim was false, caught as a round-4 dry-run finding. The run cost extra repair rounds.
- Archive [the verbatim-relay task](task-family_readiness-loop-verbatim-relay.md) established the non-overlap and current-text anchoring rule; no live task covers the combined-set check.

## Approach

- Add one `<policy>` rule to `plugins/ai_dev/agents/auto_verifier_task.md`: after selecting the approved edit set, re-read the combined replacement text as it will read after all edits land, and reject or narrow any edit whose combination introduces a new blocking issue, contradiction, or unprovable Acceptance claim. Keep the existing per-edit and non-overlap rules.
- Add deterministic assertions to `tests/task_auto_check/script_tests/run.sh` (where `auto_verifier_task` policy is pinned) requiring the combined-set rule and a fail branch for an interaction defect. Coordinate with [the dryrun secret handling task](task-family_dryrun-secret-handling.md), which adds a secret-handling rule to `auto_verifier_task.md`'s `<policy>`, and [the drift broadening task](task-family_drift-broadening-rule.md), which also edits `tests/task_auto_check/script_tests/run.sh`; keep each other's policy clauses and assertions.
- **Out of scope:** changing `task_auto_check`'s scoped re-check or round cap; this task makes the verifier catch interaction defects before they land.

## Acceptance

- `plugins/ai_dev/agents/auto_verifier_task.md` `<policy>` states that the approved set is read together before approval and that an edit whose combination introduces a new blocking issue or unprovable Acceptance is rejected or narrowed.
- `bash tests/task_auto_check/script_tests/run.sh` passes and includes an assertion that fails when the combined-set rule is removed.
- The existing mutually non-overlapping and current-text anchoring rule remains in place.
