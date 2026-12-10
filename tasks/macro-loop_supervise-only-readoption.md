---
description: "Re-adopt stranded active runs on setup in a supervision-only mode that processes recorded returns and answers but never re-dispatches a child the host may have resumed."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-10T08:57:03Z
updated: 2026-12-10T10:01:22Z
status: checked
reported-by: Andreas Hoffmann
---

# Re-adopt stranded runs for supervision without re-dispatch

## Goal

A macro run left `running` by a reload or restart is re-adopted by the plugin's `setup` in a supervision-only mode: the tick processes a recorded return, a queued answer, reminders, and child settlement, but never fails or re-dispatches a step whose child the host may have resumed. A recorded return sitting unread is processed on the next tick instead of waiting for a manual `macro resume`, and no second child is ever created.

## Context

- The ownership rule is deliberate. `tickableRuns` returns only `service.runDirs()` (`src/index.ts:107-115`), `src/service.ts` keeps `trackedRunDirs`, and only `run` and `resume` add to it (`src/service.ts:97`, `147-164`). `setup` registers the interval but ticks nothing on boot (`src/index.ts:401-403`).
- `wiki/concepts/macro-loop-run-ownership.md` records why boot adoption was removed: a boot tick reached `schedule → dispatch` and created a second child for a step whose child the host had resumed after a restart. The duplicate only happens when the boot tick decides the recorded child is lost.
- The observed failure: a long run recorded a child return at `00:36:52` and did not process it until `07:14:44`, while the same host process kept ticking another run every 30 seconds. The run was `running`, its mailbox was valid, and no owner visited it.
- The tick's phases are ordered in `tick.ts:2920-2971`: `applyControl`, `reconcile`, `hotSwap`, `consumeAnswers`, `routeReminders`, `settleAll`, then `schedule` and a second `settleAll`. The re-dispatch path is `reconcile` failing a lost return and `schedule` dispatching the retry; `deps.spawner.state` (`src/deps.ts:86`) is how a child's liveness is read.
- The registry store is process-wide and cross-repository (`createRegistry` and `defaultRegistryDir` in `src/registry.ts`), and `service.registry` merges published entries with a disk fallback (`src/service.ts:203-232`).
- The operator-facing wording that separates "no live owner, resume it" from "owned but wedged, reload first" is owned by `macro-loop_recovery-recipe.md`.

## Approach

1. **Discover adoptable runs on setup.** After building the service, read the registry store with `deps.registry.read()` and the instance's run roots with `activeRunsIn`, keep active runs whose published heartbeat is stale or absent, and add them to the service's tracked set in supervise-only mode. A fresh heartbeat means another instance owns the run, so skip it.
2. **Claim before ticking.** Write an exclusive per-run lease, an `O_EXCL` file or an atomic rename carrying an instance token and timestamp, so two plugin instances in one host process cannot both adopt one run. Refresh the lease on each tick and release it on dispose, and skip a run whose lease another live instance holds.
3. **Supervise only.** Pass the per-run mode into the tick as a `RuntimeDeps` predicate such as `allowDispatch(runDir)`, defaulting to allow so existing tests keep their signature. In supervise-only mode the tick runs `applyControl`, `reconcile` for read-only child observation, `hotSwap`, `consumeAnswers`, `routeReminders`, and `settleAll`, and suppresses the lost-return failure and the retry `dispatch` for a `dispatched` step.
4. **Leave supervision safely.** Clear the mode when the recorded child is observed busy (the host resumed it), reaches a terminal state, the step's bound elapses, or the operator runs `macro resume`. `service.resume` on a supervise-only run clears the mode and ticks normally, and a `run` start is never supervise-only.
5. **Preserve the existing refusal.** A tracked run that is not supervise-only keeps the `run is running` refusal (`src/service.ts:150-153`). The user-facing wording for the wedged case is owned by `macro-loop_recovery-recipe.md`.

**Out of scope:** the recovery-hint wording in `macro status` and `macro registry`, which `macro-loop_recovery-recipe.md` owns; changing the explicit-resume adoption path for a paused or stopped run.

## Acceptance

1. A run left `running` with a recorded return on disk is adopted on `setup`, the return is processed so the step advances, and the log carries no second `dispatch` for that step.
2. A run left `running` with a `dispatched` step and no return is adopted on `setup` and does not re-dispatch: the step record stays `dispatched`, no new child session is created, and the guard holds even when the recorded child's session reads idle.
3. `macro resume` on a supervise-only run clears the mode and ticks normally, so the next tick may dispatch.
4. A second instance's `setup` does not claim a run whose lease is held; after the first instance disposes, the second claims and supervises it.
5. A run with a fresh heartbeat is not adopted, so two owners never tick one run.
6. `bun test`, `bun run typecheck`, and `make plugin-test` pass in the package.
