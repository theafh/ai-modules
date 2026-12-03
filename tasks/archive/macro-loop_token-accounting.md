---
description: "Replace the child's self-reported token count with the session's real usage so a run's token total, and any token budget, reflect what was actually spent."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T08:09:48Z
updated: 2026-12-03T08:04:16Z
status: finished
implemented-by: Andreas Hoffmann
design-extended: true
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

   **Token quantity.** `tokens` is one quantity, defined here and used everywhere below: the sum of the session's assistant-message usage categories, with any category the API does not report counting as `0`.

   | Category | Counted as |
   | --- | --- |
   | `input` | added once |
   | `output` | added once |
   | `reasoning` | added once |
   | `cache.read` | added once |
   | `cache.write` | added once |

   The `usage` return, `countTokens`, and `spentTokens` all carry this one definition, and no site redefines it.
2. **Prefer real usage, keep the self-report as a fallback.** In `reconcile` of `src/tick.ts`, read usage for every dispatched record whose mailbox has returned, and for every dispatched record past its bound regardless of which overrun branch it takes. The second overrun fails the step without interrupting, so a read gated only on `interrupt` would miss exactly the attempt that stopped the aurora run. Use the measured value when present; otherwise use `returned.tokens`. Record which source produced the number, and the number itself, on the `return`, `lost_child`, `stop`, and `dispatch_failed` log lines so a reader can tell a measurement from a report and see the amount.
3. **Count each session once.** Add an attempt's usage to the run total (`spentTokens`) before the step is retried or failed, and record that attempt's session id in a run-level `countedSessions?: string[]` on `RunState` (`src/state.ts`) at the moment a value is counted for it, initializing it to `[]` on first use in `src/tick.ts` (`state.countedSessions ??= []`) the way `rejectedAnswers` is. A persisted string list survives the `state.json` round-trip through `JSON.stringify`/`JSON.parse` (`src/atomic.ts`) and the per-tick `readState` (`src/tick.ts`), where a `Set` serializes to `{}` and loses its membership every tick; the optional field keeps an existing `state.json` readable with no `src/run.ts` migration. The list keeps the moved-aside mailbox honest: `dispatch` renames `<step>.json` to `<step>.<attempts>.json` before it sets the new `record.sessionID`, so that file still carries the prior attempt's session, whose usage the overrun branch already counted. Count a moved-aside mailbox only when its session id is absent from `countedSessions`, and add the session there when its own value is recorded. A session whose overrun read returned `null` was never counted, so its late mailbox still contributes. Two further attempt sources count the same way: the operator `stop` path in `applyControl`, which abandons and interrupts the current record, and the prompt-failure path of `handleDispatchError`, which fails a record whose session `create` already returned (that id is `dispatch`'s local until `record.sessionID` is written on success). For each, read that session's usage and add it to `spentTokens` before the record is abandoned or failed.
4. **Validate.** Accept a value only when it is a finite non-negative number; otherwise treat it as unreadable and fall back. Never let a non-numeric value reach `countTokens`.
5. **Keep a monotonic total beside the budget window.** Add a run-level `spentTokens` that accumulates every attempt and never resets. `state.consumed.tokens` stays the budget window that `applyControl` clears inline on a budget-stop resume; name that inline reset rather than `rearmBudget`, which no production path calls. Delete `rearmBudget` from `src/budget.ts` and its "re-arm resets counters, re-bases the origin, and clears the stop reason" test in `test/error-policy.test.ts`, so `applyControl`'s inline clear is the tree's only re-arm rule.

**Out of scope:** per-step token display in `macro stats`. That report is built by [the duration task](macro-loop_step-duration-logging.md), which this task feeds; adding a token column there is that task's follow-up once real numbers exist.

## Acceptance

1. A unit test with a fake spawner whose `usage` returns a known number asserts that a step's `return` records that number, not the mailbox's self-reported value, that `spentTokens` — the run total — increases by it, and that `state.consumed.tokens`, the budget window `exceedsBudget` reads, also increases by it.
2. A test withholds a mailbox return, advances the fake clock past `boundMs`, and asserts the interrupted child's usage is added to the run total before the step is retried or failed.
3. A test whose fake `usage` returns `null` asserts the run falls back to the mailbox's `tokens` and still completes.
4. A test whose fake `usage` returns `null` and whose mailbox reports a string for `tokens` asserts the accumulator stays numeric.
5. A test drives a budget-stop resume with an unchanged token budget and asserts the run continues while the run total keeps its prior value.
6. The `return`, `lost_child`, `stop`, and `dispatch_failed` log lines name the token source and carry the usage number beside it, and `README.md` states that tokens are measured when the session can report them and self-reported otherwise. A live smoke run that records a non-zero measured value is the operator's confirmation that the wired API exists; it is not an implementer-runnable acceptance item.
7. A test drives one step into a second overrun: it withholds the mailbox return and advances the fake clock past `boundMs` on two separate dispatches so `retries` reaches `1` before the second overrun, then asserts the failed attempt's usage is added to the run total before `record.status` becomes `failed`.
8. A test that delivers an operator `stop` while a step is running asserts the stopped child's usage is added to `spentTokens` before the record is abandoned; a second test whose prompt fails for a created session asserts that session's usage is added to `spentTokens` before the record is failed.
9. A test gives the fake spawner an `interrupt` hook that writes the interrupted attempt's mailbox for that attempt's session, carrying a self-reported `tokens` distinct from the measured value, as `interrupt` is called, so that mailbox exists before the retry dispatch runs. The test advances the fake clock past `boundMs` and ticks once: the overrun counts the session's measured usage and the retry dispatch in that same tick renames the mailbox to the attempt-2 aside path, and the test asserts `spentTokens` equals the measured value alone, not the measured and self-reported values summed. In the same test a second step's overrun `usage` read returns `null` and its late mailbox reports a known `tokens`; the test asserts that value does reach `spentTokens`.
