---
description: "Make the auxiliary response hook release its own slot when the response Request object differs from the stored one, instead of clearing the lease and holding until idle."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-18T17:23:39Z
updated: 2026-12-18T17:23:39Z
status: open
reported-by: "Andreas Hoffmann"
---

# Release the auxiliary slot when response lookup misses

## Goal

An auxiliary response body's terminal event releases its own local slot even
when the `Request` object passed to `http.response` is not the exact object
stored in `byRequest`. The slot is not stranded until session idle or disposal,
and the fallback never releases a concurrent primary entry.

## Context

In `src/index.ts`, the auxiliary branch of the `http.response` hook looks up
its entry only with `byRequest.get(event.request)` and has no fallback, unlike
the primary branch which falls back to `soleEntry(bySession.get(sessionID))`.
The auxiliary branch also clears its admission lease timer as soon as response
headers arrive, so if `byRequest` misses, the entry is never released by the
body's terminal event and remains held until session idle/dispose. `byRequest`
is a per-instance `WeakMap` keyed by the exact `Request` object, and
`src/store.ts` tracks entries by session.

## Approach

- Resolve the auxiliary entry robustly in the response hook: when
  `byRequest.get(event.request)` misses, select the session's auxiliary entry
  by a stable identity or a session-scoped auxiliary lookup, never selecting a
  primary entry. Keep the admission lease armed until the entry is resolved or
  released, rather than clearing it before the response body is wrapped.
- Preserve the existing behavior that a `2xx` auxiliary body prunes its own
  attempt record, a failed or non-2xx body keeps its record for its retry, and
  a concurrent primary entry is never released by an auxiliary response.
- Add tests where the response hook receives a different `Request` object than
  the request hook stored: assert the auxiliary slot is released on
  `response-end`, `response-error` and `response-cancel`; assert a concurrent
  primary slot stays held; assert a missed lookup with no matching auxiliary
  entry still leaves the lease as the fallback.
- Update `README.md`'s release wording if needed; bump the package version in
  `package.json` and `bun.lock` at commit time per the repo's harness-plugin
  versioning rule.

**Out of scope:** Changing the OpenCode runtime's Request identity behavior;
changing the primary lookup path; changing the scheduler's slot accounting.

## Acceptance

- A test passing a different `Request` object to `http.response` for an
  auxiliary request observes the auxiliary slot released on every body terminal
  event, while a concurrent primary entry remains held.
- Existing auxiliary shadowing, attempt-record and lease-fallback tests pass;
  `bun test` and `bun run typecheck` pass for the package.
