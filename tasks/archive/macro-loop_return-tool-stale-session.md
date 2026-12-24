---
description: "Make macro_return session-scoped so a stale attempt cannot block or overwrite the current attempt's accepted return."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T07:56:56Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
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

1. In `src/tool.ts`, read the existing canonical return and compare its `session` with the calling session. Refuse with `already recorded` only when the file's session equals the calling session. When the file's session differs, the caller is the current dispatched attempt (`findReturnTarget` returns a target only for the current dispatched `sessionID`), so the file belongs to a stale attempt: move it to an unused aside path (`mailboxAsidePath`), count its self-reported tokens once through the same `countedSessions` rule `moveMailboxAside` and `adoptMisnamedReturn` use, and write the current session's return to the canonical path.
2. Guard the canonical write path against a stale session: the tool refuses a stale session, and its no-target fallback refusal states that no dispatched step belongs to the calling session and carries no mailbox path and no instruction to write a mailbox file; and every runtime message naming a step mailbox write path — the brief's file fallback in `RETURN_CONTRACT` (`src/prompt.ts`), `nudgeText`, and `boundWarningText` (`src/tick.ts`) — names a path inside `mailbox/` scoped to the child's session instead of the canonical `mailboxPath(runDir, ...)`, choosing a name outside `isRecordMailboxName`'s canonical and aside patterns so a stale session's file write lands at its own path and `validReturn` in `src/tick.ts` ignores it. The fold resolver prompt `foldResolverPrompt` is out of scope: `readResolverReturn` already validates `candidate.session` against `resolver.sessionID`. Because the brief now names a session-scoped path, update the late-return check in `dispatch` (`const lateReturn = record.lostReturn === true ? readReturn(runDir, record) : null`) to adopt the session-scoped file through `adoptMisnamedReturn` before `moveMailboxAside`, so a late file-fallback return still settles the step on the retry tick instead of re-dispatching. Update the tests that assumed the canonical path: `test/state-machine.test.ts` "the child can answer the nudge with a valid return and settle without a re-dispatch" asserts the session-scoped nudge path, "dispatches a fresh session per step with a complete brief" asserts the session-scoped brief path rather than `join(runDir, "mailbox", "s1.json")`, "moves a canonical mailbox from another session aside before the retry" seeds `mailboxPath(runDir, "s1")` directly instead of the brief-parsed `dispatch.mailboxPath`, and `test/tool.test.ts` expects the new fallback wording and the session-scoped path rather than `record.returnPath`.
3. Keep the `validReturn` session check in `src/tick.ts` as the read-side guard; verify the two sides agree on session identity.
4. Update the README return contract and mailbox notes to state the session scope.

## Acceptance

- A test writes a canonical mailbox for session A and calls `macro_return` from a stale session B that has no dispatched step; the call is refused and the canonical file content is unchanged.
- A test accepts a return from the current session, then writes the file path that a stale attempt's brief named for its file fallback; the canonical mailbox file keeps the current attempt's content, the stale write lands at the session-scoped path, and `validReturn` ignores it.
- A test triggers the nudge and the bound warning for a dispatched step and asserts each prompt names the session-scoped mailbox path and not the canonical `mailboxPath(runDir, record.id)`.
- A test writes a file-fallback return at the session-scoped path a lost attempt's brief named, then runs the retry dispatch; the late return is adopted and the step settles without a second dispatch.
- A test calls `macro_return` from a session with no dispatched step; the response is a refusal that gives no instruction to write a mailbox file and names no mailbox file path to write.
- A test seeds a canonical mailbox written by a stale session B for step `s1` while `s1` is dispatched to current session A, then calls `macro_return` from A; A's return is written at the canonical path, the stale file is moved aside, and B's self-reported tokens are counted once.
- Existing adoption and state-machine tests pass, and the package tests and type check pass.
