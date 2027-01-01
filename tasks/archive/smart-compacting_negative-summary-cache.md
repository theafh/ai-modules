---
description: "Stop smart-compacting's readSummary caching a missing summary for the instance lifetime, so a summary created later is visible without a restart."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2027-01-01T14:26:32Z
status: finished
implemented-by: Andreas Hoffmann
design-extended: false
reported-by: Andreas Hoffmann
---

# Do not cache a missing summary for the instance lifetime

## Goal

Stop `readSummary` from caching a known absence for the plugin instance's lifetime. A summary written into `ctx.storage` outside this instance, or a transient `storage.get` failure cached as absence, stays invisible until the plugin restarts, so the substitution path can keep seeing "no summary" when one exists. (`prepareSummary` writes through `writeSummary`, which sets the positive cache entry before persisting, so a later preparation is already visible in the same instance.)

## Context

- `readSummary` in `src/index.ts` caches a negative lookup (`summaryCache`) with the same lifetime as a positive one; the cache is deleted only on `session.deleted`; `writeSummary` overwrites the entry with the new summary before persisting, regardless of persist success.
- The summary lifecycle (one held summary per session in `ctx.storage`, keyed by session ID) is in [smart-compacting_plugin.md](smart-compacting_plugin.md); the warm-only preparation that writes it is in [smart-compacting_warm-summary-request.md](smart-compacting_warm-summary-request.md).

## Approach

1. Do not store a miss in `summaryCache`: leave the positive entry that `writeSummary` sets as is, and drop the `summaryCache.set(sessionID, null)` on the read-miss path.
2. Add a test: a read with no summary, then a write of a summary, then a read returns the new summary without a restart.

**Out of scope:** the summary size cap, owned by `tasks/archive/smart-compacting_summary-growth-cap.md`; the cold-path refresh, owned by `tasks/smart-compacting_cold-session-summary-refresh.md`.

## Acceptance

- `bun test` covers a read-write-read sequence where the summary is written directly into storage without going through `writeSummary`, so the second read returns the newly written summary, and a read that still finds no summary when none was written.
- `bun test` and `bun run typecheck` pass.
