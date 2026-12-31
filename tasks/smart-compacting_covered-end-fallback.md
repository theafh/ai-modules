---
description: "Fix smart-compacting's summary fallback: when coveredEnd exceeds the new keep boundary the code re-summarises from message 0 instead of the right index."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T13:23:01Z
status: open
reported-by: Andreas Hoffmann
---

# Do not fall through to re-summarise from message 0

## Goal

When an existing summary's `coveredEnd` exceeds the new keep boundary, start the next summary from the right index instead of re-summarising the whole history from message 0. The current fallthrough re-summarises from scratch (`from = 0`, `extend = false`), discarding the covered range the held summary already represents.

## Context

- `prepareSummary` in `src/index.ts` falls through to `from = 0, extend = false` when the existing summary's `coveredEnd` exceeds the new keep boundary computed by `computeKeepBoundary`.
- `computeKeepBoundary` in `src/keep.ts` walks backward from the last message, snaps to the last user message at or before the cut, and widens to `minTailTurns`; an oversized last turn is kept whole with a warning.
- The rolling-summary rules ("summarize only the delta and extend the held summary", "re-summarize from scratch when the model, the initial instructions, or the first message changed") are in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md); warm-only preparation is in [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md).

## Approach

1. Handle the backward-moving boundary explicitly: when `coveredEnd` exceeds the new keep boundary, clamp the boundary to the keep-boundary index and extend from there, or regenerate from the boundary without re-summarising messages the previous summary already covers.
2. Keep the re-summarise-from-scratch path for a changed model, `instructionsHash`, or `firstMessageKey`.
3. Add a test where the keep boundary moves backward and assert the summary is not regenerated from message 0.

**Out of scope:** the summary cap; the cold-path refresh.

## Acceptance

- A fixture where the new keep boundary is below the held summary's `coveredEnd` does not re-summarise from message 0; the summariser receives only the delta or the clamped range. `bun test` covers it.
- A changed model, `instructionsHash`, or `firstMessageKey` still re-summarises from scratch; `bun test` covers it.
- `bun test` and `bun run typecheck` pass.
