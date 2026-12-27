---
description: "Make the macro-loop desktop flyout show live progress, budgets, open questions, and terminal labels, and wire its per-run pause/resume/stop/answer/requeue controls."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T23:14:17Z
status: open
reported-by: "Andreas Hoffmann"
---

# Show real progress and controls in the macro-loop flyout

## Goal

The desktop flyout renders each run's real progress (current verb with elapsed/bound, work item, budgets/tokens, open questions, and done/stopped labels with stopReason) and offers per-run pause/resume/stop/answer/requeue controls wired to the existing RPC, with terminal runs collapsed behind a "Show finished" toggle.

## Context

- `gui/init.js` renders Run, Repository, Liveness, Position, Heartbeat, Statistics, Recovery, and only a Close button. It never reads `currentStep.verb`, elapsed/bound, `currentWorkItem`, `budgets`, `spentTokens`, `openQuestions`, `stopReason`, or `currentStep.session`, though the registry publishes them.
- `positionCellOf` in `gui/init.js` drops `loopIteration` when `currentStep` is null (it reads only `entry.currentStep.loopIteration`), diverging from the server's snapshot which keeps the top-level `loopIteration` for a paused/stopped run; the real stopped run had `loopIteration: 134` and `currentStep: null`.
- Open questions are published but never rendered; `recoveryHintOf` in `src/registry.ts` returns the awaiting-operator answer recipe only once liveness is `stalled` (a non-stalled entry carries only the stale-dispatched-step requeue hint), so a live parked run shows no question and no answer affordance. Done and stopped both read `terminal`.
- `src/rpc.ts` already exposes pause/stop/resume/requeue/answer and the manifest declares `server-write`; `events.changed` is declared but never emitted, and the flyout polls every 5 s and calls `stats` per entry including terminal ones. [The bar run-identity and changed-event task](macro-loop_bar-run-identity-and-changed-event.md) owns emitting `events.changed` on a summary change; this task consumes that event in the flyout and keeps the poll as fallback. Both tasks edit `src/summary.ts`, so keep each other's summary fields.
- Archived `macro-loop_status-bar-flyout.md`, `macro-loop_flyout-stats-and-hint-rendering.md`, and `macro-loop_flyout-width-and-hover-overview.md` built the current read-only flyout; this task adds the missing progress data and controls.

## Approach

1. Compute row fields once in `src/summary.ts`/`runs` (current verb, elapsed/bound, work item, budget/token indicators, open-question indicator, done/stopped label with stopReason, and top-level loopIteration) so the GUI stays a thin renderer; fix `positionCellOf` to use the entry's top-level `loopIteration`.
2. Render open questions and an answer affordance for a live parked run, and render done vs stopped labels from status/stopReason.
3. Add a per-run detail view carrying pause/resume/stop/answer/requeue controls wired to the existing RPC, with confirmation for stop; collapse terminal runs behind a "Show finished" toggle and avoid calling `stats` for terminal runs unless shown.
4. Refresh the flyout from the `events.changed` RPC event the bar task emits when a run's summary changes, keeping the 5-second poll as fallback; do not emit a second `events.changed` source from the flyout.
5. Add tests in `test/summary.test.ts`, `test/status-position.test.ts`, and `test/panel.test.ts` for the new row fields, the loopIteration fix, parked-question rendering, terminal labels, the Show finished toggle, and the detail controls.

## Acceptance

- Flyout rows show current verb with elapsed/bound, work item, budget/token indicators, and open-question indicator; paused/stopped runs keep `iteration K` from the top-level `loopIteration`.
- A live parked run shows its open question and answer affordance; done and stopped labels are distinguishable with stopReason.
- A per-run detail view offers pause/resume/stop/answer/requeue wired to the RPC (stop asks for confirmation); terminal runs are collapsed behind "Show finished" and their stats are not fetched while collapsed.
- The flyout refreshes on the `events.changed` event the bar task emits when a run's summary changes, with the polling fallback still refreshing the flyout; panel/status-position/summary tests pass.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
