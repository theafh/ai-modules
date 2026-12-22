---
description: "Make macro_return session-scoped so a stale attempt cannot block or overwrite the current attempt's accepted return."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Make macro_return session-scoped

## Goal

`macro_return` is scoped to the calling session: a stale attempt cannot block the current attempt with an `already recorded` refusal, and a stale attempt cannot overwrite the current attempt's accepted canonical return. A call from a session with no dispatched step receives a refusal that does not tell it to write the canonical mailbox file.

## Context

- `src/tool.ts` first-wins guard tests only whether the canonical mailbox file exists and ignores which session wrote it.
- When no dispatched step matches the calling session, the tool's fallback message tells the child to write the canonical mailbox file itself, with no attempt-scoped path or write guard.
- `src/tick.ts` `validReturn` already rejects a canonical return whose session differs from the record's current session.
- In `run-20261220231127-d29af4`, stale attempt-1 children blocked current attempts (`s39`, `s73`) and overwrote accepted returns (`s16`, `s103`, `s44`); an archived attempt-1 child became active again after its attempt was failed and retried.
- Preferred direction: compare the existing mailbox file's session with the caller before refusing as first-wins and keep the write path session-scoped.

## Approach

1. In `src/tool.ts`, read the existing canonical return and compare its session with the calling session; refuse only when the same session already has a return, and otherwise report the session mismatch without instructing a write.
2. Guard the canonical write path against a stale session: the tool refuses a stale session, and the fallback message names the mismatch instead of a mailbox path the child can write.
3. Keep the `validReturn` session check in `src/tick.ts` as the read-side guard; verify the two sides agree on session identity.
4. Update the README return contract and mailbox notes to state the session scope.

## Acceptance

- A test writes a canonical mailbox for session A and calls `macro_return` from a stale session B; the call is refused with a message naming the session mismatch and the file content is unchanged.
- A test accepts a return from the current session, then calls `macro_return` from a stale attempt; the canonical file keeps the current attempt's content.
- A test calls `macro_return` from a session with no dispatched step; the response contains no instruction to write the canonical mailbox path.
- Existing adoption and state-machine tests pass, and the package tests and type check pass.
