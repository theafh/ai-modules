---
description: "Make the auxiliary response hook release its own slot when the response Request object differs from the stored one, instead of holding the slot until the admission lease expires."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-18T17:23:39Z
updated: 2026-12-19T09:40:30Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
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
The auxiliary branch clears its admission lease timer only inside the
`if (entry?.leaseTimer)` guard after `byRequest.get(event.request)` resolves an
entry, so when `byRequest` misses the lease stays armed and the body's terminal
event does not release the entry; the entry stays held until the admission
lease expires (default 330000 ms, floor 300000 ms), unless session idle,
delete, or interrupt (`releaseSession`) or instance dispose releases it earlier. `byRequest`
is a per-instance `WeakMap` keyed by the exact `Request` object, and
`src/store.ts` tracks entries by session.

## Approach

- Resolve the auxiliary entry robustly in the response hook: when
  `byRequest.get(event.request)` misses, select the session's auxiliary entry
  through a session-scoped lookup over `bySession` that matches an unreleased
  entry whose `kind` equals `event.kind`, and use it only when exactly one
  unreleased auxiliary entry matches; when more than one matches, release
  nothing and leave the admission lease as the fallback, and never select a
  primary entry. Clear the admission lease once the entry is resolved by the
  lookup; it stays armed only when no entry resolves.
- Resolve the auxiliary attempt record through the same fallback as its entry,
  not the exact-`Request`-keyed `auxAttemptByRequest` lookup alone, so a `2xx`
  auxiliary body still prunes its own attempt record when the response carries a
  different `Request` object. A failed or non-`2xx` body keeps its record for
  its retry, and a concurrent primary entry is never released by an auxiliary
  response.
- Add tests where the response hook receives a different `Request` object than
  the request hook stored: assert the auxiliary slot is released on
  `response-end`, `response-error` and `response-cancel`; assert a concurrent
  primary slot stays held; assert a missed lookup with no matching auxiliary
  entry still leaves the lease as the fallback.
- Update `README.md`'s release wording if needed.

**Out of scope:** Changing the OpenCode runtime's Request identity behavior;
changing the primary lookup path; changing the scheduler's slot accounting.

## Acceptance

- A test passing a different `Request` object to `http.response` for an
  auxiliary request observes the auxiliary slot released on every body terminal
  event, while a concurrent primary entry remains held.
- A test passing a different `Request` object to `http.response` for a `2xx`
  auxiliary request observes that request's attempt record pruned so the next
  retry does not consume it, while a failed or non-`2xx` body keeps its record.
- With two concurrent unreleased auxiliary entries of the same kind in one
  session, a response hook receiving a different `Request` object releases
  neither slot and leaves both entries held; once only one unreleased auxiliary
  entry remains, its body terminal event releases that slot.
- A test passing a different `Request` object to `http.response` with no
  matching auxiliary entry observes the admission lease left armed and a
  concurrent primary entry held.
- Existing auxiliary shadowing, attempt-record and lease-fallback tests pass;
  `bun test` and `bun run typecheck` pass for the package.
