---
title: Macro-loop step bounds and retry budget
created: 2026-12-03
updated: 2026-12-05
type: concept
tags: [opencode, plugin]
confidence: high
---

# Macro-loop step bounds and retry budget

A `.macro` spec gives each step a wall-clock bound, and the macro-loop runtime kills a child that runs past it. The bound and the step's `on_error` retry policy draw on the same per-step retry counter, so the two cannot be chosen independently. This page records that mechanism, because a spec author who reads `retry(1)` as "one policy retry" will mis-size every step that can also hit its bound.

## Definition

A step line may carry a literal `bound=`, and a step without one takes `DEFAULT_BOUND`, 30 minutes: [`ast.ts`](../../harness-plugins/opencode_v2/macro-loop/src/language/ast.ts) defines the constant and [`parser.ts`](../../harness-plugins/opencode_v2/macro-loop/src/language/parser.ts) gives it to a step that omits a bound. The bound is a hard kill measured from the step's dispatch time, not a soft deadline: the runtime interrupts the child rather than asking it to wrap up.

The reconcile loop in [`tick.ts`](../../harness-plugins/opencode_v2/macro-loop/src/tick.ts) acts once `dispatchedAt + boundMs` has passed. On the first overrun it interrupts the child, increments `record.retries`, and re-dispatches it. On the second overrun it marks the step `failed` with the summary "child produced no return past its bound". That one automatic re-dispatch is the runtime's bound retry.

The bound is the last resort, not the first test. When the bound is longer than the idle grace period, reconcile first asks whether the child has already finished its turn without writing a return; that case fails the step long before the bound, as the next section describes. A bound shorter than the grace period keeps its own branch, so a lost child under a tight bound is still retried before the liveness check can see it.

## An idle child is a lost return

A child that has gone idle and written no return is treated as a lost return after a 60-second grace period, so a finished child no longer holds its step until an hours-long bound expires. The check reads the session's own liveness through the spawner's `state` seam: [`deps.ts`](../../harness-plugins/opencode_v2/macro-loop/src/deps.ts) defines `ChildState`, carrying the session's `outcome`, its `idleAt` and `busyAt`, and two background flags. The plugin's `state` implementation in [`index.ts`](../../harness-plugins/opencode_v2/macro-loop/src/index.ts) maps them from `ctx.session.get`.

The idle test compares the two timestamps rather than reading `time.idle` alone, because `time.idle` keeps the previous execution's end while a new execution runs: a session is currently idle only when `idleAt` is set and not older than `busyAt`. A busy child, a child in provider retry, and a child with background work still running all keep waiting. An idle session with `outcome: null` is failed as a finished turn with an unknown outcome, because an idle macro child has no other legitimate reason to stop without a return.

Background work is the one fact the session record does not carry. The plugin registers the `experimental.idle` hook, keeps the set of child sessions whose `background` list was non-empty, and reports that through `state`. The tick persists the flag on the step record through `setBackgroundFlag`, so a restart keeps holding a child whose shells or subagents were still running; only a definite empty observation clears it, and a session the hook has never reported is never cleared that way. The hook holds no `RunState` and writes no `state.json`, because the only per-run serialization is the ticker's own in-flight gate, which `setup` cannot reach. The hook's record spans one plugin lifetime, so a background child whose idle event was missed across plugin downtime is failed at the grace period: the resumed run cannot distinguish it from a finished child.

The failure path is the ordinary one. Reconcile marks the record `failed` with `owedAction: "failure"`, counts the session's measured usage, and appends a `return_missing` log line carrying the step, verb, attempt, session, outcome, idle time, and duration. The step's `on_error` policy then applies exactly as it does for any other failure, so `retry(n)` re-dispatches and `skip` or `stop` behaves as usual.

## The shared retry counter

The bound re-dispatch and the `on_error retry(n)` policy both read and write the same `record.retries` field. The bound branch re-dispatches only while `record.retries < 1`; the policy branch retries only while `record.retries < cap`, then falls through to its base policy (`skip`, `escalate`, or `stop`). The consequence is the design rule:

- After one bound kill, `record.retries` is already 1. A step declaring `retry(1)` therefore gets no policy retry: its next failure goes straight to the base policy. That is the `retry(1) escalate` posture, which makes the runtime's bound retry the only retry and escalates on the second overrun.
- `retry(2)` leaves exactly one policy retry after the bound retry. Stacking `retry(2)` on a step that can be killed at its bound gives two attempts, not three, and one of them is the runtime's.

So a bound and a retry cap are one budget split across two mechanisms, and `retry(1)` is not "one retry" for a step that can be killed at its bound.

## Failure postures

The base policy decides what happens after the retry budget is spent:

- `skip` abandons the current work item and lets the run continue with the next one. A backlog loop uses it so one stuck item does not stop the run.
- `escalate` parks the step for a human decision instead of discarding the work.
- `stop` halts the run. It is terminal in practice: the resume control is accepted only for a `paused` run, so a stopped run is replaced rather than continued. A failed `commit` or `push` takes `stop` because a half-landed change should not be papered over.

## Choosing a bound

A bound is a measurement, not a round number. The runtime records completed step durations, and `macro stats` reports percentiles plus the censored durations of bound overruns, so a bound comes from observed runs rather than a hand sample ([request concurrency queue](request-concurrency-queue.md) is the sibling mechanism that sizes its admission window from measured usage). Where no run has measured a verb, the value is a stated default rather than a measurement.

## Related concepts

- [Macro-loop lane isolation](macro-loop-lane-isolation.md): the worktree and branch each parallel lane runs in, and the fold whose failure the `on_error` policy settles.
- [Task lifecycle and status rules](task-lifecycle-and-status-rules.md): the status a `skip` leaves an item in when a loop abandons it.
- [OpenCode plugin loading](opencode-plugin-loading.md): how the harness package that runs these specs is deployed.

## Derived from

- `harness-plugins/opencode_v2/macro-loop/src/tick.ts`: the reconcile loop, the bound branch, the idle-without-return branch, and the policy retry branch.
- `harness-plugins/opencode_v2/macro-loop/src/deps.ts`: the `ChildState` liveness seam.
- `harness-plugins/opencode_v2/macro-loop/src/index.ts`: the `experimental.idle` hook and the `state` implementation.
- `harness-plugins/opencode_v2/macro-loop/src/language/ast.ts`: the `DEFAULT_BOUND` of 30 minutes.
- `harness-plugins/opencode_v2/macro-loop/src/language/parser.ts`: where a step that omits `bound=` receives `DEFAULT_BOUND`.
- `harness-plugins/opencode_v2/macro-loop/specs/`: the shipped specs that carry the literal bounds and policies.
