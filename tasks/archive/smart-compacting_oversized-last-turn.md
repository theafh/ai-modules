---
description: "Handle an oversized last turn in smart-compacting's keep boundary: computeKeepBoundary keeps a turn that alone exceeds keepSize whole, defeating the budget."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2027-01-01T14:36:58Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Bound an oversized last turn

## Goal

Handle the case where the last turn alone exceeds `keepSize`: `computeKeepBoundary` keeps that turn whole with a warning, so a single huge turn defeats the kept-tail size budget and can push a substituted request over the gateway limit.

## Context

- `computeKeepBoundary` in `src/keep.ts` keeps an oversized last turn whole with a warning ("keep a last turn that alone exceeds `keepSize` whole while recording a warning, because the alternative is an invalid request", in [smart-compacting_plugin.md](smart-compacting_plugin.md)).
- The kept tail is `keepSize` tokens (default 60,000) and the summary replaces the middle; warm-only preparation is in [smart-compacting_warm-summary-request.md](smart-compacting_warm-summary-request.md).
- The gateway's live configuration pins `max_new_tokens_per_turn = 350_000` and `cold_body_bytes = 1_260_291`; the tracked default `0` derives `ceil(1,260,291 / 3.6) = 350,081`, and live probes on 2027-01-01 confirmed the upstream's new-session and per-turn limits at 350,000 tokens at the 3.6 divisor (`raw body bytes / 3.6`). The constant `GATEWAY_COLD_TOKEN_LIMIT = 350_000` is therefore the conservative token limit; the byte bound is 1,260,291 bytes.

## Approach

1. Keep an oversized last turn whole — the existing `computeKeepBoundary` behaviour, since bounding it differently would split a tool-call/result pair and produce an invalid request — and act on the over-limit risk: compute `estimateRequestSize` over the would-be substituted request (the system parts after `withPinnedParts` with the held summary appended, `event.tools`, and `boundary.kept` as the messages, passed with no `context` so the estimator takes its `systemTokens + toolsTokens + estimateMessages(input.messages)` branch over the whole kept tail) and compare it against the gateway's 350,000-token cold limit, named as an exported constant `GATEWAY_COLD_TOKEN_LIMIT = 350_000` following the existing `SUMMARY_REQUEST_TOKEN_LIMIT` convention; when that estimate exceeds the limit, withhold the substitution and send the request uncompacted rather than rewriting the prefix into a cache miss.
2. Make the existing warning actionable without re-stating the decision: `computeKeepBoundary` already emits `boundary.warning` and calls `onWarning` (wired to `console.warn` in `src/index.ts`), so record the outcome once as `requestState.oversizedLastTurn: boolean` through `updateRequestState`, merged into the `context` hook's trailing whole-spread `writeRequestState` in `src/index.ts`. The substitution condition stays stated once in step 1 and reads that request's own `computeKeepBoundary` result in `src/index.ts`; the persisted flag is observability only and is not an input to the substitution decision.
3. Add a test with a last turn larger than `keepSize` whose kept tail would push the substituted request past the gateway limit: assert the substitution is withheld and the request is sent uncompacted, while an under-limit fixture still substitutes; the over-limit fixture fails on today's tree.

**Out of scope:** the estimator formula; the summary cap.

## Acceptance

- A fixture whose oversized kept tail would push the substituted request past the gateway limit sends the request uncompacted with `event.messages` unchanged, while a fixture whose kept tail stays under the limit still substitutes; `bun test` covers both.
- The keep boundary still never splits a tool call from its result; the existing keep-boundary tests pass.
- `bun test` and `bun run typecheck` pass.
