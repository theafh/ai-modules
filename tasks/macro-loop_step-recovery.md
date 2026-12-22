---
description: "Give a live run with a stuck dispatched step a supported, documented recovery path instead of hand-edited state.json."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Provide a recovery path for a stuck dispatched step

## Goal

An operator facing a live run with a stuck dispatched step has a supported, discoverable recovery path that needs no hand-edited `state.json`: a step-scoped requeue, or a documented run-wide stop-then-resume recipe that states its tradeoff.

## Context

- `src/tool.ts` exposes pause, stop, resume, and answer verbs, with no step-scoped requeue.
- The README recovery recipes cover stalled runs and parked answers only, and `src/registry.ts` returns a recovery hint only for stalled entries.
- A run-wide recovery exists: `macro_stop` abandons every dispatched record without a valid return and `macro_resume` resets each abandoned record to pending with `dispatchedAt` cleared, but it interrupts every in-flight child and is not documented as the recipe for a stuck dispatched step.
- In `run-20261220231127-d29af4`, the operator hand-edited `state.json` eight times and paused/resumed the run eight times to requeue stuck steps.

## Approach

1. Add a step-scoped requeue path (for example a step target on `macro_resume` or a dedicated requeue control) that resets one stuck dispatched record to pending and interrupts only that child; alternatively document the run-wide stop-then-resume recipe if a step-scoped control is not feasible.
2. Surface the recovery in the registry hint for a stuck or stale dispatched step and in the README recovery recipes, stating what happens to other in-flight children.
3. Add tests in `test/recovery.test.ts` for the step-scoped path (or the documented recipe's tool sequence).

## Acceptance

- A test resets one stuck dispatched record through the supported control, asserts only that record returns to pending and only its child is interrupted while another dispatched record stays dispatched.
- The registry hint for a stale dispatched step names the recovery path, and the README recovery recipes include it with its effect on other children.
- No recovery path requires editing `state.json` by hand.
- The package tests and type check pass.
