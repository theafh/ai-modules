---
description: "Move task_implement's implemented stamp after tests and verification pass, so a task is never stamped done on an untested tree."
scope: plugins/ai_dev/skills/task_implement
created: 2026-12-27T10:34:14Z
updated: 2026-12-29T11:07:29Z
status: finished
implemented-by: "Andreas Hoffmann"
design-extended: false
reported-by: "Andreas Hoffmann"
---

# Stamp implemented only after tests and verifications pass

## Goal

`task_implement` builds tests and runs every Acceptance-named verification before stamping `status: implemented`, `implemented-by`, `design-extended`, and `updated`. Step 5 stops at implementation; the stamp lands only after the step 7 checks pass, matching the skill's own stop condition that work is done once every Acceptance-named check and cheap repo surface have passed.

## Context

- `plugins/ai_dev/skills/task_implement/SKILL.md` `<workflow>` opens "Run in order." Step 5 "Implement in order" contains "Honor the base skill's `<backward_move_guard>`, stamp `status: implemented`, write `implemented-by` resolved via `<user_name_chain>`, and bump `updated`." Step 6 is "Build the tests." and step 7 is "Cross-check, then run the verifications the acceptance names." The `<boundary>` says the skill "stamps `implemented` in place, and stops at work done once every Acceptance-named check plus the cheap repo surfaces have passed."
- In session `ses_d4e0224f5ffeH7wyDSUQBucAqI` (2026-12-26), the agent stamped `implemented` at 11:32:27 before targeted tests ran; `local_error_bytes_out` failed at 11:40:43 and `reconciliation` failed at 11:44:43, test files were edited afterward, and the task was never re-stamped. A class sweep found seven further in-window instances.
- [The implement base-skill-read task](task-family_implement-base-skill-read.md) edits the same skill and `tests/task/script_tests/contract_run.sh`; coordinate the step-5 wording and test assertions.

## Approach

- Rewrite step 5 of `plugins/ai_dev/skills/task_implement/SKILL.md` to stop at implementation, keeping the boundary-decision and design-extended assessment rules where they belong. Move the `status: implemented` stamp, `implemented-by`, `design-extended`, and `updated` bump into a new numbered step inserted after "Cross-check, then run the verifications the acceptance names." and before "Update docs and versions", renumbering "Update docs and versions" to follow it, and rewrite the `<boundary>` opening sentence so the stop condition precedes the stamp: ``task_implement does the work, stops at work done once every Acceptance-named check plus the cheap repo surfaces have passed, and then stamps `implemented` in place.``
- Pin the order in `tests/task/script_tests/contract_run.sh`: assert that the stamp sentence appears after the test-building and verification steps and before "Update docs and versions", and assert step 5 no longer carries the stamp. Also assert that the `<boundary>` opening sentence names the stop condition before the stamp mention, so a revert to the stamp-first wording fails.
- **Ship order with the sibling task:** this task lands first; the implement base-skill-read task (`tasks/archive/task-family_implement-base-skill-read.md`) applies its base-skill-read and identity-resolution wording to the new post-verification stamp step, and whichever task lands second preserves the other's step wording and `contract_run.sh` assertions.
- **Out of scope:** changing what `task_audit` or `task_finish` verify after the stamp; this task only fixes when `task_implement` writes it.

## Acceptance

- In `plugins/ai_dev/skills/task_implement/SKILL.md`, step 5 "Implement in order" no longer contains `status: implemented`; a later numbered step after "Build the tests" and "Cross-check, then run the verifications the acceptance names" stamps `status: implemented`, `implemented-by`, `design-extended`, and `updated`.
- `rg -n "status: implemented" plugins/ai_dev/skills/task_implement/SKILL.md` matches only the post-verification stamp step, and the `<boundary>` still states the stop condition in matching order.
- `bash tests/task/script_tests/contract_run.sh` passes and includes assertions that fail if the stamp returns to step 5, precedes the verification step, or lands after "Update docs and versions".
