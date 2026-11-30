---
description: "macro-loop error policy: classify loop failures (circuit-open, context limits, compaction, aborted tools, permission, spawn rejection) and retry, recover, stop, skip, or escalate under a budget."
scope: harness-plugins/opencode_v2
created: 2026-11-29T22:34:57Z
updated: 2026-11-29T22:34:57Z
status: open
reported-by: Andreas Hoffmann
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
run-stopper is provider/queue circuit-open: 63 `Failed to drain Session` lines, each a
`CircuitOpenError: request-concurrency-queue: provider circuit open after repeated stalls`, which
aborts a whole batch of children. Context limits arrive in three shapes: 6 cold resumes of an
oversized inactive session, 5 refusals to start a new session above 350,000 tokens, and 3 refusals
of an at-once token add; the gateway's cold-resume limit is 350,000 tokens after 4 hours idle, as
[smart compaction](plugin_smart-compacting.md) records. Compaction is mostly safe (37 completed
auto, 7 manual) but 3 auto compactions failed, one recovering four minutes later. The child-spawn
path is itself a failure mode: 37 `subagent` calls were rejected with `agent: Missing key` before a
child existed. Tool-name drift cost 37 rounds (`No tool named "search"`, `"shell"`, `"background-result"`).
Permission denial is one repeated guard (16 `CHARTER.md is protected` rows) with a named escape.
Aborted tools are 11 rows (8 interrupted shells, 2 dismissed questions, 1 shutdown). Three jobs sit
at `status running` with empty error and recovery columns, so a status poll cannot tell "working"
from "died silently". The runtime that consumes this policy is [the core runtime](macro-loop_core-runtime.md);
the `escalate` outcome is the [operator inbox](macro-loop_operator-inbox.md); the `ask` and budget
tokens are declared by [the macro language](macro-loop_language-and-parser.md).

## Approach

### Classifier

Map each observed failure to exactly one response class. The table is the contract; the
implementation keys on the specific message, never on a log level or a level total (the log's WARN
band is dominated by 63,513 provider-config lines and its ERROR band by 16,443 plugin `rpc handler
failed` lines, so level counts are not a failure signal):

| Failure | Response |
| --- | --- |
| Provider/queue circuit-open, no slot, timeout storm | backoff and pause the run; resume on the next tick; never retry the individual children |
| Context limit (new session, cold resume, at-once add) | discard the oversized context; start a fresh child with a compacted brief |
| Compaction during a step | judge the step on its mailbox file; a missing or incomplete return is re-dispatched, because compaction is a harness-native event the runtime cannot retry |
| Aborted tool | re-run the step's verification; never mark the step passed |
| Operator stop or interrupt | abandon the in-flight child; do not advance when it later returns; preserve its partial work |
| Orphaned resource (lost shell process, held lock) | reclaim it before the next dispatch; never reuse a held lock |
| Permission denied (protected file) | escalate to the operator; never retry the same command |
| Tool-name drift (unknown tool) | fail the step fast and surface it as a harness bug; never retry |
| Spawn rejection (`agent: Missing key` and similar) | fail the step with the driver error; fix the spawn call, do not retry blindly |
| Child produced no return past its bound | one re-dispatch, then `failed` |
| Unclassified | apply the step's `on_error` policy |

### Retry and backoff

A retryable class uses exponential backoff with jitter and a per-step attempt cap (`retry(n)`). A
non-retryable class never consumes an attempt; it goes straight to its response. Backoff state is in
`state.json` so a restart keeps the schedule.

### Budget and stop

A run carries a budget: `iterations`, `wallclock`, `tokens`, and `consecutive_errors`. Exceeding any
budget stops the run at a clean boundary, writes a stop record to `log.jsonl`, and leaves the run
resumable. A run stops when the work set is empty, when the budget is spent, or when an `on_error
stop` fires. A run does not stop on a `skip`; it advances to the next independent item.

### Completion is evidence

The runtime never infers completion from a status poll. A step is complete only when its mailbox
return exists and its predicate holds; a job left at `running` is indistinguishable from a dead one
and is treated as "no return yet", not as success.

### Review convergence is capped and honest

A review step runs under a hard round cap (the `git_auto_review` loop uses five rounds) and stops at
the cap with its findings listed, rather than declaring convergence by ruling remaining findings out
of scope. The store shows a review loop reaching round 8 and "converging" only by refusing a finding
on lines the change never touched, which is the failure this cap prevents.

### Relay artifacts use stable paths

Round-to-round artifacts (gate returns, verifier returns, frozen intent) are addressed by stable
paths, not round-numbered filenames, because missing prior-round relay artifacts are the top
structural tool-error pattern in the corpus: a later round cannot find the earlier round's file when
its name changes with the round number.

## Acceptance

- A classifier test over a fixture of the measured failure messages (one row per table entry) maps
  each to its response class, and the test fails against a classifier that keys on log level.
- A backoff test with a fake clock asserts a retryable failure backs off with a cap and a
  non-retryable failure consumes no attempt.
- A restart test persists a backoff deadline in `state.json` and asserts a restart keeps the
  schedule instead of retrying immediately.
- A budget test asserts each of the four budget dimensions stops the run at a clean boundary and
  leaves it resumable, and that a `skip` advances rather than stops.
- A fresh-session recovery test starts a step whose child hits a simulated context-limit rejection
  and asserts the runtime starts a new child with a compacted brief instead of resuming the
  oversized session.
- A spawn-rejection test asserts an `agent: Missing key` failure is surfaced as a driver error and
  is not retried as if the child had failed.
- A completion test asserts a step whose job is left at `running` with no mailbox file is not marked
  done.
- A review-cap test asserts a review step stops at its round cap with its findings listed and never
  declares convergence by dropping findings.
- A relay-path test asserts a round-to-round artifact resolves by a stable path across two rounds.
