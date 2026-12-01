---
description: "Record every macro step's dispatch-to-return duration in log.jsonl and expose a macro stats verb, so bound values come from measured runs instead of guesses."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-01T19:34:26Z
updated: 2026-12-01T19:34:26Z
status: open
reported-by: Andreas Hoffmann
---

# Log per-step durations so macro bounds are measured, not guessed

## Goal

Every macro step records how long it actually took, and the runtime can report that measurement per verb. Done means three things. Each `log.jsonl` line carries an ISO 8601 UTC `at` stamped from the run's injected clock, and each duration-bearing event also carries `step`, `attempt`, and `durationMs`. A new `stats` run verb reports per-verb count, p50, p95, and max step duration in minutes, reachable as `macro stats <run>`, `/macro stats <run>`, and a `macro_stats` tool. An operator who finishes a run can read the measured durations for `implement`, `audit`, `review`, and the remaining verbs, then set each `bound=` from data instead of from a hand-read sample.

## Context

The runtime's log is an append-only `log.jsonl`, written by `appendLog` in `src/state.ts`, which serializes the caller's record verbatim. Only the control events in `src/tick.ts` pass an `at` value, so most lines carry no timestamp. `dispatch` records `step`, `session`, and `attempt` but no time; `return` records `step`, `status`, and `tokens` but neither the attempt nor an elapsed time; and the overrun branch of `reconcile` logs `lost_child` with `retries`, then the terminal summary string "child produced no return past its bound", with no duration. A finished run therefore cannot answer how long any step took.

That measurement is what the bound needs, because a bound is a hard kill. The `reconcile` loop in `src/tick.ts` interrupts a child once `dispatchedAt + instance.boundMs` has passed, re-dispatches it once, and fails the step on a second overrun, discarding that attempt's work. The shipped specs and the operator macros pick bounds by hand, and the only basis available today is session wall time read out of the OpenCode session store, which mixes idle sessions and whole-loop sessions into one sample and cannot attribute a duration to a verb.

Two constraints shape the implementation. Stamp `at` from the injected `deps.clock` rather than `Date.now()`, so `FakeClock` in `test/fake.ts` controls it and the duration assertions stay deterministic. Key each duration by `step` plus `attempt`, because a step may be dispatched several times and a bare `step` key cannot pair a `return` with the `dispatch` that produced it.

[The macro-loop core runtime](archive/macro-loop_core-runtime.md) shipped the tick, the mailbox, and the log this task extends; its step record and reconcile contract stay as delivered.

## Approach

1. **Stamp every line.** Give `appendLog` in `src/state.ts` a clock-supplied `at` so the writer stamps it rather than each caller remembering to, and route the `src/tick.ts` and `src/run.ts` call sites through it. The control events keep their existing `at` value.
2. **Record the duration.** In `reconcile` of `src/tick.ts`, when a mailbox return is read, log `return` with `step`, `attempt`, `status`, `tokens`, and `durationMs` computed as the current clock time minus `record.dispatchedAt`. In the overrun branch, log `lost_child` with `step`, `attempt`, and `durationMs`, keeping the existing `retries` field and the terminal summary string.
3. **Aggregate.** Add a pure function over `log.jsonl` that pairs each `return` with its `dispatch` by `step` and `attempt` and yields per-verb count, p50, p95, and max, using nearest-rank percentiles. Expose it as a `stats` run verb in `src/cli.ts` and `src/command.ts`, through `src/rpc.ts` and `src/service.ts` like the sibling run verbs, and as a `macro_stats` tool in `src/tool.ts`. An unknown run answers the same error shape as `logs`; a run with no completed steps answers `no completed steps`.
4. **Document.** Rewrite the `## Run directory` passage of `README.md` so it names the duration fields and the `stats` verb as one statement, and add `stats` to the Commands block and the Tools table.

**Out of scope:** automatic bound selection. This task records and reports durations; it does not write a bound back into a spec or choose one.

## Acceptance

1. A unit test in `test/` drives a tick with `FakeClock` and asserts every line in `log.jsonl` carries an `at` value in the ISO 8601 UTC shape.
2. The same test advances `FakeClock` by a known delta between a dispatch and its mailbox return, then asserts the `return` entry's `durationMs` equals that delta and its `attempt` matches the dispatch.
3. A test withholds a mailbox return, advances `FakeClock` past the instance's `boundMs`, and asserts the `lost_child` entry carries `step`, `attempt`, and a `durationMs` at least `boundMs`.
4. A CLI test over a fixture run directory asserts `macro stats <run>` prints one row per verb carrying count, p50, p95, and max, and that a run directory with no completed steps prints `no completed steps`.
5. The `README.md` `## Run directory` passage names the duration fields and the `stats` verb in place of its current description, and the Commands block and Tools table list `stats`.
