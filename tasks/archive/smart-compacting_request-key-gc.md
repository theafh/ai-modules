---
description: "Add TTL/GC for smart-compacting request keys: they are removed only on session.deleted, so 20,725 keys persist with no TTL."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2027-01-01T15:42:15Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Garbage-collect stale request keys

## Goal

Add a request-key TTL and setup-time sweep so stale per-session request keys do not accumulate. Request keys are removed only on `session.deleted`, so 20,725 keys persist in plugin storage with no TTL; a key whose session is long gone still occupies storage and is returned by any `storage.scan` over the request-key prefix.

## Context

- The `session.deleted` cleanup in `src/index.ts` removes the session's summary and request keys; no other path deletes a request key, and no TTL exists.
- Request state carries `lastRequestAt` and `lastRejectionAt`, which give a per-key age to sweep on.
- `coldAfterHours` in `src/options.ts` is the plugin's only time option and is measured in hours; the `cold` predicate in `src/index.ts` treats idle time beyond `coldAfterHours` as cold.
- `readSummary` in `src/index.ts` reads the held summary independently of request state, and the README `## Warm-only preparation and bounded summary requests` section states that "a valid held summary is substituted on the cold resume", so a summary key outlives a swept request key without losing its purpose.
- The sibling task [smart-compacting_summary-growth-cap.md](../smart-compacting_summary-growth-cap.md) records 432 summary keys all-time at the 2027-01-01 snapshot (397 at the 2026-12-31 analysis snapshot); this task's own storage scan recorded 20,725 request keys at the 2027-01-01 snapshot (18,773 at the 2026-12-31 snapshot), with 14,059 of them older than 168 hours at the 2027-01-01T10:00Z snapshot, so summary keys remain a small fraction of the stored keys and the accumulation is the request-key population.
- The repository already prunes stale terminal records on a seven-day window: `RETENTION_MS = 7 * 24 * 60 * 60_000` in `harness-plugins/opencode_v2/macro-loop/src/registry.ts`.
- The storage layout (request keys and summary keys per session) is in [smart-compacting_plugin.md](smart-compacting_plugin.md); the summary persistence decision is in [smart-compacting_warm-summary-request.md](smart-compacting_warm-summary-request.md).

## Approach

1. Add the request-key TTL option `requestKeyTtlHours` to `src/options.ts`, carried through `SmartCompactingOptions`, `SmartCompactingFileConfig`, `DEFAULT_OPTIONS`, and `resolveOptions`, measured in hours like `coldAfterHours` and defaulting to `168` (7 days). The default matches the repository's seven-day stale-record retention (`RETENTION_MS` in `harness-plugins/opencode_v2/macro-loop/src/registry.ts`) and sits far above `coldAfterHours: 4`, so a session that has merely gone cold keeps its request state. A request key with no activity for `requestKeyTtlHours` is deleted.
2. Sweep once during plugin `setup`, before the session hooks are registered, and await the sweep before `setup` returns: the per-instance caches (`summaryCache`, `requestCache`, `pinnedCache`, `lastRequestCache`) are still empty at that point, so a swept key has no cached entry to resurrect it, and no timer is created that the cleanup callback must dispose. The sweep pages through `runtime.storage.scan({ prefix: "smart-compacting:request:" })`, passing the previous result's `next` cursor as `after` on the next call until a result carries no `next`; a scan failure is logged with `logError` and ends the sweep without failing `setup`. A key's age runs from the later of its `lastRequestAt` and `lastRejectionAt`; a key carrying neither timestamp counts as stale, matching the `cold` rule in `src/index.ts` that treats a missing `lastRequestAt` as cold.
3. Remove only request keys. The sweep leaves each session's summary key in place, because `readSummary` in `src/index.ts` and the cold-resume substitution path do not depend on request state, so a summary key whose request key was swept still serves a cold resume as the README `## Warm-only preparation and bounded summary requests` section states. The `session.deleted` cleanup in `src/index.ts` stays unchanged and remains the path that removes both the summary and request keys.
4. Add a test with a fake clock: a key idle past the TTL is removed; a recently active key is kept.

**Out of scope:** changing the storage backend; the request-state merge-write; expiring or sweeping summary keys, which stay removed only on `session.deleted`.

## Acceptance

- With a fake clock, a sweep removes a request key whose latest timestamp (the later of `lastRequestAt` and `lastRejectionAt`) is past `requestKeyTtlHours`, removes a key carrying neither timestamp, and keeps a recently active key and a key whose only recent timestamp is `lastRejectionAt`; `bun test` covers each case.
- Driving the plugin through "Sweep once during plugin `setup`", with a stale request key already seeded in storage before the plugin starts, removes that key from storage by the time `setup` resolves without a test calling the sweep helper directly; `bun test` covers it.
- With a fake `scan` in `test/helpers.ts` that serves entries in two pages — page one returning a `next` cursor and page two returning the remainder only when called with that cursor as `after` — a sweep over stale request keys spanning both pages removes the stale key that appears only on page two; a single-call sweep that never passes `next` as `after` fails this test, and `bun test` covers it.
- After a sweep removes a stale request key, the session's summary key remains in storage, and `session.deleted` still removes both keys; `bun test` covers both.
- `DEFAULT_OPTIONS` and `resolveOptions()` yield `requestKeyTtlHours: 168`, the option overrides through `ctx.options` and the config file like the other options, and the default exceeds `coldAfterHours`; `bun test` covers it in `test/options.test.ts`.
- README names `requestKeyTtlHours` in the `## Options` default JSON block and its bullet list with its default and hours unit, and states that the sweep removes only request keys.
- `make test-packages PKG=smart-compacting` and `make lint` pass.
