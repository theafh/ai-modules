---
description: "Await the upstream reader cancellation before releasing a local concurrency slot on response cancel, and do not count a failed cancel as a completed success."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-18T17:23:39Z
updated: 2026-12-19T10:17:34Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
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

In `src/index.ts`, `finish` (primary) and `finishAux` (auxiliary) release the
entry in their `finally` block. Each wrapper's `cancel(reason)` calls its
finish helper synchronously before awaiting its reader's cancel: the primary
wrapper calls `finish("response-cancel")` before
`await reader.cancel(reason)`, and the auxiliary wrapper calls
`finishAux("response-cancel")` before `await auxReader.cancel(reason)`. The
code also treats `response-cancel` with `delivered === true` (primary) or
`auxDelivered === true` (auxiliary) as `completed`, which reconciles usage and
records a clean success. The plugin comment says the runtime cancels a
completed provider stream instead of reading it to `done`, so cancel after a
chunk is a normal completion signal; the defect is releasing the slot and
declaring success before the upstream cancellation is acknowledged.

A concurrent request can therefore take the freed slot while the cancelled
request is still live upstream, and a failed cancel is still counted as a
success. `README.md`'s Behavior section documents the release and recovery
rules that must stay truthful after the change.

## Approach

- Restructure the body wrapper's cancel path so it marks the wrapper as
  cancelling before awaiting `reader.cancel(reason)`, so a pull-side
  `{done: true}` or read error from the in-flight `reader.read()` cannot release
  the slot while the cancel is pending, and `releaseEntry` runs only after the
  cancel settles. Keep the completion classification for a cancel after a
  delivered chunk, but perform reconcile, success recording and release only
  after the cancel resolves; if `reader.cancel` rejects, release without
  success/reconcile and rethrow the upstream error so the wrapper's
  `cancel(reason)` promise rejects, as it does today.
- Apply the same ordering to the primary and auxiliary wrappers and preserve
  exactly-once release on `done`, read error, cancel and session/dispose
  cleanup.
- Add tests using a controllable reader whose `cancel` promise stays pending:
  assert the slot remains occupied and a competing request stays queued until
  the promise resolves, for both primary and auxiliary requests; assert a
  rejected cancel releases the slot without recording success; keep the
  existing cancel-after-chunk recovery tests passing.
- Update `README.md`'s release and `2xx` cancel wording and the
  `wiki/concepts/request-concurrency-queue.md` passages that state unconditional
  release and success on a `2xx` cancel (the completed-`2xx` auxiliary-body prune
  sentence and the `2xx` body success-on-cancel sentence) in the same change, and
  record the page edit in a dated `wiki/log.md` entry.

**Out of scope:** Changing the OpenCode runtime's cancel semantics; changing
scheduler slot accounting beyond the release ordering; changing the relay's
admission behavior.

## Acceptance

- A test with a pending `reader.cancel` observes the local slot still active
  and the next queued request still waiting until the promise resolves, for
  primary and auxiliary responses, and a test that cancels while a `reader.read()`
  is pending observes the same hold until the cancel settles.
- A rejected `reader.cancel` releases the slot exactly once, does not call
  success recovery, and makes the wrapper's `cancel(reason)` promise reject with
  the upstream error; existing body-end/error/cancel tests pass.
- `README.md` matches the implemented ordering and `bun test` and
  `bun run typecheck` pass for the package.
- `wiki/concepts/request-concurrency-queue.md`'s completed-`2xx` auxiliary-body
  prune sentence and its `2xx` body success-on-cancel sentence state that release
  and success wait for the upstream cancel to settle and that a rejected cancel
  is not a success, with the prior unconditional-release wording superseded, and
  `wiki/log.md` carries a dated entry naming the page and the change.
