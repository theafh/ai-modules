---
description: "Fix smart-compacting warm-only preparation: cold and daily sessions resume with no or stale held summary and are rejected; prepare at the warm-run end or refresh on the cold path."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T15:13:53Z
status: ready
reported-by: Andreas Hoffmann
---

# Refresh a stale summary on a cold resume

## Goal

Make a valid held summary exist when a cold request is sent: prepare at the end of the warm run or allow a bounded refresh on the cold path. Today `prepareSummary` returns early on a cold cached request (`if (cached.cold) return`), so a session that runs cold or resumes after a long idle is rejected and compacted with a fresh native summary every run: 15 cold rejections in the 2026-12-17..31 window, 13 with no summary before the rejection and 2 with a stale one, including `ses_daily_wiki_sync_0720` rejected and compacted 3 of 3 runs and the five 12-27 weekly reviews.

## Context

- Warm-only preparation is `prepareSummary` in `src/index.ts` (`if (cached.cold) return`; the `session.step.ended` subscription prepares only when the cached request was warm at or above `triggerSize - prepareMargin`). The design is stated in [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md), and the fallback asymmetry (send uncompacted rather than a gap-bearing substitution) in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md).
- The 2 cold rows whose summary predated the rejection were stale: the compaction immediately before each did not reuse them (13,815 vs 42,942 chars, prefix 3; 9,292 vs 21,424, prefix 13), and for the 12-20 row `coveredEnd` 226 exceeds the 97 messages left after the compaction (`summaryCoversTail` returns false when `summary.coveredEnd > input.messages.length`).
- 11 of 397 held summaries mismatch `instructionsHash` and 10 mismatch `firstMessageKey` against the latest request state, so `isSummaryFresh` refuses them; the design re-summarises from scratch when the model, initial instructions, or first message changed, which warm-only preparation never runs on a cold session.
- A summary refresh is a cursor-less `experimental.generate.text` request bounded by `SUMMARY_REQUEST_TOKEN_LIMIT` (300,000 new tokens) in `src/summary.ts`.

## Approach

1. Allow a bounded summary refresh on the cold path, and state that rule in the README "Warm-only preparation and bounded summary requests" section: on a cold request at or above `triggerSize` (the shipped substitution condition in `src/index.ts`), when no valid summary covers the kept tail (no held summary, a stale `coveredEnd`, or a prefix mismatch), run one summary request bounded by `SUMMARY_REQUEST_TOKEN_LIMIT` before the request is sent. Warm-run-end preparation is not the chosen path: a session whose first request is cold (`requestState.lastRequestAt === undefined` sets `cold` in `src/index.ts`) has no previous warm run to prepare at, which covers the 13 no-summary rows.
2. Keep the fallback intact: when no valid summary covers the kept tail after the refresh attempt, the request still goes uncompacted.
3. Re-prepare from scratch when the prefix mismatches (model, `instructionsHash`, `firstMessageKey`).
4. Add tests: a cold resume with a stale summary triggers a bounded refresh and then substitutes; a cold session with no summary follows the chosen path; a failed refresh still sends uncompacted.
5. Rewrite in place the passages that pin warm-only preparation so each states the settled path: the tests `test/trigger.test.ts` "a cold resume substitutes the held summary and starts no fresh summary request" and `test/rolling.test.ts` "a cold session at or above the preparation threshold starts no summary request", and the comments in `src/index.ts` that call preparation warm-only (above `if (cached.cold) return` in `prepareSummary`) and that call a changed prefix a cold trigger that starts re-summarization at the next step end (above `const valid = held` in the `context` hook). Re-derive each assertion under the settled path: a test whose pinned behaviour the settled path still produces keeps its name with its comment updated, and one whose behaviour the settled path changes is rewritten to assert the new outcome rather than deleted.

**Out of scope:** the estimator and trigger; the summary size cap; the warm-rejection substitution policy, owned by [smart-compacting_warm-class-policy.md](smart-compacting_warm-class-policy.md).

## Acceptance

- A cold resume at or above `triggerSize` with a stale or prefix-mismatched held summary substitutes the refreshed summary on the request after preparation; `bun test` covers it with a fake clock and a fake summarizer.
- A cold session that never went warm, holds no summary, and sends a request at or above `triggerSize` starts one bounded summary refresh on that cold request and substitutes the resulting summary; `bun test` covers it with a fake clock and a fake summarizer.
- A refresh whose summarizer call rejects still sends the request uncompacted and stores no partial summary.
- The README "Warm-only preparation and bounded summary requests" section states the chosen rule and drops the sentence that a cold resume never initiates a fresh summary request when the chosen path does.
- `bun test` and `bun run typecheck` pass.
