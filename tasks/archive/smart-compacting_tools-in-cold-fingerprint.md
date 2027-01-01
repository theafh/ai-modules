---
description: "Include the tools schema in smart-compacting's cold fingerprint: a tools change invalidates the gateway prefix cache but the cold predicate does not see it."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2027-01-01T17:17:16Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Include the tools schema in the cold fingerprint

## Goal

Include the tools schema in the cold fingerprint so a tools change that invalidates the gateway's prefix cache is treated as cold. The current fingerprint hashes only the model, the system instructions, and the first message, so a changed tool list is invisible to the cold predicate and the request stays warm and goes out full-size.

## Context

- `fingerprintOf` in `src/summary.ts` builds `instructionsHash` and `firstMessageKey` from the system and messages; the cold predicate checks `requestState.model !== fingerprint.model`, `requestState.instructionsHash !== fingerprint.instructionsHash`, and `requestState.firstMessageKey !== fingerprint.firstMessageKey`. The estimator, by contrast, includes `event.tools`.
- The gateway's cache-warmth rule and the three rejection rules are in [smart-compacting_plugin.md](smart-compacting_plugin.md); the warm-only preparation and cold predicate design are in [smart-compacting_warm-summary-request.md](smart-compacting_warm-summary-request.md).
- The gateway request log's `new_tokens` field is 0-7,092 on the fresh warm rejection rows, so those rejections were not a new-token-at-once turn but the upstream charging the whole prompt as new (a cache miss, inferred from the gateway-reported magnitude against that field); the tools schema is one unrecorded prefix component.

## Approach

1. Add a `toolsHash` to the fingerprint and compare it in the cold predicate. `fingerprintOf` in `src/summary.ts` takes `tools?: Record<string, unknown>` optionally, mirroring `EstimateRequestInput.tools` in `src/estimator.ts`, so a caller that omits `tools` (`test/rolling.test.ts`, `test/estimator.test.ts`) yields an empty tools hash and keeps compiling; the `context` hook in `src/index.ts` passes `event.tools`. `prefixMatches` and `HeldSummary` stay message-only: the held summary's text depends only on the messages, because `buildSummaryPrompt` carries the transcript and the instruction and the summarizer request in `src/index.ts` sends no tools, so a tools change leaves the held summary valid; `toolsHash` is read by the cold predicate and carried in the request state alone, and the `compaction` hook in `src/index.ts` does not pass `event.tools`.
2. Store it in the request state beside the other fingerprint fields.
3. Add a test: a tools-schema change between two requests marks the second request cold; an unchanged tools schema leaves it warm.
4. Rewrite the `## Cold-trigger rule` passage in `harness-plugins/opencode_v2/smart-compacting/README.md` in place: replace the enumeration "the model, the initial instructions, or the first message" with the model, the initial instructions, the first message, or the tools schema, so the passage stays one statement of the cold predicate rather than gaining a separate appended note.

**Out of scope:** the warm-class policy decision ([smart-compacting_warm-class-policy.md](../smart-compacting_warm-class-policy.md)); the estimator formula ([smart-compacting_estimator-calibration.md](smart-compacting_estimator-calibration.md)).

## Acceptance

- With `autoCompact: false` and a valid held summary above `triggerSize`, a request whose tools schema changed since the last request substitutes the held summary, and one with an unchanged tools schema leaves the request untouched; `bun test` covers both, mirroring the existing prefix-change cases in `test/trigger.test.ts`.
- The request state carries the tools hash alongside the other fingerprint fields.
- `bun test` and `bun run typecheck` pass.
