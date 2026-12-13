---
description: "Keep an operator stop applied to a run with a parked record, and recover a stopped run that still has a parked record on resume."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-13T17:15:54Z
updated: 2026-12-13T17:15:54Z
status: open
reported-by: Andreas Hoffmann
---

# Keep a stop and a resume correct around a parked record

## Goal

A run with a parked step that the operator stops stays stopped until the operator answers or resumes. `macro resume` on a stopped run whose record is still parked reaches a dispatchable state instead of reporting `running` with a record that can never advance.

## Context

- The `verb === "stop"` branch of `applyControl` walks only `dispatched` records, so a `parked` record keeps its status while `state.run.status` becomes `stopped`.
- The same tick then runs `consumeAnswers`, which restores `state.run.status = restored` from `preParkStatus` whenever no record remains parked. A stop applied to a run whose answer is already on disk is undone in that tick, and `stopReason: "operator"` stays set on a `running` run.
- `resumeStopped` returns early on its `if (!record || (record.status !== "done" && record.status !== "skipped")) return` guard when the record at `stopAt` or the position is `parked`, while the `verb === "resume"` branch of `applyControl` has already set `state.run.status = "running"`. The run reads `running`, `service.resume` then refuses with `run is running`, and only `macro answer` moves it.
- `service.stop` writes the control file with no status guard, and `isActiveRun` includes `awaiting_operator`, so the stop tick runs.
- Prior art: `tasks/archive/macro-loop_resume-adopts-answered-parked-run.md` covers the answered parked run, and `tasks/archive/macro-loop_resume-from-stopped.md` covers the failed or abandoned step. Neither covers a still-parked record.

## Approach

1. In `consumeAnswers`, restore `preParkStatus` only while `state.run.status` is still `awaiting_operator`. A `stopped` or `paused` status set by `applyControl` wins, and the answer stays durable for the resume.
2. In the stop branch, keep the parked records in place and record that the run is stopped with an open question, so a later resume can tell the two stopped shapes apart.
3. In `resumeStopped`, when the record at the position is `parked`, leave the run `awaiting_operator` rather than setting `running` over it, so `macro answer` and the answered-parked resume path can advance it.
4. Keep the stop and resume log lines as they are, and add the parked step id to the resume line when the resume leaves the run waiting.

## Acceptance

1. A test stops an `awaiting_operator` run with no answer and asserts the run stays `stopped` and the record stays `parked`.
2. A test resumes that stopped run and asserts it reads `awaiting_operator` rather than `running`, and that `macro answer` then advances it.
3. A test stops an `awaiting_operator` run whose answer is already on disk and asserts the run stays `stopped`, the answer is not consumed, and a later resume consumes it.
4. The answered-parked resume test from `macro-loop_resume-adopts-answered-parked-run` still passes.
