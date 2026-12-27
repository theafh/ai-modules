---
description: "Make macro-loop mailbox filenames attempt-scoped with a current pointer, so an aside file identifies which attempt wrote it while old run files still adopt."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T22:03:33Z
status: open
reported-by: "Andreas Hoffmann"
---

# Name macro-loop mailbox files by attempt

## Goal

Macro-loop mailbox filenames identify the attempt that wrote them, with a current pointer for the active attempt, so an operator reading `mailbox/` can tell which attempt a return belongs to and existing run files still adopt correctly.

## Context

- `mailboxPath` and `mailboxAsidePath` in `src/state.ts` produce `mailbox/<step>.json` and `mailbox/<step>.<n>.json`, where `n` is an aside sequence number rather than the attempt; `moveMailboxAside` in `src/tick.ts` chooses the next free aside number.
- Real files show the ambiguity: `s5@w2.r1.2.json` held attempt-1's session while `s5@w2.r1.json` held attempt-2's, and `s5@w129.r2` had only `.2.json`.
- `sessionMailboxPath` already includes a `session-` infix to keep a stale attempt's write out of the canonical path; the aside naming is the remaining attempt-ambiguous surface.
- Archived `macro-loop_return-adoption.md` and `macro-loop_return-tool-stale-session.md` established return adoption and session-scoped returns; neither addresses attempt-scoped aside names.

## Approach

1. Make aside/current mailbox names include the attempt (for example `mailbox/<step>.attempt-<n>.json` plus a current pointer), updating `mailboxPath`/`mailboxAsidePath`/`moveMailboxAside` and the read-side mailbox recognition (`isRecordMailboxName` and adoption paths) together.
2. Keep read-side compatibility so existing canonical and `.n.json` files from earlier runs still adopt and count once.
3. Add tests covering attempt-scoped naming, adoption of an old `.n.json` file, and the stale-session write landing outside the canonical path.

## Acceptance

- A new return and its aside file carry the attempt in the filename, and a current pointer resolves the active attempt; a reader can map each mailbox file to its attempt without reading its contents.
- Existing mailbox files written with the old `<step>.json` / `<step>.<n>.json` names still adopt and count correctly.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
