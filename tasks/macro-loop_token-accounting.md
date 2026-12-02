---
description: "Replace the child's self-reported token count with the session's real usage so a run's token total, and any token budget, reflect what was actually spent."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T08:09:48Z
updated: 2026-12-02T08:09:48Z
status: open
reported-by: Andreas Hoffmann
---

# Account for real token usage instead of the child's self-report

## Goal

A macro run's token total equals the tokens the run actually spent. The log carries each attempt's usage, including an attempt killed at its bound, and a token budget stops a run on real spend rather than on a number a child guessed.

## Context

The only token source today is the child's own mailbox self-report. The child brief asks for `"tokens": <number>`, `reconcile` copies `returned.tokens` onto the step record, and `countTokens` adds it to `state.consumed.tokens`, defaulting a missing value to `0`. Nothing measures the session.

Three consequences are visible in the ai-modules run `run-20261201193805-6587e6`. Six of the run's step returns reported `tokens: 0` while doing substantive work, and `consumed.tokens` (208000) equals exactly the four non-zero returns. A child that overruns its bound writes no return at all, so its usage is never counted: the review step's interrupted attempt is absent from the 90000 its retry reported. And the value is read as a bare type cast, so a child writing a string would concatenate into the accumulator rather than add.

The seam is `ChildSpawner` in `src/deps.ts`, which exposes `create`, `prompt`, and `interrupt` and no way to read a session's usage. Every existing token path is downstream of that missing read. The test harness injects a fake spawner, so the new method needs a fake beside the existing ones. Whether the OpenCode 2 session API exposes per-session usage is unverified: no package in this checkout reads it, so the first implementation step is to confirm the call and record it.

The resume path also resets `state.consumed` to empty counters, so the run's token total drops across a budget-stop resume. Preserving that total inside the counter `exceedsBudget` reads would make the resume re-pause on the next tick, so the total needs its own field.

## Approach

1. **Confirm and add the usage read.** Probe the OpenCode 2 session API for a per-session usage call and record the exact call. Extend `ChildSpawner` with `usage(input: { sessionID: string }): Promise<{ tokens: number } | null>`, wired in `src/index.ts` to that call and implemented in every `ChildSpawner` in the tree (`src/index.ts`, the `src/cli.ts` null deps, `test/fake.ts`, and `test/live.test.ts`). A `null` return means the session's usage is unreadable, and the self-report is the fallback.
2. **Prefer real usage, keep the self-report as a fallback.** In `reconcile` of `src/tick.ts`, read usage for every dispatched record whose mailbox has returned, and for every dispatched record past its bound regardless of which overrun branch it takes. The second overrun fails the step without interrupting, so a read gated only on `interrupt` would miss exactly the attempt that stopped the aurora run. Use the measured value when present; otherwise use `returned.tokens`. Record which source produced the number on the `return` and `lost_child` log lines so a reader can tell a measurement from a report.
3. **Count the lost child.** Add the killed or failed attempt's usage to the run total before the step is retried or failed. A mailbox moved aside unread is counted the same way when its session is still known.
4. **Validate.** Accept a value only when it is a finite non-negative number; otherwise treat it as unreadable and fall back. Never let a non-numeric value reach `countTokens`.
5. **Keep a monotonic total beside the budget window.** Add a run-level `spentTokens` that accumulates every attempt and never resets. `state.consumed.tokens` stays the budget window that `applyControl` clears inline on a budget-stop resume; name that inline reset rather than `rearmBudget`, which no production path calls. Update the `rearmBudget` test or delete the dead helper, so the tree states one re-arm rule.

**Out of scope:** per-step token display in `macro stats`. That report is built by [the duration task](macro-loop_step-duration-logging.md), which this task feeds; adding a token column there is that task's follow-up once real numbers exist.

## Acceptance

1. A unit test with a fake spawner whose `usage` returns a known number asserts that a step's `return` records that number, not the mailbox's self-reported value, and that the run total increases by it.
2. A test withholds a mailbox return, advances the fake clock past `boundMs`, and asserts the interrupted child's usage is added to the run total before the step is retried or failed.
3. A test whose fake `usage` returns `null` asserts the run falls back to the mailbox's `tokens` and still completes.
4. A test whose fake `usage` returns `null` and whose mailbox reports a string for `tokens` asserts the accumulator stays numeric.
5. A test drives a budget-stop resume with an unchanged token budget and asserts the run continues while the run total keeps its prior value.
6. The `return` and `lost_child` log lines name the token source, and `README.md` states that tokens are measured when the session can report them and self-reported otherwise. A live smoke run that records a non-zero measured value is the operator's confirmation that the wired API exists; it is not an implementer-runnable acceptance item.
