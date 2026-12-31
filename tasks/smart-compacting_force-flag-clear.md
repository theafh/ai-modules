---
description: "Clear smart-compacting's post-rejection force flag only when a substitution was applied; the context hook writes force: false on every call today."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T13:23:01Z
status: open
reported-by: Andreas Hoffmann
---

# Clear the force flag only on a substitution

## Goal

Keep the post-rejection `force` flag until it actually substitutes a request. Today the `context` hook writes `force: false` into the request state on every call even when `substitute` stayed false (for example because no valid held summary existed), so a rejection's forced retry is silently dropped.

## Context

- In `src/index.ts` the `context` hook reads `const force = requestState.force === true`, computes `substitute`, and then writes `force: false` in the `writeRequestState` call at the end of the hook regardless of `substitute`.
- The `http.response` hook sets `force: true` and `lastRejectionAt` when a 4xx response matches a context-overflow pattern; the force branch is `if (force) substitute = valid`.
- The design says the flag overrides both the trigger and coldness for exactly one request ("A set force flag overrides both conditions for exactly one request") in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md); warm-only preparation is in [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md).

## Approach

1. Write `force: false` only when `substitute` was true; leave `force` untouched when the forced request could not be substituted (no valid summary), so the next request with a valid summary still gets the forced substitution.
2. Add a test: a forced request with no valid summary keeps `force: true`; a forced request that substitutes clears it; the request after a cleared flag is not substituted.

**Out of scope:** the request-state merge-write race (separate task); the 4xx status gate.

## Acceptance

- After a `context` call where `force` was true and `valid` was false, the persisted request state still carries `force: true`; after a call where the substitution happened, `force` is false. `bun test` covers both.
- The one-shot behaviour holds: the request after a substituted forced request is not substituted.
- `bun test` and `bun run typecheck` pass.
