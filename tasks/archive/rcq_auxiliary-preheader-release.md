---
description: "Release an auxiliary request's own local slot when its retry or pre-header failure occurs instead of holding it until the 330 s admission lease."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-18T17:23:39Z
updated: 2026-12-19T09:22:04Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Release an auxiliary slot on its pre-header retry

## Goal

An auxiliary request (title, compaction or generate) that fails before its
response headers and triggers a retry releases its own local concurrency slot
immediately when its attempt is the newest recorded attempt for the session and
provider, instead of holding it until the 330 s admission lease expires. That
release never frees a concurrent primary request's slot.

## Context

`src/index.ts`'s `addEntry` arms a lease timer for every non-primary entry using
`auxiliaryLeaseMs` (330000 ms by default), and clears that timer when response
headers arrive. `recordAttempt` for an auxiliary request records only
`{ kind }`, with no entry identity (`src/store.ts` records the actual rationale: an auxiliary attempt holds a slot too but records no entry because the `retry` event names no request identity, so a retry must never release an auxiliary slot and over-admit past the configured maximum; an auxiliary slot is freed by `http.response` or its admission lease, and recording the auxiliary attempt beside the primary keeps the primary's record alive until a retry finds it newest or the session ends). The `retry`
hook consumes the newest attempt but releases only when `attempt.kind ===
"primary"`, so an auxiliary failure before headers leaves its entry unreleased
until the admission lease fires.

The existing shadowing rule is deliberate: a retry that finds an auxiliary
attempt newest releases only that auxiliary entry and never a primary one, and
a primary shadowed by a newer auxiliary record stays recorded for the retry
that later finds it newest. `README.md` documents the release paths and the
auxiliary lease behavior.

## Approach

- Populate the existing `Attempt.entry` field on auxiliary attempts (the field
  primary attempts already record) so the `retry` hook can release that
  auxiliary request's own entry when its attempt is the newest recorded one.
  Preserve the newest-attempt rule and the rule that a completed `2xx`
  auxiliary response prunes its own record.
- The `retry` event names only the session and provider, so the `retry` hook
  attributes a retry to the newest recorded attempt and cannot tell which
  request originated it. On a retry, release the entry carried by the newest
  recorded attempt (primary or auxiliary) and clear its lease timer before the
  retry proceeds. When the newest recorded attempt is auxiliary, release that
  auxiliary entry and leave any primary entry in the session untouched —
  including when a newer auxiliary attempt shadows a primary attempt, where a
  retry frees the auxiliary slot while the primary slot stays held. When the
  newest recorded attempt is primary, the existing primary release stands and
  an older auxiliary slot stays held until its response or admission lease.
  Keep the 330 s lease as the fallback for a request that truly has neither a
  response nor a retry event, and keep the lease value validation.
- Prune an auxiliary attempt record only on the explicit completed-2xx path;
  guard `releaseEntry`'s `dropEntryAttempt(entry)` call so it drops only a
  primary record (`entry.kind === "primary"`). A failed auxiliary response
  (non-2xx body end), a body cancelled before any chunk, and the admission lease
  each free the auxiliary slot without dropping its attempt record. Session idle
  and dispose drop the session's attempt records as today (`releaseSession` and
  the dispose path call `attempts.delete(sessionID)`), so the idle-cleanup and
  dispose behavior stays unchanged.
- Add tests that drive an auxiliary request with no `http.response` hook and a
  retry event while its attempt is the newest recorded one: assert its slot is
  released immediately, a concurrent primary remains held, and the primary
  record is still available for a later retry or idle cleanup. Also cover an
  auxiliary request whose response fails (a non-2xx body end or a body
  cancelled before any chunk): assert its slot is freed while its record
  survives, so the next retry consumes that auxiliary record and leaves a
  concurrent primary held. Rewrite the existing auxiliary/primary shadowing
  tests in place to the new expectation (an auxiliary retry releases its own
  slot and the primary stays held), and keep the tests whose expectation is
  unchanged (failed-auxiliary record retention, idle cleanup, lease fallback)
  passing. Cover the reverse ordering with a test: when a primary attempt is
  recorded after an auxiliary attempt, a retry releases the primary slot while
  the older auxiliary slot stays held until its response or admission lease.
- Update `README.md`'s release and shadowing wording in the same change.
- Rewrite in place the two code comments that assert the old invariant: the
  `Attempt.entry` JSDoc in `src/store.ts` ("an auxiliary attempt holds a slot
  too, but records no entry here: the `retry` event names no request identity,
  so a retry must never release an auxiliary slot and over-admit past the
  configured maximum") and the `retry` hook comment in `src/index.ts` ("an
  auxiliary one (which holds a slot but is never released here)"). Replace each
  comment's existing text with the new release rule rather than appending a
  second note beside it. Also rewrite `test/plugin.test.ts`'s "a primary
  transport retry while an auxiliary title holds a slot leaves that slot held"
  test in place to expect the auxiliary slot freed and the primary slot still
  held.

**Out of scope:** Removing the admission lease entirely; changing the retry
policy or the scheduler's slot model; changing the relay's admission behavior;
changing the newest-attempt retry policy for the reverse admission ordering
where a primary attempt is recorded after an auxiliary attempt (the retry
releases the primary slot and the older auxiliary slot waits for its response
or admission lease).

## Acceptance

- A test proves an auxiliary request that fails before response headers and
  triggers a retry while its attempt is newest frees its slot immediately
  (without waiting for the lease), while a concurrent primary entry stays held
  and remains releasable by its own retry or session idle.
- A test proves that when a primary attempt is recorded after an auxiliary
  attempt, a retry releases the primary slot while the older auxiliary slot
  stays held until its response or admission lease.
- A test proves that when a newer auxiliary attempt shadows a primary attempt, a
  retry frees the auxiliary slot and leaves the primary slot held (the rewritten
  auxiliary-shadowing retry test).
- A test proves a failed auxiliary response frees its slot while keeping its
  attempt record, so the next retry consumes the auxiliary record and leaves a
  concurrent primary entry held; the existing record-retention tests
  (`test/plugin.test.ts` "a failed auxiliary response keeps its record so its
  retry cannot free the primary", "a 2xx auxiliary response whose body fails
  keeps its record for its retry", "an auxiliary 2xx body cancelled before any
  chunk keeps its record so a retry leaves the primary held") and the
  primary-release record-drop test ("a released primary leaves no attempt
  record for a later retry") continue to pass.
- The auxiliary/primary shadowing tests in `test/plugin.test.ts` are rewritten
  in place to the new expectation (an auxiliary retry releases its own slot and
  the primary stays held); the tests whose expectation is unchanged — failed-
  auxiliary record retention, idle cleanup, and lease fallback — pass unchanged.
  `README.md` and the `src/store.ts` and `src/index.ts` comments match the
  implemented release behavior; `bun test` and `bun run typecheck` pass for the
  package.
