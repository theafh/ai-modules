---
description: "Calibrate smart-compacting's request-size estimator and re-derive triggerSize and prepareMargin from the measured gateway drift."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T13:23:01Z
status: open
reported-by: Andreas Hoffmann
---

# Calibrate the request-size estimator and re-derive the trigger

## Goal

Make the plugin's request-size estimate track the gateway's count, then re-derive `triggerSize` and `prepareMargin` from the calibrated distribution. In the 2026-12-17..31 window the estimate was 68,103–153,497 tokens below the gateway's reported size on 7 token-limit rejections (271,654–317,247 estimated vs 380,678–470,744 reported) and ran both ways across the window (−1,049,467 to +153,497), so the 30,000 headroom under the 350,000 limit is smaller than the drift the archived design already recorded (28k–86k).

## Context

- `estimateRequestSize` in `src/estimator.ts` returns `systemTokens + toolsTokens + measurement.tokens + estimateMessages(trailing)`. `measurement.tokens` is `usageTotal` (`input + cache.read + cache.write + output + reasoning`), which already includes the prompt, so adding system and tools counts them twice; the estimator also omits the pinned instruction entries appended by `withPinnedParts` after the estimate (`const estimate = estimateRequestSize({` runs before `event.system = withPinnedParts(originalSystem, pinned)` in `src/index.ts`), and its last-measured term goes stale after a substitution or a compaction.
- The archived design's drift note ("the gateway counted 28k–86k more tokens than the last measured response in the observed rejections") and the 320k headroom rationale are in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md); warm-only preparation is in [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md).
- The 7 under-estimating token rows of the window are the rejection-context rows with estimate vs gateway-reported size 312,575/380,678, 315,377/434,918, 312,906/400,798, 271,654/419,707, 285,175/432,361, 310,688/462,895 and 317,247/470,744.
- The gateway limit is not a total-context cap (101 sessions carried 5,961 successful messages at `usageTotal` >= 350,000), so the trigger models the cold and new-token rules; the byte cap (1,260,291 bytes ≈ 350,000 tokens at 3.6 bytes/token) is a separate predicate the estimator's 3.5 bytes/token does not model.

## Approach

1. Fix the double count: when a last measurement exists, use `measurement.tokens` plus the trailing-message estimate without re-adding system and tools; when no measurement exists, estimate system and tools as now.
2. Include the pinned instruction entries: move the estimate after `withPinnedParts` or add the pinned entries' estimated size to the estimate.
3. Handle the stale measurement: when the previous outgoing request was substituted, fall back to a full message estimate instead of the last measured usage.
4. Pin the 7 under-estimating rows as fixtures with a fail branch (the estimate must be at least the gateway-reported size on each), and add a case where the estimate is above the reported size so the fix is not over-fitted in one direction.
5. Re-derive `triggerSize` and `prepareMargin` from the calibrated distribution and the headroom the measured drift allows, and record the derivation in the README option text.

**Out of scope:** changing the cold-only substitution condition; changing the gateway; changing `keepSize`.

## Acceptance

- `estimateRequestSize` on a fixture with a last measurement returns `measurement.tokens` plus the trailing estimate plus pinned entries, without adding system and tools twice; a fixture with no measurement still adds system and tools. `bun test` covers both.
- A fixture for each of the 7 under-estimating rows estimates at least the gateway-reported size; a fixture whose estimate exceeds the reported size still passes, so the test has a fail branch in both directions.
- The pinned entries' size appears in the estimate for a directory carrying guardrail files.
- README's `triggerSize` and `prepareMargin` text states the re-derived values and the derivation.
- `bun test` and `bun run typecheck` pass.
