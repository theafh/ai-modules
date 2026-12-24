---
description: "Count nested subagent session usage and post-return usage in run spentTokens and token budgets without double counting."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T15:30:24Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Count nested and post-return token usage

## Goal

A run's `spentTokens` and token-budget checks include usage from a child's nested subagent sessions and usage the child accrues after its return is first read, with each session's usage counted once.

## Context

- `src/index.ts` `usage` returns `usageTokens(session.tokens)` for the one dispatched session id and never sums the session tree.
- `src/tick.ts` `countAttempt` skips any session already in `countedSessions`, and `acceptReturn` reads usage once.
- Measured under-counts: `run-20261221191210-07f697` omitted at least 41.15M nested subagent tokens from `s8@t1.r1`; `run-20261220224439-6e8721` under-reported by 15.4M (33.1%) across nested subagents and post-return usage; `run-20261220152555-824f0d` omitted post-return usage; `run-20261221192947-8bbee9` under-counted 4 of 8 sessions by 454,190 tokens.
- Weekly finding 4 covers the same omission.
- Preferred direction: sum the dispatched session and all descendant sessions in the usage read, and re-measure or count the delta for post-return usage.

## Approach

1. Sum the dispatched session and its descendant sessions in `src/tick.ts` `measuredUsage`, leaving the `src/index.ts` `usage` spawner read as the single-session read: the deterministic tests cannot import `src/index.ts` (`test/seam.test.ts` `FORBIDDEN`), so a sum there can only be exercised through a pre-summed `usageOf` that already passes today. `measuredUsage` walks the tree through an optional `descendants?({ sessionID }): Promise<ReadonlyArray<{ id: string }> | null>` on `ChildSpawner` (optional like `questionPending?`, so the CLI's `nullDeps` spawner and pre-existing fakes stay valid and read as no descendants), built in `src/index.ts` from the same `ctx.session.list({ parentID })` source `hasLiveDescendant` reads, and sums `deps.spawner.usage({ sessionID })` across the dispatched session and every descendant. `test/fake.ts` `FakeChild` gains `childrenOf: (sessionID: string) => string[]` to model a nested tree beside its per-session `usageOf`, so Acceptance item 1's test sets descendant usage the current single-session `measuredUsage` omits and fails on the current tree.
2. Count post-return usage without double counting by re-measuring counted sessions and adding only the delta. Keep `countedSessions` as the persisted session-id list (`state.countedSessions?: string[]`), so `expect(reloaded.countedSessions).toContain("child-1")` in `test/token-accounting.test.ts` keeps passing, and add a persisted optional `countedTokens?: Record<string, number>` field on `RunState` (absent in an older `state.json`, where an id already in `countedSessions` seeds its baseline from its first reading and adds nothing on that sweep) holding each session's last-counted value. On each tick, a sweep in `src/tick.ts` `settleAll` ahead of its completion guard re-reads every session id in `countedSessions` through `measuredUsage` and passes each readable reading to `countAttempt`, which for an already-counted session adds only the increase above its recorded `countedTokens` value to `spentTokens` and the budget window (`state.consumed`) and raises that value to the reading only when the reading exceeds it — a lower reading adds nothing and leaves the baseline unchanged — so a state reload re-counts only the increment above the persisted baseline. A counted session is still active while `deps.spawner.state({ sessionID, runDir })` reports `background === true`, `liveDescendant !== false`, `idleAt === null`, or `busyAt` newer than `idleAt`; an unreadable `state` read (`null`) is not evidence of activity. While any counted session is still active, `settleAll`'s completion guard does not call `completeRun`, so the run stays `running`, stays in `service.runDirs()`, and is ticked again; because the sweep runs before the guard, the tick that does call `completeRun` has just re-measured every counted session.
3. Ensure budget checks use the updated total.
4. Update the README token-accounting contract, and the sentence "This is the per-session read a token budget needs" in `### Session usage` (`wiki/entities/sst-opencode.md`) so it states that a budget sums the dispatched session and its descendant sessions and re-reads a still-active counted session for the post-return delta.

## Acceptance

- A test with a dispatched child that has nested subagent sessions asserts the return tokens and `spentTokens` include the descendant usage.
- A test reads a return before the child's final assistant message completes, advances the session usage, and asserts the post-return delta is added once and not double-counted on a later read.
- A test counts a session, reloads `state.json`, advances that session's usage, and asserts only the delta above the persisted per-session baseline is added, proving the baseline survives the state round-trip.
- A test loads a `state.json` carrying `countedSessions` with no `countedTokens` entry, runs a sweep, and asserts nothing is added to `spentTokens` or `state.consumed` on that first sweep and that only a later increase above the seeded baseline is added.
- A test asserts a token-budget check sees the nested and post-return total.
- `harness-plugins/opencode_v2/macro-loop/README.md`'s token-accounting paragraph (the passage opening "Token totals are measured, not guessed") states that a run's token totals include a child's descendant session usage and usage accrued after the return is first read, each session counted once, superseding its current "reads each child session's cumulative usage" wording rather than leaving both claims standing.
- Existing token-accounting tests pass, and the package tests and type check pass.
- A test asserts the `### Session usage` passage in `wiki/entities/sst-opencode.md` states the nested-tree and post-return accounting.
