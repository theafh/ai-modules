---
description: "Let fold-conflict resolver sessions use macro_return by resolving their step id from the resolver carriers."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T00:17:20Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Let fold resolvers use macro_return

## Goal

A fold-conflict resolver child can call `macro_return` and have its return accepted through the ordinary return path, matching the resolver prompt's instruction to return using its step id.

## Context

- `src/index.ts` `findReturnTarget` scans only `state.steps` records whose status is `dispatched` and whose `sessionID` matches.
- A resolver session lives in `record.foldResolver` (settle-time, with the folding record in `returned`) or in `state.laneFolds[key].resolver` (completion-fold carrier).
- Every resolver child's `macro_return` call answers with the file-fallback error and the child succeeds only by writing the mailbox file, despite the README return contract and the resolver prompt naming its step id.

## Approach

1. Extend `findReturnTarget` to resolve resolver sessions carried on a folding step record and on `state.laneFolds[key].resolver`, returning the same target shape the resolver's mailbox path expects.
2. Keep the mailbox file fallback working for compatibility.
3. Add tests in `test/tool.test.ts` and `test/lane.test.ts` where a completion-fold resolver and a settle-time fold resolver call `macro_return`, resolving through the production `findReturnTarget` exported from `src/index.ts` rather than the test-local `returnTargetOf` copy.

## Acceptance

- A test dispatches a completion-fold resolver, has its session call `macro_return`, and asserts the return is accepted from the resolver mailbox path and the fold completes.
- A test does the same for a settle-time fold resolver.
- `findReturnTarget(repo, service, resolver.sessionID)` from `src/index.ts` returns the resolver target for both a completion-fold resolver and a settle-time fold resolver.
- Existing fold tests pass, and the package tests and type check pass.
