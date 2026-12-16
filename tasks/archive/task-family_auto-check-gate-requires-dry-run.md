---
description: "Make auto_gate_task refuse a task_auto_check call whose named r<N>-dryrun.txt is missing or unreadable, and make task_auto_check verify that file before every gate call."
scope: plugins/ai_dev
created: 2026-12-15T10:28:00Z
updated: 2026-12-16T09:47:41Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Require the gate to reject a missing dry-run input

## Goal

A `task_auto_check` gate call whose named `r<N>-dryrun.txt` cannot be read returns no readiness assessment: `auto_gate_task` returns `status: unassessable`, `ready: false`, and `stamp: none`, names the missing path as the blocker under the verdict's `## Issues`, and writes no stamp. The `auto_shaper_task` read-side gate call keeps its `none supplied` dry-run evidence. `task_auto_check` verifies the dry-run file exists before it invokes the gate, so an absent dry-run return stops the loop instead of reaching a gate that could stamp `ready` without the dry-run findings.

## Context

- `plugins/ai_dev/agents/auto_gate_task.md` `<inputs>` receives that round's `r<N>-dryrun.txt` as a path to read, then closes with "A call without these files runs unchanged." Its `<policy>` rule that returns `status: unassessable` when the gate cannot run to a verdict lists an unreadable task file, an unresolvable skill, and an incomplete assessment, but not a missing mandatory dry-run file. Its `<output_contract>` `dryrun:` line allows `none supplied` "when the call carried no dry-run return, as an `auto_shaper_task` read-side call does", so a missing file in a `task_auto_check` call reads as an ordinary no-dry-run case.
- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<gate>` requires every gate call to name that round's `r<N>-dryrun.txt`, and `<dry_run>` saves the return as `r<N>-dryrun.txt`, but no step verifies the file exists before the gate call. `<relay>` requires saving each helper return byte for byte.
- Observed failure: in session `ses_da60f2ce8ffeiwDJj5x0hn6a1S` (2026-12-09) the round-3 gate prompt named `.task_auto_check/macro-loop_abandoned-child-post-stop-guard/r3-dryrun.txt`; the orchestrator had written `r3-dryrun-prompt.txt` and never saved `r3-dryrun.txt`. The gate recorded `dryrun: none supplied — the supplied path ... does not exist`, still assessed the task, and returned `status: ready`, `ready: true`, `stamp: written`, `blocking_count: 0`. The unsaved dry-run return carried `implementable: no` and a blocking finding. Session `ses_db518ce08ffetd4YFBKRG7Z2ov` (2026-12-06) likewise recorded a missing `r7-dryrun.txt` as `none supplied` and returned `ready: true`.
- The behavior is unchanged at HEAD: `auto_gate_task.md` and `task_auto_check/SKILL.md` carry the same wording as in the observed runs. The archived [implementer dry-run task](task-family_implementer-dry-run.md) added the mandatory dry run and the gate's `dryrun:` line; this task closes the missing-input gap in that contract. The sibling [helper-return wait task](task-family_auto-check-helper-return-wait.md) covers the orchestrator-side return-saving protocol that produced the missing file.

## Approach

1. In `plugins/ai_dev/agents/auto_gate_task.md`, rewrite the dry-run input and outcome rules in place:
   - Make `<inputs>` state that a `task_auto_check` call requires a readable `r<N>-dryrun.txt`, while the `auto_shaper_task` read-side call carries none. Replace "A call without these files runs unchanged." with wording scoped to the optional refuted-citation and scoped re-check inputs, so it no longer excuses a missing mandatory dry-run file.
   - Add to the `<policy>` unassessable rule, or as a new `<policy>` rule beside it, that when a `task_auto_check` call's named `r<N>-dryrun.txt` path is missing or unreadable, the gate returns `status: unassessable` with `ready: false` and `stamp: none`, writes no stamp, performs no assessment, and names the missing path as the blocker under the verdict's `## Issues` per the existing unassessable rule. Keep `status: ready` and `checked` impossible for that call.
   - In `<output_contract>`, scope the `dryrun:` line's `none supplied` form to the `auto_shaper_task` read-side call, add a `| unreadable <path>` alternative to the template line's `dryrun:` value list so the missing-file `task_auto_check` unassessable verdict records `dryrun: unreadable <path>` naming the `r<N>-dryrun.txt` path that could not be read (whether absent or unreadable), and make the unassessable verdict's blocker carry the missing `r<N>-dryrun.txt` path. Keep the existing `dryrun:` line shape for a present dry-run return.
2. In `plugins/ai_dev/skills/task_auto_check/SKILL.md`, add the orchestrator precondition in `<gate>` (or at the end of `<dry_run>`, stated once): before writing a gate prompt or invoking `auto_gate_task` in any round, an isolation replacement, or a refuted-citation re-invocation, verify that the `r<N>-dryrun.txt` the gate prompt names exists and is readable — the round's own file on an ordinary round or an isolation replacement (which belongs to the same round), and the ordinary round's `r<M>-dryrun.txt` on a refuted-citation re-invocation per `<loop_bounds>`, with no new dry run; when it is absent, stop through `<agent_failure_policy>` instead of invoking the gate. Do not let the precondition substitute for the gate's own guard: both checks stay.
3. Update `tests/task_auto_check/script_tests/run.sh` pins in place: update the existing `dryrun:` line pin that the narrowed output-contract wording changes, keep the existing dry-run wiring pins green, and add assertions that pin the gate's missing-dryrun unassessable rule, the read-side-only `none supplied` scope, and the orchestrator's file-existence precondition. Follow the suite's `assert_contains` pattern and place the new assertions in the scenario that pins the dry-run wiring and failure policy, or in a new scenario beside it.

**Out of scope:**

- Changing the `auto_shaper_task` read-side gate call to require a dry run; it keeps its no-dry-run mode.
- Replacing the gate's `task_check` assessment or readiness bar; the missing input only makes the call unassessable.
- A behavioral eval reproducing the missing-file incident; the deterministic script pins prove the contract text.

## Acceptance

1. `plugins/ai_dev/agents/auto_gate_task.md` states that a `task_auto_check` call whose named `r<N>-dryrun.txt` cannot be read returns `status: unassessable`, `ready: false`, `stamp: none`, writes no stamp, and names the missing path under `## Issues`; the unqualified "A call without these files runs unchanged." no longer appears (a replacement names only optional inputs); the `dryrun:` line's `none supplied` form is scoped to the `auto_shaper_task` read-side call; and the `dryrun:` line carries `unreadable <path>` with the named `r<N>-dryrun.txt` path on that missing-dryrun `task_auto_check` unassessable verdict.
2. `plugins/ai_dev/skills/task_auto_check/SKILL.md` states that the orchestrator verifies the `r<N>-dryrun.txt` the gate prompt names exists and is readable before every gate call (the ordinary round's `r<M>-dryrun.txt` on a refuted-citation re-invocation, per `<loop_bounds>`) and routes an absent file to `<agent_failure_policy>` rather than invoking the gate; the existing requirement that every gate call names the round's `r<N>-dryrun.txt` remains.
3. `bash tests/task_auto_check/script_tests/run.sh` passes, and the new pins assert the missing-dryrun unassessable rule, the read-side `none supplied` scope, the `dryrun:` `unreadable <path>` value with the named `r<N>-dryrun.txt` path on that verdict, and the orchestrator precondition. Reverting the product files to their pre-change text makes each new pin fail with a missing-text line while the unchanged existing pins still pass.
