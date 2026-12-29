---
description: "Make the macro-loop desktop flyout show live progress, budgets, open questions, and terminal labels, and wire its per-run pause/resume/stop/answer/requeue controls."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-29T19:20:40Z
status: finished
implemented-by: "Andreas Hoffmann"
design-extended: false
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

1. Compute row fields once in `src/summary.ts`/`runs` (current verb, elapsed/bound, work item, budget/token indicators, open-question indicator, done/stopped label with stopReason, and top-level loopIteration) so the GUI stays a thin renderer: `gui/init.js` renders the `position` cell and every row field from the `runs` payload. Remove the duplicated `positionCellOf` in `gui/init.js`; `src/summary.ts`'s `positionCellOf` already reads `entry.loopIteration ?? entry.currentStep?.loopIteration` and keeps `iteration K` for a paused/stopped run whose `currentStep` is null.
2. Render the open-question indicator and, in the per-run detail view, the parked question's text, options, default, and context for a live parked run, reading that payload through the status/detail surface that exposes it (introduced by [the step-diagnosis task](macro-loop_step-diagnosis-surface.md)) rather than from the registry row, which keeps only question ids; render done vs stopped labels from status/stopReason.
3. Add a per-run detail view rendered inline as an expanded section inside the existing `flyout` dialog (one `AddDialog`, so `test/panel.test.ts`'s `expect(gui.dialogs).toHaveLength(1)` and `title === "Macro loop"` assertions still hold), carrying pause/resume/stop/answer/requeue controls wired to the existing RPC, with confirmation for stop; collapse terminal runs behind a "Show finished" toggle and avoid calling `stats` for terminal runs unless shown.
   Control inputs, visibility, and refusal display:

   | Control | RPC call and input | Shown when | Source of step/text |
   | --- | --- | --- | --- |
   | Pause | `pause { run: entry.runId, repo: entry.repo }` | `entry.status === "running"` | — |
   | Resume | `resume { run: entry.runId, repo: entry.repo }` | `entry.status` is `paused`, `stopped`, `failed`, or `awaiting_operator` | — |
   | Stop | `stop { run: entry.runId, repo: entry.repo }` after a confirmation step | any active (non-terminal) run | — |
   | Requeue | `requeue { run: entry.runId, step, repo: entry.repo }` | `entry.dispatchedSteps` contains a record with `dispatchedAt !== null && elapsedMs > boundMs` | `step` = that record's `id` (the first stale record, the same predicate and choice `recoveryHintOf` makes in `src/registry.ts`) |
   | Answer | `answer { run: entry.runId, step, text, repo: entry.repo }` | `entry.openQuestions.length > 0` | `step` = `entry.openQuestions[0]` (same choice `recoveryHintOf` makes); when the parked question carries `options`, render them as selectable choices and send the chosen option as `text`, otherwise `text` = operator-entered text from a `ctx.CreateEditor` field in the detail view; `by` omitted so the service defaults to `"operator"` |

   The answer options rule matches [the run-control task](macro-loop_run-control-step-scope.md), which rejects an answer naming no stored option when the question carries options; render the service's validation error in the detail view as the control-failure line above.

   Render a control failure as one error line in the detail view (beside the controls), cleared on the next successful control call or poll: both a thrown `callRpc` failure (`!response.ok`) and a `{ ok: false, error }` result body from the service (which arrives with a successful RPC response) display that error text, and neither is swallowed.
4. Refresh the flyout from the `events.changed` RPC event the bar task emits when a run's summary changes, keeping the 5-second poll as fallback; do not emit a second `events.changed` source from the flyout.
5. Add tests in `test/summary.test.ts`, `test/status-position.test.ts`, and `test/panel.test.ts` for the new row fields, the loopIteration fix, parked-question rendering, terminal labels, the Show finished toggle, and the detail controls.

## Acceptance

- Flyout rows show current verb with elapsed/bound, work item, budget/token indicators, and open-question indicator; paused/stopped runs keep `iteration K` from the top-level `loopIteration`.
- A live parked run shows its open question text, options, default, and context (read from the status/detail surface, not the registry row) and an answer affordance offering stored options as choices; done and stopped labels are distinguishable with stopReason.
- A per-run detail view offers pause/resume/stop/answer/requeue wired to the RPC (stop asks for confirmation); terminal runs are collapsed behind "Show finished" and their stats are not fetched while collapsed.
- The flyout refreshes on the `events.changed` event the bar task emits when a run's summary changes, with the polling fallback still refreshing the flyout; panel/status-position/summary tests pass.
- New tests in `test/summary.test.ts`, `test/status-position.test.ts`, and `test/panel.test.ts` cover the new row fields, the loopIteration fix, parked-question rendering, terminal labels, the Show finished toggle, and the detail controls; each new test fails against the pre-change tree and passes after the change.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
