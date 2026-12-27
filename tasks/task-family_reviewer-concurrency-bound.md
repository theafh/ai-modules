---
description: "Bound task_auto_check reviewer helper concurrency and require wave-based fan-out so one run cannot spawn dozens of reviewer sessions at once."
scope: plugins/ai_dev/skills/task_auto_check
created: 2026-12-27T10:34:14Z
updated: 2026-12-27T10:34:14Z
status: open
reported-by: "Andreas Hoffmann"
---

# Bound task_auto_check reviewer fan-out

## Goal

`task_auto_check`'s `<reviewer_stances>` states a maximum number of `auto_reviewer_task` helpers in flight per run (for example three or four) and requires the orchestrator to dispatch reviewers in bounded waves, waiting for each wave before starting the next. A single run therefore cannot multiply one stance per issue into an unbounded live-session fan-out, and a batch of runs cannot oversubscribe the harness without an explicit cap.

## Context

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<reviewer_stances>` opens "Spawn `auto_reviewer_task` once per applicable stance." and names no concurrency cap or fan-out disclosure anywhere; `<helper_wait>` defines no count limit, `<loop_bounds>` caps rounds, and `<plan_repairs>` invokes each applicable stance.
- In session `ses_d682e6581ffd2b5bUYmROX3885` (2026-12-21, no-cms), three runners each spawned 11–12 reviewer helpers in parallel, producing 25+ live sessions; the user interrupted and relaunched with an injected serial constraint. A class sweep found 105 in-window dumps with parallel reviewer spawns.
- [The concurrent-modification guard task](task-family_auto-check-concurrent-guard-check.md) edits the same skill and `tests/task_auto_check/script_tests/run.sh`; coordinate clauses and assertions.

## Approach

- Add a concurrency bound to `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<reviewer_stances>` (and point `<plan_repairs>` at it): at most a stated number of reviewer helpers in flight per run (suggest three or four), with reviewers dispatched in waves that save and wait for each wave's returns before launching the next; keep the per-stance selection unchanged.
- State that the bound applies to each `task_auto_check` run and that the orchestrator waits through `<helper_wait>` rather than firing the whole stance set at once. Add deterministic assertions to `tests/task_auto_check/script_tests/run.sh` pinning the cap and wave-wait rule.
- **Out of scope:** adding a global scheduler across parallel `task_auto_check` runs; this task bounds the helpers one run spawns.

## Acceptance

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<reviewer_stances>` states a numeric in-flight cap for `auto_reviewer_task` and requires bounded waves that wait for each wave's returns before the next; the text no longer reads as an unbounded "once per applicable stance" dispatch.
- `bash tests/task_auto_check/script_tests/run.sh` passes and asserts the cap and wave rule; removing the cap sentence makes the assertion fail.
- The stance list itself and the lazy stance selection remain intact.
