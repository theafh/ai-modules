---
description: "Await the upstream reader cancellation before releasing a local concurrency slot on response cancel, and do not count a failed cancel as a completed success."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-18T17:23:39Z
updated: 2026-12-18T17:23:39Z
status: open
reported-by: "Andreas Hoffmann"
---

# Await upstream cancel before releasing a slot

## Goal

When a response body is cancelled, the local concurrency slot stays held until
the upstream reader's `cancel` promise settles. A cancel after a delivered
chunk still counts as the runtime's normal completion signal for reconcile and
recovery only after the cancel succeeds; a rejected cancel releases the slot as
a failure, not a success. The same ordering applies to primary and auxiliary
response wrappers.

## Context

In `src/index.ts`, both `finish` (primary) and `finishAux` (auxiliary) release
the entry in their `finally` block, and both `cancel(reason)` methods call
`finish("response-cancel")` synchronously before `await reader.cancel(reason)`.
The code also treats `response-cancel` with `delivered === true` as `completed`,
which reconciles usage and records a clean success. The plugin comment says the
runtime cancels a completed provider stream instead of reading it to `done`, so
cancel after a chunk is a normal completion signal; the defect is releasing the
slot and declaring success before the upstream cancellation is acknowledged.

A concurrent request can therefore take the freed slot while the cancelled
request is still live upstream, and a failed cancel is still counted as a
success. `README.md`'s Behavior section documents the release and recovery
rules that must stay truthful after the change.

## Approach

- Restructure the body wrapper's cancel path so `await reader.cancel(reason)`
  settles before `releaseEntry` runs. Keep the completion classification for a
  cancel after a delivered chunk, but perform reconcile, success recording and
  release only after the cancel resolves; if `reader.cancel` rejects, treat the
  attempt as a response error (release without success/reconcile).
- Apply the same ordering to the primary and auxiliary wrappers and preserve
  exactly-once release on `done`, read error, cancel and session/dispose
  cleanup.
- Add tests using a controllable reader whose `cancel` promise stays pending:
  assert the slot remains occupied and a competing request stays queued until
  the promise resolves, for both primary and auxiliary requests; assert a
  rejected cancel releases the slot without recording success; keep the
  existing cancel-after-chunk recovery tests passing.
- Update `README.md`'s release and `2xx` cancel wording in the same change;
  bump the package version in `package.json` and `bun.lock` at commit time per
  the repo's harness-plugin versioning rule.

**Out of scope:** Changing the OpenCode runtime's cancel semantics; changing
scheduler slot accounting beyond the release ordering; changing the relay's
admission behavior.

## Acceptance

- A test with a pending `reader.cancel` observes the local slot still active
  and the next queued request still waiting until the promise resolves, for
  primary and auxiliary responses.
- A rejected `reader.cancel` releases the slot exactly once and does not call
  success recovery; existing body-end/error/cancel tests pass.
- `README.md` matches the implemented ordering and `bun test` and
  `bun run typecheck` pass for the package.
