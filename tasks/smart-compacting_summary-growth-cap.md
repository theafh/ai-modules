---
description: "Cap smart-compacting's held summary and bound the compaction hook's returned summary; combineSummary grows unbounded (max 292,370 chars)."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T13:23:01Z
status: open
reported-by: Andreas Hoffmann
---

# Cap the held summary and bound the compaction hook

## Goal

Bound the held summary's size and the summary the `compaction` hook returns. `combineSummary` concatenates the previous summary and the new delta with no cap; the largest held summary in the 2026-12-17..31 window is 292,370 characters (about 83.5k tokens at 3.5 bytes/token), 16 exceed 100k and 5 exceed 200k, and the whole text is appended to the system parts on every substitution and returned as the compaction result with no size check.

## Context

- `combineSummary` in `src/summary.ts` builds the next summary text from the previous summary and the delta; the `compaction` hook in `src/index.ts` sets `event.result = { summary: held.summary }` when `isSummaryFresh` holds, with no size bound.
- Dropping the oldest text while keeping `coveredEnd` would create a gap `summaryCoversTail` cannot see, because it checks coverage by `coveredEnd` and the keep-boundary index only; regenerating from the original messages at the new `coveredEnd` is the gap-free way to shrink.
- The rolling-summary rules ("summarize only the delta and extend the held summary", "summarize everything before the keep boundary", "invalidate the held summary when the tail since its covered range exceeds `keepSize`") are in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md); warm-only preparation is in [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md).
- Plugin storage held 397 summary keys all-time and 372 updated in the window; the summary text written in the window totals 8,583,391 bytes.

## Approach

1. Add a summary size cap (tokens or characters, named in `src/options.ts` with a default) checked after each `combineSummary`.
2. When the cap is exceeded, regenerate the summary from the stored original messages at the current `coveredEnd` in one summariser pass instead of dropping text; if regeneration fails, keep the existing summary and log the failure.
3. Bound the `compaction` hook's returned summary: when the held summary exceeds the cap, regenerate it first or return no result so the native compaction generates a fresh one.
4. Record in the README option list what the cap is and what happens on overflow.

**Out of scope:** the estimator; the cold-path refresh; the warm-class policy.

## Acceptance

- A fixture whose summary exceeds the cap regenerates from the originals at `coveredEnd`; `bun test` covers it and asserts the regenerated text covers the same range with no gap.
- A `compaction` hook call with an oversized held summary returns no result or a regenerated summary within the cap, never the oversized text; `bun test` covers it.
- A failed regeneration leaves the existing summary in place and stores no partial summary.
- README names the cap option and the overflow behaviour.
- `bun test` and `bun run typecheck` pass.
