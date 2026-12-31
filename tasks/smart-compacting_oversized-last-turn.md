---
description: "Handle an oversized last turn in smart-compacting's keep boundary: computeKeepBoundary keeps a turn that alone exceeds keepSize whole, defeating the budget."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T13:23:01Z
status: open
reported-by: Andreas Hoffmann
---

# Bound an oversized last turn

## Goal

Handle the case where the last turn alone exceeds `keepSize`: `computeKeepBoundary` keeps that turn whole with a warning, so a single huge turn defeats the kept-tail size budget and can push a substituted request over the gateway limit.

## Context

- `computeKeepBoundary` in `src/keep.ts` keeps an oversized last turn whole with a warning ("keep a last turn that alone exceeds `keepSize` whole while recording a warning, because the alternative is an invalid request", in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md)).
- The kept tail is `keepSize` tokens (default 60,000) and the summary replaces the middle; warm-only preparation is in [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md).

## Approach

1. Decide the behaviour for an oversized last turn: keep it whole and raise the estimate (so the trigger accounts for it), or bound the kept tail differently while keeping the request valid (a tool-call/result pair must not be split).
2. Make the warning actionable: record it in the request state or log so an oversized turn is visible rather than silent.
3. Add a test with a last turn larger than `keepSize`: the request estimate reflects the turn's size and the trigger accounts for it.

**Out of scope:** the estimator formula; the summary cap.

## Acceptance

- A fixture whose last turn exceeds `keepSize` produces an estimate that includes the turn's full size and a recorded warning; `bun test` covers it.
- The keep boundary still never splits a tool call from its result; the existing keep-boundary tests pass.
- `bun test` and `bun run typecheck` pass.
