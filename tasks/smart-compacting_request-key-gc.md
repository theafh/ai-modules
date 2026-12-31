---
description: "Add TTL/GC for smart-compacting request keys: they are removed only on session.deleted, so 18,773 keys persist with no TTL."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T13:23:01Z
status: open
reported-by: Andreas Hoffmann
---

# Garbage-collect stale request keys

## Goal

Add a TTL or sweep so stale per-session request keys do not accumulate. Request keys are removed only on `session.deleted`, so 18,773 keys persist in plugin storage with no TTL; a key whose session is long gone still occupies storage and is scanned by every read path that lists keys.

## Context

- The `session.deleted` cleanup in `src/index.ts` removes the session's summary and request keys; no other path deletes a request key, and no TTL exists.
- Request state carries `lastRequestAt` and `lastRejectionAt`, which give a per-key age to sweep on.
- The storage layout (request keys and summary keys per session) is in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md); the summary persistence decision is in [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md).

## Approach

1. Add a TTL (option in `src/options.ts`) after which a request key with no activity is deleted, swept on plugin setup and periodically or on write.
2. Keep the `session.deleted` cleanup and the summary key in step with the request key so no orphan summary remains.
3. Add a test with a fake clock: a key idle past the TTL is removed; a recently active key is kept.

**Out of scope:** changing the storage backend; the request-state merge-write.

## Acceptance

- With a fake clock, a request key whose `lastRequestAt` is past the TTL is removed on sweep and a recently active key is kept; `bun test` covers both.
- A summary key for a swept session is removed with its request key, or the sweep leaves no orphan summary.
- README names the TTL option.
- `bun test` and `bun run typecheck` pass.
