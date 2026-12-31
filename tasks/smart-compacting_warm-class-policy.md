---
description: "Decide and implement the smart-compacting warm-rejection policy: autoCompact, a delta/latch trigger, a prefix/cache-miss detector, or keep cold-only and document it reactive."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T13:23:01Z
status: open
reported-by: Andreas Hoffmann
---

# Decide the warm-rejection policy

## Goal

Decide and implement how the plugin handles the warm rejection class. In the 2026-12-17..31 window 28 of 43 rejections were warm (all 24 token-limit rows, max idle 151.69 min), and `autoCompact: false` leaves every warm request untouched at any `triggerSize` because the substitution condition still requires `cold` after `estimate >= triggerSize`. The options are `autoCompact: true`, a delta/latch trigger on new tokens at once, a prefix/cache-miss detector, or keeping cold-only and documenting the warm class as reactive.

## Context

- The substitution condition in `src/index.ts` is `if (force) substitute = valid`, then `else if (estimate >= options.triggerSize)` with `if (options.autoCompact) substitute = valid` and `else if (cold) substitute = valid`; with `autoCompact: false` a warm request can never be substituted pre-emptively.
- Evidence: 21 of the 28 warm rows were already at or above 320,000; only 5 of the 21 had a summary updated before the rejection; 69 of 101 sessions with a successful message at `usageTotal` >= 350,000 had no rejection, so `autoCompact: true` substitutes sessions that never rejected. Lowering `coldAfterHours` below the observed 151.69 min max idle would have substituted at most those 5.
- The gateway's three rules (new session 350k; paused more than 4 h 350k; an ongoing session may not add more than 350,000 new tokens at once) and the cache-warmth asymmetry are in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md); warm-only preparation is in [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md).
- 19 of 32 sized rows have `prev_to_reported` < 0.5, fitting a new-token-at-once rule that counts the whole prompt as new on a cache miss; the literal delta exceeds 350,000 in only 11 of 24 token rows, so rule 3 and cache expiry cannot be separated from the recorded data.

## Approach

1. Put the decision to the user first, with the evidence above and the four options costed: `autoCompact: true` (substitutes the 21 warm rows at or above the trigger only where a valid summary exists, 5 of 21, and rewrites the cached prefix on sessions that never rejected); a delta/latch trigger on new tokens at once (covers 19 of 24 token rows at `reported` > 2x last measured usage, 11 of 24 at a literal 350k delta, not the 5 small-delta rows); a prefix/cache-miss detector (the cold fingerprint omits the tools schema); or keep cold-only and document the warm class as reactive (the README says only that a warm request is left untouched and describes the plugin as predictive).
2. Implement the chosen option in `src/index.ts` and `src/options.ts`, keeping the substitution condition stated once in the README "Cold-trigger rule" section.
3. Add tests for the chosen behaviour: the warm path fires only on the stated condition, the existing cold behaviour is unchanged, and the fallback when no valid summary exists still sends the request uncompacted.

**Out of scope:** the estimator (separate task); the summary cap; the gateway's rules.

## Acceptance

- The chosen option is recorded in the implementation and in the README "Cold-trigger rule" section, with the substitution condition stated once.
- `bun test` covers the chosen warm behaviour and the unchanged cold behaviour: a warm request below the chosen condition is not substituted; a warm request meeting it substitutes only with a valid held summary; a request with no valid summary is sent uncompacted.
- README no longer describes the plugin as predictive where the chosen policy is reactive, or states the chosen predictive policy with its coverage.
- `bun test` and `bun run typecheck` pass.
