---
description: "macro-loop error policy: classify every observed loop failure and retry, recover, stop, skip, or escalate under a budget."
scope: harness-plugins/opencode_v2
created: 2026-11-29T22:34:57Z
updated: 2026-11-30T15:24:12Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: true
---

# macro-loop error policy, retry, and budget

## Goal

Deliver the failure-handling half of `macro-loop`: a classifier that maps every failure the session
store actually shows into a response, and a budget that bounds the run. The policy turns the
operator's hand-written "on any error you stop this loop ... if a task is not redy run task auto
check loop also ... if a task could not made ready try the next one" into explicit, testable rules:
retry what a retry can fix, recover a fresh session from a context limit, skip an independent item,
stop on an unsolvable error, and escalate a decision to the operator.

## Context

The failure classes are measured, not guessed, from the session store and runtime log. The dominant
run-stopper is provider/queue circuit-open: `CircuitOpenError: request-concurrency-queue: provider
circuit open after repeated stalls` aborts a whole batch of children. Context limits arrive in three
shapes: a cold resume of an oversized inactive session, a refusal to start a new session above
350,000 tokens, and a refusal of an at-once token add; the gateway's cold-resume limit is 350,000
tokens after 4 hours idle, as [smart compaction](../plugin_smart-compacting.md) records. Compaction
usually completes and occasionally fails. The child-spawn path is itself a failure mode: `subagent`
calls rejected with `agent: Missing key` before a child existed. Tool-name drift surfaces as `No tool
named "search"` and similar. Permission denial is a repeated `CHARTER.md is protected` guard with a
named escape. Tools abort (interrupted shells, dismissed questions, shutdown). A job can sit at
`status running` with an empty error and recovery column, so a status poll cannot tell "working"
from "died silently". The runtime that consumes this policy is the core runtime; the `escalate`
outcome is the [operator inbox](../macro-loop_operator-inbox.md); the `ask` and budget tokens are
declared by [the macro language](macro-loop_language-and-parser.md).

The deterministic tests these behaviours need are owned by [the test
harness](../macro-loop_test-harness.md), the single owner of every `test/*.test.ts` file: this task
writes no test file, and each `## Acceptance` item below names a behaviour the harness's suites
prove. The harness must prove, per this policy: one classifier row per
message-bearing table entry with its match message, the event- and state-driven rows through the
state-machine suite, the retry/backoff arithmetic and attempt accounting, the
`backoffUntil` restart, the circuit-open wait, the four budget stops with their re-arm, fresh-session
recovery, the spawn-rejection path, the "no return is not done" rule, and the `on_error stop` halt.

## Approach

Build the policy in the `macro-loop` package at `harness-plugins/opencode_v2/macro-loop/` (created by
[the core runtime](macro-loop_core-runtime.md)) as two domain modules beside the runtime:
`src/error-policy.ts` exports `classify(message)` returning one response class from the table and
`nextBackoff(count, ceiling)` returning the delay, where `ceiling` is the 30-minute delay ceiling;
the separate `retry(n)` attempt cap is checked by the caller, not passed here;
`src/budget.ts` exports the counter update and
`exceedsBudget(state, spec, now)`. The runtime's tick calls `classify` on a failed child return and
on a dispatch error, calls `nextBackoff` when a row is retryable, and calls `exceedsBudget` after
every transition before dispatching the next step. The tick call site is the failure-handling branch
of the tick engine in `src/tick.ts`; `classify(message)` is pure over its message and
`exceedsBudget(state, spec, now)` is pure over its inputs, so the harness tests them without the
runtime.

### Classifier

Map each observed failure to exactly one response class. The table is the contract; the
implementation keys on the specific message, never on a log level or a level total (the log's WARN
band is dominated by provider-config lines and its ERROR band by plugin `rpc handler failed` lines,
so level counts are not a failure signal). `Match message (fixture)` is the string the harness
fixture feeds `classify`; a string marked *measured* is quoted from the session store or a source
file, and one marked *illustrative* is a pattern written here because the exact store text is not in
the repository, so the harness matches it as a pattern rather than asserting a quoted measurement.

| Failure | Match message (fixture) | Retryable | Response |
| --- | --- | --- | --- |
| Provider/queue circuit-open | `request-concurrency-queue: provider circuit open after repeated stalls` (measured; the tick matches the message substring, so a `CircuitOpenError:` name prefix does not miss) | No | run-level backoff wait: write `backoffUntil`, leave `run.status: running`, dispatch no child, re-evaluate on the next tick |
| Queue deadline exceeded (no slot) | measured `request-concurrency-queue: no slot within` (`QueueTimeoutError`, raised only when `scheduler.queueDeadlineMs > 0`) | No | the same run-level backoff wait as circuit-open |
| Context limit (new session, cold resume, at-once add) | illustrative `session context limit exceeded`, `context window exceeded`, `failed to add tokens: request exceeds context` | No | `recover_fresh`: discard the oversized context and start a fresh child with a compacted brief |
| Compaction during a step | not a message: the harness `compaction` event; the fixture dispatches the step and withholds the mailbox return | Yes | `compaction`: re-dispatch once, then judge the step on its mailbox file |
| Aborted tool | illustrative `tool aborted` and `request interrupted` | Yes | re-dispatch once, then the step's `on_error` policy |
| Operator stop or interrupt | not a message: the `stop` control file | No | `abandon`: abandon the in-flight child, do not advance when it returns, preserve its partial work |
| Orphaned resource (lost session) | not a message: a step record with a child session id and no mailbox past its bound | Yes, via the lost-child row | `reclaim`: interrupt the lost session with `ctx.session.interrupt`, then apply the lost-child row |
| Permission denied (protected file) | `CHARTER.md is protected` (measured) | No | `escalate` to the operator through the inbox; never retry the same command |
| Tool-name drift (unknown tool) | illustrative `No tool named "<name>"` | No | `fail_fast`: stop the run and write a `log.jsonl` record naming the unknown tool as a harness bug |
| Spawn rejection | `agent: Missing key` (measured in the session store) | No | fail the step with the driver error; `retry(n)` is not applied, only stop/skip/escalate, and no `retries` is consumed |
| Child produced no return past its bound | not a message: `now` past the step's dispatch time plus its bound with no mailbox file | Yes | `redispatch_then_fail`: one re-dispatch, then `failed` |
| Unclassified | any message no other row matches | Yes, only when `on_error retry(n)` | apply the step's `on_error` policy (`stop`, `skip`, `retry(n)`, or `escalate`) |

A row is **retryable** when its response re-dispatches the step after a backoff delay and consumes a
retry attempt. The retryable set is exactly the rows marked Yes: compaction, aborted tool, orphaned
resource (through the lost-child rule), child no return past its bound, and an unclassified failure
whose `on_error` is `retry(n)`. Every other row is non-retryable and adds no retry attempt.

### Retry and backoff

A retryable class waits an exponential delay before its re-dispatch. The parameters are fixed:
base delay 30 seconds, factor 2, and a 30-minute ceiling, so the un-jittered delay is
`min(30s × 2^(retries−1), 30m)`. Jitter adds a uniform value in `[0, 25% of that delay]`, and the
result is persisted as `backoffUntil = now + delay`. The retry cap is the `retry(n)`
policy the step declares (n retries after the first dispatch); the built-in one-re-dispatch rows use
n = 1, and a step that declares no `retry(n)` gets no retry beyond its row's built-in one.

Two counters are distinct and both persist in the step record. `attempts` counts every dispatch
(incremented on every `ctx.session.prompt`, including a `recover_fresh` re-dispatch and a run-level
wait's post-deadline re-dispatch) and drives the `iterations` budget. `retries` counts only a
retryable failure's re-dispatch; it drives the `retry(n)` cap and the retryable backoff exponent
(`nextBackoff(retries, 30m)`). A non-retryable class adds no `retries` on the failure transition and
the failure goes straight to its response, while `attempts` still records the dispatch. A retryable
class increments `retries` once per re-dispatch and stops when `retries` reaches `n`, then routes to
`failed` or the step's `on_error`. Persisting `retries` means a restart cannot reset the cap and grant
more than `n` retries.

**The run-level wait is its own category.** The circuit-open and queue-deadline rows are
marked non-retryable because they do not use the per-step retry schedule; their response is a
run-level wait (below), not a step retry. The `retry(n)` cap is evaluated only on a retryable
failure's re-dispatch, never on the run-level wait's post-deadline re-dispatch, which is the row's
built-in allowance and needs no declared `retry(n)`. That re-dispatch still increments `attempts` for
budget accounting, but it does not increment `retries` and so does not count against `retry(n)`; only
a later retryable failure on that step does.

Backoff state is the step record's `backoffUntil` field, written to `state.json` so a restart keeps
the schedule. The core runtime's step-record enumeration is amended with `backoffUntil` (the earliest
time a pending backoff lets the step retry, absent when no backoff is pending); the core runtime
persists it and reads it on resume.

**Circuit-open is a run-level wait, not a pause.** When the classifier returns the circuit-open row,
the tick writes `backoffUntil` on the failing step's record and leaves `run.status` at `running`; it
dispatches no child and consumes no retry attempt. The wait uses the same exponential schedule keyed
on a run-level consecutive provider/queue backoff counter, `budget.providerBackoffCount`, rather than
the step's attempt count: the tick increments `providerBackoffCount`, then computes
`nextBackoff(providerBackoffCount, 30m)` — `min(30s × 2^(count−1), 30m)` plus the same uniform jitter
in `[0, 25%]`. The counter increments on a circuit-open and on a queue-deadline outcome, and
resets to 0 when a step reaches `verified` or any other non-backoff transition completes, so a
repeated queue deadline escalates on the same schedule as a repeated circuit-open; it is persisted in
`state.json` so a restart keeps the schedule. The tick
re-evaluates the run on each following tick and dispatches again only once `now >= backoffUntil`;
that re-dispatch increments the step's attempt count but is the row's built-in allowance, so it does
not count against `retry(n)`. No `paused` status is written, so no
`macro resume` is needed to wake the run, and the core runtime's `running`-run re-registration
already resumes it after a restart.

### Budget and stop

A run carries a budget: `iterations`, `wallclock`, `tokens`, and `consecutive_errors`. Each counter
has one defined source:

- `iterations` counts dispatches. The tick increments it on every `ctx.session.prompt`, so a
  re-dispatch counts as another iteration.
- `wallclock` is elapsed time from the current budget origin: `now` from the injected `Clock` minus
  `budget.wallclockOrigin`, which `startRun` initializes to `run.startedAt` in `state.json`. A resume
  re-bases only `budget.wallclockOrigin`, so `run.startedAt` stays the run's true start for `status`
  latest-run selection.
- `tokens` is the sum of the `tokens` count in each `mailbox/<step-id>.json` return; the mailbox
  return contract gains an optional `tokens` field, and a return without it contributes 0.
- `consecutive_errors` increments when a step ends `failed` and resets to 0 when a step reaches
  `verified`; an operator-stop `abandoned` step neither increments nor resets it, and a `skip`
  neither increments nor resets it.

Exceeding any budget stops the run at a clean boundary — after the current transition is written to
`state.json` and before the next dispatch — writes a stop record to `log.jsonl`, and sets
`run.status: paused` with `stop_reason: budget`. A budget stop is resumable only as a budget re-arm:
`macro resume` on a `stop_reason: budget` run resets `iterations`, `tokens`, and
`consecutive_errors` to 0, re-bases the wallclock origin to the resume time, clears `stop_reason`,
and writes a `resume` record to `log.jsonl`. Without that re-arm the first tick after a resume would
find the budget still spent and re-stop, so the re-arm is part of resume rather than a separate
flag.

A run stops when the work set is empty (`done`), when the budget is spent (`paused`, `stop_reason:
budget`), when a `fail_fast` response fires (`stopped`, with a `log.jsonl` record), or when an
`on_error stop` fires (`stopped`).
A run does not stop on a `skip`; it advances to the next independent item.

### Completion is evidence

The runtime never infers completion from a status poll. A step is complete only when its mailbox
return exists and its predicate holds; a job left at `running` is indistinguishable from a dead one
and is treated as "no return yet", not as success.

### Review convergence stays with `git_auto_review`

The review round cap and its stop-at-cap rule are owned by the `git_auto_review` skill and by the
language's `repeat max_rounds` bound; this task neither restates nor tests them.

## Acceptance

- The harness's classifier test feeds `classify` the match message of every message-bearing table row
  (one fixture case per message, using the measured string where the table marks one and the
  illustrative pattern otherwise) and asserts each maps to its row's response class, with the
  classifier matching by prefix/substring rather than exact equality so the real appended text still
  classifies; the test fails against a classifier keyed on log level. The table's non-message rows —
  a compaction event, the `stop` control file, the lost-child/orphaned state, and the no-return bound
  — are not fed to `classify`; their responses are proven by the state-machine suite's compaction,
  operator-stop, lost-child, and no-return tests named in [the test harness](../macro-loop_test-harness.md).
- A backoff test with a fake clock asserts a retryable failure (compaction and aborted tool) waits
  `min(30s × 2^(retries−1), 30m)` plus jitter within the 25% bound and stops when `retries` reaches
  its `retry(n)` cap, while a non-retryable failure (permission denial and spawn rejection) dispatches
  no second child and adds no retry attempt; it asserts `retries` increments only on a retryable
  re-dispatch, not on a run-level wait's re-dispatch.
- A restart test persists `backoffUntil` and `retries` in `state.json` and asserts a restart keeps the
  schedule and the retry count instead of retrying immediately or granting more than `n` retries.
- A circuit-open test asserts the failing step's record carries `backoffUntil`, `run.status` stays
  `running` (not `paused`), no child is dispatched before the deadline, the wait transition consumes
  no attempt, and the first tick after the deadline re-evaluates the run; the same test asserts the
  post-deadline re-dispatch increments the step's attempt count without counting against `retry(n)`.
  It also asserts `budget.providerBackoffCount` starts at 1 for the first wait, that `nextBackoff`
  yields 30s then 60s for two consecutive waits with the persisted `backoffUntil` inside the 25%
  jitter bound, that the counter resets to 0 after a step reaches `verified`, and that it survives a
  restart with its persisted value.
- A budget test trips each of the four counters and asserts the run stops at a clean boundary, writes
  the stop record to `log.jsonl`, and sets `run.status: paused` with `stop_reason: budget`; the same
  test asserts a `skip` advances rather than stops, that a re-dispatch increments `iterations`, that
  a return without `tokens` contributes 0 and a return's `tokens` accumulates into `state.json` on
  each return, and that `consecutive_errors` resets on `verified` and stays unchanged on `skip` and
  on an operator-stop `abandoned`.
- A resume test resumes a budget-paused run and asserts the re-arm resets `iterations`, `tokens`, and
  `consecutive_errors`, re-bases the wallclock origin, clears `stop_reason`, and does not re-stop on
  the first tick.
- A fresh-session recovery test starts a step whose child hits a simulated context-limit rejection
  and asserts the runtime starts a new child with a compacted brief instead of resuming the
  oversized session.
- A spawn-rejection test asserts an `agent: Missing key` failure is surfaced as a driver error and
  is not retried as if the child had failed.
- A completion test asserts a step whose job is left at `running` with no mailbox file is not marked
  done.
- A stop test asserts a step whose `on_error stop` fires halts the run at a clean boundary — the run
  reaches `stopped`, no later step is dispatched, and the stop is written to `log.jsonl` — rather
  than advancing to the next item.
