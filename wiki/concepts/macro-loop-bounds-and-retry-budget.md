---
title: Macro-loop step bounds and retry budget
created: 2026-12-03
updated: 2026-12-09
type: concept
tags: [opencode, plugin]
confidence: high
---

# Macro-loop step bounds and retry budget

A `.macro` spec gives each step a wall-clock bound, and the macro-loop runtime kills a child that runs past it. The bound and the step's `on_error` retry policy draw on the same per-step retry counter, so the two cannot be chosen independently. This page records that mechanism, because a spec author who reads `retry(1)` as "one policy retry" will mis-size every step that can also hit its bound.

## Definition

A step line may carry a literal `bound=`, and a step without one takes `DEFAULT_BOUND`, 30 minutes: [`ast.ts`](../../harness-plugins/opencode_v2/macro-loop/src/language/ast.ts) defines the constant and [`parser.ts`](../../harness-plugins/opencode_v2/macro-loop/src/language/parser.ts) gives it to a step that omits a bound. The bound measures active work, not wall-clock time from dispatch: the runtime excludes every stretch the run spends paused or awaiting an operator answer, and every stretch a dispatched child spends waiting on a host question prompt, so operator time never kills a running step. Within that active time the bound is a hard kill, not a soft deadline: the runtime interrupts the child rather than asking it to wrap up.

The reconcile loop in [`tick.ts`](../../harness-plugins/opencode_v2/macro-loop/src/tick.ts) acts once the step's paused-excluded elapsed has passed its bound. [`state.ts`](../../harness-plugins/opencode_v2/macro-loop/src/state.ts) carries `boundElapsedMs`, which subtracts a record's banked and still-open excluded intervals from `now - dispatchedAt`, and reconcile compares that value to `boundMs` instead of a raw `dispatchedAt + boundMs`. On the first overrun it interrupts the child, increments `record.retries`, and re-dispatches it; a fresh dispatch resets the excluded time, so the retry gets the full bound. On the second overrun it marks the step `failed` with the summary "child produced no return past its bound". That one automatic re-dispatch is the runtime's bound retry.

A bound kill is recorded as its own event, not as a generic lost child. Reconcile appends `bound_overrun` carrying the step, verb, attempt, retries, tokens with their source (`measured` or `unreadable`), and duration, and it checkpoints the killed attempt to `checkpoint/<step-id>.json` under the run directory through [`checkpoint.ts`](../../harness-plugins/opencode_v2/macro-loop/src/checkpoint.ts). The record keeps that attempt's figures as `priorAttempt`, and the retry's brief carries a prior-attempt block naming the checkpoint path, the attempt's verb, duration, and tokens, and telling the child to read the checkpoint and the worktree first and continue from what the previous attempt established instead of repeating completed work. `dispatch` emits the block only for the attempt the checkpoint names (`forAttempt` equals the attempt being dispatched), so a later re-dispatch never receives a stale path. A checkpoint write that fails logs `checkpoint_failed` with the step and the reason, leaves `priorAttempt` unset, and does not block the retry. `aggregateStats` in [`stats.ts`](../../harness-plugins/opencode_v2/macro-loop/src/stats.ts) counts `bound_overrun` into the verb's `lost` count and `lostDurations`, so the renamed event still sizes a `bound=`.

The excluded time is one interval per dispatch, held on `StepRecord` as `boundPausedAt` (the open interval's start) and `boundPausedMs` (the banked total). A `pause` control, a spent budget dimension, and a `park` open it at the transition instant; the per-tick check opens it when a child's session has a pending permission request whose `action` is `question`, and closes it once the wait ends. Whether the host surfaces a child blocked on its question prompt as such a permission request, rather than through its separate `form` event surface, is a verification gap rather than an established fact: the only evidence in the repository is the stub host in [`deps.test.ts`](../../harness-plugins/opencode_v2/macro-loop/test/deps.test.ts), which returns the request the test writes, and no provider documentation has been checked for it. The read fails safe, because an absent or unmatched request leaves that wait inside the bound clock instead of excluding it. A first-observed question opens at `run.lastTickAt`, the previous tick's instant, so a bound shorter than one tick interval never fires on the ask and a question left open across a plugin restart excludes the downtime. `macro status` reads the same paused-excluded elapsed, so the current step's time against its bound freezes while the operator is being waited on.

The bound is the last resort, not the first test. When the bound is longer than the idle grace period, reconcile first asks whether the child has already finished its turn without writing a return; that case is nudged and then failed long before the bound, as the next section describes. A bound shorter than the grace period keeps its own branch, so a lost child under a tight bound is still retried before the liveness check can see it.

## An idle child is a lost return

A child that has gone idle and written no return is nudged once, then treated as a lost return after a second 60-second grace window, so a finished child neither holds its step until an hours-long bound expires nor loses its work to a retry that one prompt could have prevented. The check reads the session's own liveness through the spawner's `state` seam: [`deps.ts`](../../harness-plugins/opencode_v2/macro-loop/src/deps.ts) defines `ChildState`, carrying the session's `outcome`, its `idleAt` and `busyAt`, the two background flags, and the tri-state `liveDescendant`. The plugin's `state` implementation in [`index.ts`](../../harness-plugins/opencode_v2/macro-loop/src/index.ts) maps them from `ctx.session.get`.

The idle test compares the two timestamps rather than reading `time.idle` alone, because `time.idle` keeps the previous execution's end while a new execution runs: a session is currently idle only when `idleAt` is set and not older than `busyAt`. A busy child, a child in provider retry, and a child with background work still running all keep waiting. The nudge and the failure both require the runtime's own liveness read to prove nothing is running: a definite empty session tree (`liveDescendant === false`) and no background work held. An unreadable tree (`null`) holds the step instead, so the runtime never claims an absence it could not observe. An idle session with `outcome: null` is failed as a finished turn with an unknown outcome, because an idle macro child has no other legitimate reason to stop without a return.

The first grace window sends one nudge rather than failing the step. The nudge restates the step id, the canonical `mailbox/<step-id>.json` path, and the session id, says nothing is running for the session as far as the liveness read shows — no live subagent and no background work held — tells the child not to redo work, and asks it to write the return with `macro_return` or the file contract. It deliberately makes no claim that a shell is absent, because the runtime cannot see a shell whose idle event it missed. One nudge per dispatch is the contract: `StepRecord.nudgedAt` records the send, so the next tick does not re-nudge, and `dispatch` clears it so a retried attempt gets its own single nudge. The second window is measured from `nudgedAt`, not from `idleAt`, because `idleAt` keeps its old value while the nudged execution runs; a record that has been nudged fails one grace window after the nudge, and only once the child is idle again. A nudge whose `prompt` throws logs `nudge_failed` and fails the step on that tick through the ordinary failure path, because the session cannot be woken.

Background work is the one fact the session record does not carry. The plugin registers the `experimental.idle` hook, keeps the set of child sessions whose `background` list was non-empty, and reports that through `state`. The hook's record spans one plugin instance, and the host runs one instance per location, so the instance that sees a lane child's idle event is not the instance ticking the run: the lane child works in its own worktree while the main checkout ticks the run. The location boundary is bridged by a marker file under the run directory, keyed by the child session id. An idle event with a non-empty `background` list writes the marker, after resolving the run directory by scanning the run roots behind `runRootsFor(repo)` for a step record carrying that session id; the next idle event for the session with an empty list removes it. The hook writes only its own marker files, never `state.json`, because the tick owns the whole-document write and the hook cannot reach the ticker's in-flight gate. The ticking instance's `state` resolves the same run directory, reads the marker, and ORs it into the background decision beside the hook set; the session-tree result is reported separately as `liveDescendant` rather than folded into that boolean, so an unreadable tree holds the step instead of reading as idle. A shell in another worktree therefore holds the step just as a same-location shell does. The marker records the server's pid and process start time, and a reader ignores one from a different process, so a marker left by a previous server cannot hold a step to its bound; a dispatch clears the marker so a new attempt starts clean. The session tree remains the fallback for subagents, which are sessions and therefore visible across locations even when the hook is not. The tick persists the resulting flag on the step record through `setBackgroundFlag`, so the flag survives between ticks and only a definite empty observation clears it. A server restart does not carry a shell: the new process ignores the previous process's marker, and its first definite observation clears the persisted flag, so a shell that outlives the restart is not held to the bound. A still-running subagent is held across the restart by the session tree, not by the marker or the persisted flag.

The failure path is the ordinary one. Reconcile marks the record `failed` with `owedAction: "failure"`, counts the session's measured usage, and appends a `return_missing` log line carrying the step, verb, attempt, session, outcome, idle time, and duration. The step's `on_error` policy then applies exactly as it does for any other failure, so `retry(n)` re-dispatches and `skip` or `stop` behaves as usual.

A retry can still race a return that lands after the failure. The lost-return failure sets a `lostReturn` flag on the record, and `dispatch` reads the canonical mailbox before creating a new child: a valid return for the record's current session is accepted through the ordinary return path instead of spawning, so the retry adopts the finished attempt's work rather than renaming it aside and repeating it. A canonical file whose session belongs to an earlier attempt, or one that a policy retry already consumed, is not adopted: the flag only marks a lost-return window, and a fresh dispatch clears it and moves a genuinely stale file aside while counting its self-reported tokens.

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

A bound is a measurement, not a round number. The runtime records completed step durations, and `macro stats` reports percentiles plus the censored durations of `bound_overrun` entries, so a bound comes from observed runs rather than a hand sample ([request concurrency queue](request-concurrency-queue.md) is the sibling mechanism that sizes its admission window from measured usage). Where no run has measured a verb, the value is a stated default rather than a measurement.

## Related concepts

- [Macro-loop lane isolation](macro-loop-lane-isolation.md): the worktree and branch each parallel lane runs in, and the fold whose failure the `on_error` policy settles.
- [Task lifecycle and status rules](task-lifecycle-and-status-rules.md): the status a `skip` leaves an item in when a loop abandons it.
- [OpenCode plugin loading](opencode-plugin-loading.md): how the harness package that runs these specs is deployed.

## Derived from

- `harness-plugins/opencode_v2/macro-loop/src/tick.ts`: the reconcile loop, the paused-excluded bound branch, the idle-without-return branch, the lost-return adoption in `dispatch`, and the policy retry branch.
- `harness-plugins/opencode_v2/macro-loop/src/background.ts`: the cross-location marker, its pid and start-time check, and the combined background decision.
- `harness-plugins/opencode_v2/macro-loop/src/state.ts`: `boundElapsedMs`, the `boundPausedAt`/`boundPausedMs` excluded-interval fields, the `background`/`lostReturn` record flags, and the `priorAttempt` field a bound overrun hands to its retry.
- `harness-plugins/opencode_v2/macro-loop/src/checkpoint.ts`: the `checkpoint/<step-id>.json` write a bound overrun and a stop both use.
- `harness-plugins/opencode_v2/macro-loop/src/deps.ts`: the `ChildState` liveness seam and the `questionPending` child-question poll.
- `harness-plugins/opencode_v2/macro-loop/src/index.ts`: the `experimental.idle` hook, the marker write, the `state` implementation, and the `questionPending` poll over `ctx.permission.list`.
- `harness-plugins/opencode_v2/macro-loop/src/language/ast.ts`: the `DEFAULT_BOUND` of 30 minutes.
- `harness-plugins/opencode_v2/macro-loop/src/language/parser.ts`: where a step that omits `bound=` receives `DEFAULT_BOUND`.
- `harness-plugins/opencode_v2/macro-loop/specs/`: the shipped specs that carry the literal bounds and policies.
