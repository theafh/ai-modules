---
description: "Release an auxiliary request's own local slot when its retry or pre-header failure occurs instead of holding it until the 330 s admission lease."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-18T17:23:39Z
updated: 2026-12-18T17:23:39Z
status: open
reported-by: "Andreas Hoffmann"
---

# Release an auxiliary slot on its pre-header retry

## Goal

An auxiliary request (title, compaction or generate) that fails before its
response headers and triggers a retry releases its own local concurrency slot
immediately, instead of holding it until the 330 s admission lease expires.
The release never frees a concurrent primary request's slot.

## Context

`src/index.ts`'s `addEntry` arms a lease timer for every non-primary entry using
`auxiliaryLeaseMs` (330000 ms by default), and clears that timer when response
headers arrive. `recordAttempt` for an auxiliary request records only
`{ kind }`, with no entry identity (`src/store.ts` documents that an auxiliary
attempt keeps no entry so a retry cannot release a primary slot). The `retry`
hook consumes the newest attempt but releases only when `attempt.kind ===
"primary"`, so an auxiliary failure before headers leaves its entry unreleased
until the admission lease fires.

The existing shadowing rule is deliberate: an auxiliary retry must never release
a primary request's slot, and a primary shadowed by a newer auxiliary record
stays recorded for the retry that later finds it newest. `README.md` documents
the release paths and the auxiliary lease behavior.

## Approach

- Record enough identity on an auxiliary attempt to let the `retry` hook release
  that auxiliary request's own entry without touching a primary entry, or keep
  a session-scoped auxiliary entry lookup keyed by the same attempt identity.
  Preserve the newest-attempt rule and the rule that a completed `2xx`
  auxiliary response prunes its own record.
- On an auxiliary retry, release only that auxiliary entry (and clear its lease
  timer) before the retry proceeds; leave any primary entry in the session
  untouched. Keep the 330 s lease as the fallback for a request that truly has
  neither a response nor a retry event, and keep the lease value validation.
- Add tests that drive an auxiliary request with no `http.response` hook and a
  retry event: assert its slot is released immediately, a concurrent primary
  remains held, and the primary record is still available for a later retry or
  idle cleanup. Keep the existing auxiliary/primary shadowing tests passing.
- Update `README.md`'s release and shadowing wording in the same change; bump
  the package version in `package.json` and `bun.lock` at commit time per the
  repo's harness-plugin versioning rule.

**Out of scope:** Removing the admission lease entirely; changing the retry
policy or the scheduler's slot model; changing the relay's admission behavior.

## Acceptance

- A test proves an auxiliary request that fails before response headers and
  triggers a retry frees its slot immediately (without waiting for the lease),
  while a concurrent primary entry stays held and remains releasable by its own
  retry or session idle.
- Existing primary/auxiliary shadowing tests and lease fallback tests pass;
  `README.md` matches the implemented release behavior; `bun test` and
  `bun run typecheck` pass for the package.
