---
description: "Count nested subagent session usage and post-return usage in run spentTokens and token budgets without double counting."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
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

1. Sum the dispatched session and its descendant sessions in `usage`/`measuredUsage` so nested subagent work counts toward return tokens and run totals.
2. Count post-return usage without double counting: re-measure an already-counted session while it is still active and add only the delta, or count final usage at settle, so `countedSessions` prevents double counting rather than freezing the first read.
3. Ensure budget checks use the updated total.
4. Update the README token-accounting contract and the wiki token paragraph if needed.

## Acceptance

- A test with a dispatched child that has nested subagent sessions asserts the return tokens and `spentTokens` include the descendant usage.
- A test reads a return before the child's final assistant message completes, advances the session usage, and asserts the post-return delta is added once and not double-counted on a later read.
- A test asserts a token-budget check sees the nested and post-return total.
- Existing token-accounting tests pass, and the package tests and type check pass.
