---
description: "Require task_auto_check and auto_gate_task to reject a dry-run return produced against different task bytes, so a stale r<N>-dryrun.txt cannot reach the gate."
scope: plugins/ai_dev
created: 2026-12-27T10:34:14Z
updated: 2026-12-27T10:34:14Z
status: open
reported-by: "Andreas Hoffmann"
---

# Reject a stale dry-run before the task_auto_check gate call

## Goal

`task_auto_check` and `auto_gate_task` require the named `r<N>-dryrun.txt` to have been produced against the current task bytes, not merely to exist and be readable. The orchestrator records the target task's content hash or `updated` stamp with the dry-run and checks it before the gate call; the gate returns `status: unassessable` when the saved dry-run does not match the task as it now stands. An edit made after the dry-run therefore triggers a fresh dry-run instead of reaching the gate with a stale return.

## Context

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<gate>` verifies that the named `r<N>-dryrun.txt` "exists and is readable" and stops when it is "absent or unreadable"; it has no check that the dry-run matches the current task bytes. `plugins/ai_dev/agents/auto_gate_task.md` `<policy>` returns `unassessable` when the path is "missing or unreadable", also without a freshness check.
- In session `ses_d6c3ac498ffdivjyhchwhvqcuy` (2026-12-20), the round-3 dry-run returned `implementable: no` with finding `dr1`; the agent fixed `dr1` and edited the task, then invoked `auto_gate_task` with the stale `r3-dryrun.txt` saved before the fix. The gate still stamped `ready: true`; the agent noted "The r3 dryrun was against pre-dr1-fix task; but gate could still assess current task."
- Archive [the gate-requires-dry-run task](archive/task-family_auto-check-gate-requires-dry-run.md) added the missing/unreadable guard; this task adds the stale-input guard.

## Approach

- Record a dry-run freshness marker: in `task_auto_check` `<dry_run>` / `<relay>`, save the task's `updated` stamp and body hash (for example in `r<N>-dryrun-task.txt` or a header in the dry-run prompt/return) at dry-run invocation; before every gate call in `<gate>`, compare the current task's stamp and hash to that marker and stop for a fresh dry-run when they differ.
- In `plugins/ai_dev/agents/auto_gate_task.md` `<inputs>` and `<policy>`, add the matching guard: when the named `r<N>-dryrun.txt`'s recorded task stamp/hash differs from the live task, return `status: unassessable`, `ready: false`, `stamp: none`, write no stamp, and name the stale dry-run as the blocker. Keep the existing missing/unreadable guard.
- Add deterministic assertions to `tests/task_auto_check/script_tests/run.sh` covering a matching dry-run (proceeds), a changed task after dry-run (blocks/refuses), and a missing marker (treated as unassessable).
- **Out of scope:** changing the dry-run's assessment content or the gate's readiness bar.

## Acceptance

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<gate>` requires the dry-run marker to match the live task's `updated` stamp and body hash before invoking the gate and stops for a fresh dry-run on mismatch.
- `plugins/ai_dev/agents/auto_gate_task.md` returns `status: unassessable`, `ready: false`, `stamp: none` when the dry-run marker does not match the live task, and keeps the missing/unreadable guard.
- `bash tests/task_auto_check/script_tests/run.sh` passes with matching, stale, and missing-marker cases; the pre-change files fail the stale case.
