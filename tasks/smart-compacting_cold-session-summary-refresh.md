---
description: "Fix smart-compacting warm-only preparation: cold and daily sessions resume with no or stale held summary and are rejected; prepare at the warm-run end or refresh on the cold path."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T13:23:01Z
status: open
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

1. Choose one of two paths and state it in the README "Warm-only preparation and bounded summary requests" section: prepare the summary at the end of the warm run when the session goes idle (before the next cold resume), or allow a bounded summary refresh on the cold path when a held summary exists but no longer covers the kept tail or its prefix no longer matches.
2. Keep the fallback intact: when no valid summary covers the kept tail after the refresh attempt, the request still goes uncompacted.
3. Re-prepare from scratch when the prefix mismatches (model, `instructionsHash`, `firstMessageKey`), and invalidate a summary whose `coveredEnd` exceeds the message list after a compaction.
4. Add tests: a cold resume with a stale summary triggers a bounded refresh and then substitutes; a cold session with no summary follows the chosen path; a failed refresh still sends uncompacted.

**Out of scope:** the estimator and trigger; the summary size cap; the warm-class policy.

## Acceptance

- A cold resume with a stale or prefix-mismatched held summary substitutes the refreshed summary on the request after preparation; `bun test` covers it with a fake clock and a fake summarizer.
- A cold session that never went warm either prepares at the end of its previous warm run or refreshes on the cold path, per the chosen design; `bun test` covers the chosen path.
- A refresh whose summarizer call rejects still sends the request uncompacted and stores no partial summary.
- The README "Warm-only preparation and bounded summary requests" section states the chosen rule and drops the sentence that a cold resume never initiates a fresh summary request when the chosen path does.
- `bun test` and `bun run typecheck` pass.
