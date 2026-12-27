---
description: "Widen macro-loop run control: retry failed/abandoned/parked steps, step-scoped stop, structured answers validated against stored options, and budget top-up."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T22:03:33Z
status: open
reported-by: "Andreas Hoffmann"
---

# Widen macro-loop control for step-scoped and mid-run actions

## Goal

Macro-loop run control covers step-scoped and mid-run actions: a failed, abandoned, or parked step can be retried; stop can target a step; an answer can be validated against the stored question options/default (free text still allowed); and a run's budget can be topped up mid-run while params and agent stay immutable.

## Context

- `requeue` in `src/service.ts` refuses any record whose status is not `dispatched`, so no verb retries one failed or abandoned step.
- `stop` writes a run-level control with no step target.
- `answer` takes free text only and never uses the stored options/default; it records without ticking, so advancing needs a second `resume`.
- Budget, params, and agent are fixed at `startRun` in `src/run.ts`; budget widening currently exists only through the hot-swap spec edit path in `src/hot-swap.ts`, which copies the reloaded `ast.budget` and lifts a budget pause.
- The archived `macro-loop_step-recovery.md` added step-scoped requeue for stuck `dispatched` records only; `macro-loop_operator-inbox.md` established answer intake; `macro-loop_hot-swap-spec-reload.md` established budget reload.

## Approach

1. Widen `requeue` to accept failed, abandoned, and parked records (or add a `retry` verb) with the same step-scoped control and child cleanup rules the dispatched path uses.
2. Add an optional step target to `stop` so an operator can stop one step/lane without stopping the run; keep the existing run-level stop.
3. Accept structured answers validated against the stored question's options/default (reject an option not in the stored list with an actionable error) while keeping free text as a fallback; keep `answer` record-only and rely on the fast wake from the tick-wake task.
4. Add a budget top-up control that reuses the hot-swap budget path while keeping params and agent immutable; reject attempts to change params or agent mid-run.

## Acceptance

- A failed, abandoned, or parked step can be retried through the step-scoped control and its child cleanup/abandon rules hold; requeueing a dispatched step still works.
- `stop` accepts an optional step target and stops only that step; a run-level stop still stops the run.
- An answer naming a stored option is accepted and validated; an answer naming a non-option is rejected with the stored options named, while free text is accepted as fallback.
- A budget top-up updates the run budget mid-run without changing params or agent; a params/agent change attempt is refused.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
