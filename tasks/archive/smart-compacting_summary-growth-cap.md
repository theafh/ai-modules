---
description: "Cap smart-compacting's held summary and bound the compaction hook's returned summary; combineSummary grows unbounded (max 292,370 chars)."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2027-01-01T16:49:21Z
status: finished
implemented-by: Andreas Hoffmann
design-extended: false
reported-by: Andreas Hoffmann
---

# Cap the held summary and bound the compaction hook

## Goal

Bound the held summary's size and the summary the `compaction` hook returns. `combineSummary` concatenates the previous summary and the new delta with no cap; the largest held summary in the 2026-12-17..31 window is 292,370 characters (about 83.5k tokens at 3.5 bytes/token), 16 exceed 100k and 5 exceed 200k, and the whole text is appended to the system parts on every substitution and returned as the compaction result with no size check.

## Context

- `combineSummary` in `src/summary.ts` builds the next summary text from the previous summary and the delta; the `compaction` hook in `src/index.ts` sets `event.result = { summary: held.summary }` when `isSummaryFresh` holds, with no size bound.
- Dropping the oldest text while keeping `coveredEnd` would create a gap `summaryCoversTail` cannot see, because it checks coverage by `coveredEnd` and the keep-boundary index only; regenerating from the preparing request's `messages` at the current `coveredEnd` is the gap-free way to shrink.
- The rolling-summary rules ("summarize only the delta and extend the held summary", "summarize everything before the keep boundary", "invalidate the held summary when the tail since its covered range exceeds `keepSize`") are in [smart-compacting_plugin.md](smart-compacting_plugin.md); warm-only preparation is in [smart-compacting_warm-summary-request.md](smart-compacting_warm-summary-request.md).
- Plugin storage held 432 summary keys all-time and 398 updated in the window; the summary text written in the window totals 9,231,168 bytes. The 16 summaries at or above 100,000 characters and the 5 at or above 200,000 characters are character counts; 4 exceed the 60,000-token cap (210,000 bytes at 3.5).

## Approach

1. Add a `summarySize` option in `src/options.ts` (default `60000` tokens, matching `keepSize`; measured with `estimateText` at `BYTES_PER_TOKEN = 3.5` like the other token options), checked on the completed summary — the `held.summary` written after the chunk loop in `prepareSummary` and the value read back from storage — not on each intermediate `combineSummary` chunk; when a stored summary is already above the cap, preparation regenerates it from the covered range instead of reusing it. This cap check runs before the backward-boundary reuse branch of the archived sibling [covered-end-fallback](smart-compacting_covered-end-fallback.md), which reuses a held summary unchanged and makes no summariser call when `coveredEnd` exceeds the new keep boundary: an over-cap held summary is regenerated even when its `coveredEnd` also exceeds the new keep boundary, while an in-cap held summary takes the sibling's reuse path with no summariser call. The sibling's own Acceptance ("no summariser call is made") therefore holds for an in-cap held summary; the reciprocal in-cap precondition and back-link in `tasks/archive/smart-compacting_covered-end-fallback.md` are that task's repair, not this one's.
2. When the cap is exceeded, regenerate the summary at the current `coveredEnd` instead of dropping text, from the preparing request's `messages` (`lastRequestCache.get(sessionID).messages`, recorded from the `context` hook's `event.messages`), sliced `messages.slice(0, coveredEnd)`: run that covered range through `buildSummaryPrompts`, so every generated prompt stays at or below `SUMMARY_REQUEST_TOKEN_LIMIT`, and combine the chunk results with `combineSummary`. On overflow this supersedes the delta-only "summarize only the delta and extend the held summary" rule, which still governs the ordinary extension path; `test/rolling.test.ts`'s non-overflow delta-only pin therefore stays as written. If regeneration fails, keep the existing summary and log the failure. If the regenerated summary still exceeds the cap, withhold it and log the outcome, leaving the existing summary unchanged rather than storing the over-cap text. A failed regeneration records a failure key over its regeneration prompts, so the unchanged retry is skipped, as the delta-preparation failure key already does.
3. Bound both hook consumers of the held summary. The `compaction` hook: when the held summary exceeds the cap, return no result so the native compaction generates a fresh one. The hook stays model-free: the warm-only rule (`README.md` "Warm-only preparation and bounded summary requests") and the pinned tests in `test/hooks.test.ts` that assert `context.generateCalls` is unchanged across `overflow`, `manual`, and `threshold` compaction forbid a summary-generation request from this hook, as does **Out of scope:** the cold-path refresh. The `context` substitution path: an over-cap `held.summary` is withheld — the substitution block is skipped and the uncompacted request is sent — so an oversized summary is never appended to `event.system`.
4. Rewrite the README in place rather than appending beside its existing claims. Add `summarySize` to the `## Options` list with the cap's value and the overflow behaviour, and rewrite the two statements in `## Cold-trigger rule` that the cap makes false — "sets a force flag that substitutes exactly the next request while a valid held summary exists" and "The `compaction` hook returns the held summary through `event.result` while it is valid" — each gaining the within-cap condition, so the README states that an over-cap held summary is neither substituted nor returned.

**Out of scope:** the estimator; the cold-path refresh; the warm-class policy.

## Acceptance

- A fixture whose summary exceeds the cap regenerates from the originals at `coveredEnd`; `bun test` covers it and asserts the regenerated text covers the same range with no gap.
- A `compaction` hook call with an oversized held summary sets no `event.result` and makes no summariser call (`context.generateCalls` unchanged), never returning the oversized text; `bun test` covers it.
- A `context` hook call whose held summary exceeds the cap skips substitution: `event.messages` keeps the full history and no summary text is appended to `event.system`; `bun test` covers it.
- A failed regeneration issues the regeneration prompts and, on failure, leaves the existing summary in place and stores no partial summary; `bun test` covers it.
- A regeneration that still exceeds the cap is withheld: the regeneration prompts were issued, the held summary stays unchanged and no over-cap text is stored; a failed regeneration records a failure key over its regeneration prompts so the unchanged retry makes no summariser call. `bun test` covers both.
- README names the cap option and the overflow behaviour, and no statement remains claiming the `compaction` hook returns the held summary whenever it is valid or that a substitution applies an over-cap summary.
- `bun test` and `bun run typecheck` pass.
