---
description: "Fix smart-compacting's summary fallback: when coveredEnd exceeds the new keep boundary the code re-summarises from message 0 instead of the right index."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T15:00:08Z
status: ready
reported-by: Andreas Hoffmann
---

# Do not fall through to re-summarise from message 0

## Goal

When an existing summary's `coveredEnd` exceeds the new keep boundary, start the next summary from the right index instead of re-summarising the whole history from message 0. The current fallthrough re-summarises from scratch (`from = 0`, `extend = false`), discarding the covered range the held summary already represents.

## Context

- `prepareSummary` in `src/index.ts` falls through to `from = 0, extend = false` when the existing summary's `coveredEnd` exceeds the new keep boundary computed by `computeKeepBoundary`.
- `computeKeepBoundary` in `src/keep.ts` walks backward from the last message, snaps to the last user message at or before the cut, and widens to `minTailTurns`; an oversized last turn is kept whole with a warning.
- The rolling-summary rules ("summarize only the delta and extend the held summary", "re-summarize from scratch when the model, the initial instructions, or the first message changed") are in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md); warm-only preparation is in [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md). The archived rule "Summarize everything before the keep boundary" is superseded for a backward-moving boundary: when `coveredEnd` exceeds the new keep boundary, the held summary already covers the kept tail, so the next summary starts from the right index rather than from message 0. The archived file stays as delivered; this task is the superseding passage.

## Approach

1. Handle the backward-moving boundary explicitly: when `coveredEnd` exceeds the new keep boundary, reuse the held summary unchanged and make no summariser call, keeping its recorded `coveredEnd` — the same reuse branch that already returns early when `existing.coveredEnd === coveredEnd`. `summaryCoversTail` already accepts a held summary whose `coveredEnd` sits at or past the keep boundary, and the held summary already covers the range a later forward extension starts from. Do not clamp `coveredEnd` down: `uncoveredTailTokens` would then count covered messages as uncovered, and a later forward extension would re-summarise already-summarised turns that `combineSummary` duplicates.
2. Keep the re-summarise-from-scratch path for a changed model, `instructionsHash`, or `firstMessageKey`.
3. Add a test where the keep boundary moves backward and assert the summary is not regenerated from message 0.

**Out of scope:** the summary cap, owned by `tasks/smart-compacting_summary-growth-cap.md`; the cold-path refresh, owned by `tasks/smart-compacting_cold-session-summary-refresh.md`.

## Acceptance

- A fixture where the new keep boundary is below the held summary's `coveredEnd` keeps the held summary: the stored summary still covers the range the held summary covered, its recorded `coveredEnd` is unchanged, and no summariser call is made. The test asserts the summariser call count and the stored `coveredEnd`, and fails if any summariser prompt carries a message before the held summary's `coveredEnd`, so regenerating from message 0 or dropping the held summary fails it. `bun test` covers it.
- A changed model, `instructionsHash`, or `firstMessageKey` still re-summarises from scratch; `bun test` covers it.
- `bun test` and `bun run typecheck` pass.
