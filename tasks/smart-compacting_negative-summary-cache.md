---
description: "Stop smart-compacting's readSummary caching a missing summary for the instance lifetime, so a summary created later is visible without a restart."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T13:23:01Z
status: open
reported-by: Andreas Hoffmann
---

# Do not cache a missing summary for the instance lifetime

## Goal

Stop `readSummary` from caching a known absence for the plugin instance's lifetime. A summary written later (after a failed read or by a later preparation) is currently invisible until the plugin restarts, so the substitution path can keep seeing "no summary" when one exists.

## Context

- `readSummary` in `src/index.ts` caches a negative lookup (`summaryCache`) with the same lifetime as a positive one; the cache is cleared only on `session.deleted` and on a successful write.
- The summary lifecycle (one held summary per session in `ctx.storage`, keyed by session ID) is in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md); the warm-only preparation that writes it is in [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md).

## Approach

1. Do not cache a missing summary: skip the cache on a miss, or invalidate the cache entry on a write or a failed read.
2. Add a test: a read with no summary, then a write of a summary, then a read returns the new summary without a restart.

**Out of scope:** the summary size cap; the cold-path refresh.

## Acceptance

- `bun test` covers a read-write-read sequence where the second read returns the newly written summary, and a read that still finds no summary when none was written.
- `bun test` and `bun run typecheck` pass.
