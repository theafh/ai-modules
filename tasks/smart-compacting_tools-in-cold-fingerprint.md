---
description: "Include the tools schema in smart-compacting's cold fingerprint: a tools change invalidates the gateway prefix cache but the cold predicate does not see it."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T13:23:01Z
status: open
reported-by: Andreas Hoffmann
---

# Include the tools schema in the cold fingerprint

## Goal

Include the tools schema in the cold fingerprint so a tools change that invalidates the gateway's prefix cache is treated as cold. The current fingerprint hashes only the model, the system instructions, and the first message, so a changed tool list is invisible to the cold predicate and the request stays warm and goes out full-size.

## Context

- `fingerprintOf` in `src/index.ts` builds `instructionsHash` and `firstMessageKey` from the system and messages; the cold predicate checks `requestState.model !== fingerprint.model`, `requestState.instructionsHash !== fingerprint.instructionsHash`, and `requestState.firstMessageKey !== fingerprint.firstMessageKey`. The estimator, by contrast, includes `event.tools`.
- The gateway's cache-warmth rule and the three rejection rules are in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md); the warm-only preparation and cold predicate design are in [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md).
- The 2026-12-17..31 analysis could not separate a new-token-at-once rejection from a cache miss caused by a prefix change; the tools schema is one unrecorded prefix component.

## Approach

1. Add a `toolsHash` to the fingerprint and compare it in the cold predicate.
2. Store it in the request state beside the other fingerprint fields.
3. Add a test: a tools-schema change between two requests marks the second request cold; an unchanged tools schema leaves it warm.

**Out of scope:** the warm-class policy decision; the estimator formula.

## Acceptance

- A request whose tools schema changed since the last request is cold (the `cold` flag is true) and one with an unchanged tools schema is not; `bun test` covers both.
- The request state carries the tools hash alongside the other fingerprint fields.
- `bun test` and `bun run typecheck` pass.
