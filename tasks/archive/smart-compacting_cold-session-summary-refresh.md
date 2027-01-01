---
description: "Fix smart-compacting warm-only preparation: cold and daily sessions resume with no or stale held summary and are rejected; prepare at the warm-run end or refresh on the cold path."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2027-01-01T13:10:54Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Refresh a stale summary on a cold resume

## Goal

Make a valid held summary exist when a cold request is sent: prepare at the end of the warm run or allow a bounded refresh on the cold path. Today `prepareSummary` returns early on a cold cached request (`if (cached.cold) return`), so a session that runs cold or resumes after a long idle is rejected and compacted with a fresh native summary every run: 15 cold rejections in the 2026-12-17..31 window, 14 with no summary before the rejection and 1 with a stale one, including `ses_daily_wiki_sync_0720` rejected and compacted 3 of 3 runs and the five 12-27 weekly reviews.

## Context

- Warm-only preparation is `prepareSummary` in `src/index.ts` (`if (cached.cold) return`; the `session.step.ended` subscription prepares only when the cached request was warm at or above `triggerSize - prepareMargin`). The design is stated in [smart-compacting_warm-summary-request.md](smart-compacting_warm-summary-request.md), and the fallback asymmetry (send uncompacted rather than a gap-bearing substitution) in [smart-compacting_plugin.md](smart-compacting_plugin.md).
- The 1 cold row whose summary predated the rejection was stale: the compaction immediately before it did not reuse it (13,815 vs 42,942 chars, prefix 3), and for the 12-20 row `coveredEnd` 226 exceeds the 97 messages left after the compaction (`summaryCoversTail` returns false when `summary.coveredEnd > input.messages.length`).
- 11 of 432 held summaries mismatch `instructionsHash` and 10 mismatch `firstMessageKey` against the latest request state, so `isSummaryFresh` refuses them; the design re-summarises from scratch when the model, initial instructions, or first message changed, which warm-only preparation never runs on a cold session.
- A summary refresh is a cursor-less `experimental.generate.text` request bounded by `SUMMARY_REQUEST_TOKEN_LIMIT` (300,000 new tokens) in `src/summary.ts`.

## Approach

1. Allow a bounded summary refresh on the cold path, and state that rule in the README "Warm-only preparation and bounded summary requests" section: on a cold request at or above `triggerSize` (the shipped substitution condition in `src/index.ts`), when no valid summary covers the kept tail (no held summary, a stale `coveredEnd`, or a prefix mismatch), run one summary request bounded by `SUMMARY_REQUEST_TOKEN_LIMIT` before the request is sent. On the cold path, substitution requires `prefixMatches` alongside `summaryCoversTail` — the two conditions of `isSummaryFresh` — so a prefix-mismatched held summary is not substituted when the refresh call rejects, and the request goes uncompacted. On failure the cold-path refresh records `failedSummaryKey` for its prompt fingerprint exactly as `prepareSummary` does. The refresh runs inside the `context` hook before substitution, and the hook's final `writeRequestState` carries the recorded `failedSummaryKey` forward — re-reading or merging the request state before that write, because the hook snapshots `requestState` before the refresh — so the unchanged-retry suppression holds across a cold refresh. Warm-run-end preparation is not the chosen path: a session whose first request is cold (`requestState.lastRequestAt === undefined` sets `cold` in `src/index.ts`) has no previous warm run to prepare at, which covers the 14 no-summary rows.
2. Keep the fallback intact: when no valid summary covers the kept tail after the refresh attempt, the request still goes uncompacted.
3. Re-prepare from scratch when the prefix mismatches (model, `instructionsHash`, `firstMessageKey`).
4. Add tests: a cold resume with a stale summary triggers a bounded refresh and then substitutes; a cold session with no summary follows the chosen path; a failed refresh still sends uncompacted.
5. Rewrite in place the passages that pin warm-only preparation so each states the settled path. The selector is every test whose first cold `context` call at or above `triggerSize` asserts no summary request or an uncompacted request — today `test/trigger.test.ts` "a cold resume substitutes the held summary and starts no fresh summary request", `test/rolling.test.ts` "a cold session at or above the preparation threshold starts no summary request", `test/rolling.test.ts` "cleanup aborts the subscription and a later step.ended starts no preparation", `test/rolling.test.ts` "an unrecorded session is cold: substitutes over trigger with a valid summary and not without one", and `test/options.test.ts` "a deployed copy with no ctx.options reads the dedicated config file" — plus the comments that state the warm-only cold path: `test/fixtures.ts` `prepareSession`'s comment ("the first context call is cold ... the second ... is warm and lets the following session.step.ended prepare a summary"), and in `src/index.ts` the comment above `if (cached.cold) return` in `prepareSummary` and the comment above `const valid = held` in the `context` hook. Re-derive each assertion under the settled path: a test whose pinned behaviour the settled path still produces keeps its name with its comment updated, and one whose behaviour the settled path changes is rewritten to assert the new outcome rather than deleted. Under that shared suppression `test/rolling.test.ts` "a failed preparation logs, stores no summary, sends uncompacted, suppresses the unchanged retry, and retries after the transcript changes" stays green unchanged: its first cold `context` call at `makeTurns(5, 350)` fires the refresh, whose throwing `generate` records `failedSummaryKey`, so the following `session.step.ended` skips and `expect(context.generateCalls).toHaveLength(1)` still holds; it needs no rewrite.

**Out of scope:** the estimator and trigger; the summary size cap; the warm-rejection substitution policy, owned by [smart-compacting_warm-class-policy.md](../smart-compacting_warm-class-policy.md).

## Acceptance

- A cold resume at or above `triggerSize` with a stale or prefix-mismatched held summary substitutes the refreshed summary on the request after preparation; `bun test` covers it with a fake clock and a fake summarizer.
- A cold session that never went warm, holds no summary, and sends a request at or above `triggerSize` starts one bounded summary refresh on that cold request and substitutes the resulting summary; `bun test` covers it with a fake clock and a fake summarizer.
- A refresh whose summarizer call rejects still sends the request uncompacted and stores no partial summary.
- The README "Warm-only preparation and bounded summary requests" section states the chosen rule and drops the sentence that a cold resume never initiates a fresh summary request when the chosen path does.
- `bun test` and `bun run typecheck` pass.
