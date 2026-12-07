---
description: "Adopt a macro mailbox return written to the wrong filename by matching its step and session fields, and validate the canonical return's identity before accepting it."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-05T09:34:52Z
updated: 2026-12-07T02:23:40Z
status: implemented
implemented-by: Andreas Hoffmann
design-extended: false
reported-by: Andreas Hoffmann
---

# Adopt a misnamed macro mailbox return by its content

## Goal

When a child writes a valid return to a misnamed file in the run's `mailbox/` directory, the runtime finds it by its `step` and `session` fields, moves it to the canonical `returnPath`, and advances the step on the next tick. A return whose step or session does not match the dispatched record is ignored, and `readReturn` validates step, session, status, and summary so a malformed canonical file reads as no return rather than as a usable one. A run whose child made a filename mistake recovers without operator repair and without waiting for the step bound.

## Context

`src/tick.ts`'s `readReturn` reads only `mailboxPath(runDir, record.id)` and validates only `value.session`. `src/state.ts`'s `mailboxPath` and `mailboxAsidePath` define the canonical and aside names. A child that wrote `s5@w12r1.json` instead of `s5@w12.r1.json` produced valid content naming the right step and session, but the runtime never read it; the operator copied it to the canonical name and the runtime consumed it within one tick. The content already carries the identity the runtime needs, so the filename need not be the sole key.

The mailbox contract is [the core runtime](archive/macro-loop_core-runtime.md)'s. The [concurrent-session-pool task](archive/macro-loop_concurrent-session-pool.md) established that each instance's mailbox path is unique, and the [token-accounting task](archive/macro-loop_token-accounting.md) established that an aside file may still contribute its self-reported tokens when the session's measured usage was never read. Adoption must not disturb those rules: it moves one file per dispatched record, matches the current attempt's session, and leaves aside files alone.

The sibling tasks are [the return-tool task](macro-loop_return-tool.md) and [the child-liveness task](archive/macro-loop_child-liveness.md). This task shares `src/tick.ts` and `test/fake.ts` with the liveness task; re-read both files before editing and keep each task's edit to its own region. The liveness task runs its check only after this task's adoption scan finds nothing, so this task ships first.

## Approach

1. **Factor the acceptance path.** In `src/tick.ts`, move the block that currently runs when `readReturn` returns a value into an `acceptReturn(state, runDir, record, instance, returned, now, deps)` helper. Both a canonical read and an adopted file call it, so token counting, the `return` log line, pick validation, and the `returned` status have one implementation.
2. **Scan for a content match.** Add `adoptMisnamedReturn(state, runDir, record, now)`. The helper takes `state` because the rejected-canonical-file branch below counts tokens through `countAttempt(state, sessionID, tokens)`, and its call site is `reconcile(state, runDir, now, deps)`, which already holds `state` and passes it to `acceptReturn` in step 1. List `mailbox/*.json`, treating a missing `mailbox/` directory as no candidates: wrap the listing in `try/catch` and return null, the way `consumeAnswers` guards `readdirSync(join(runDir, "inbox"))`. Skip the canonical path and the `${record.id}.<n>.json` aside names, parse each file with the tolerant `readJson`, and accept the first that `validReturn` (step 3) accepts. Rename that file to `record.returnPath` with `renameSync` in the same directory, append a `return_adopted` log line carrying `step`, `session`, and the source basename, and return the parsed value. If the canonical path appears between the scan and the rename, let a canonical file `readReturn` accepts take precedence and read it instead. When a canonical file exists and `readReturn` rejects it, adopt the matched misnamed file anyway. When that rejected file's `session` differs from `record.sessionID` (a prior attempt), count its self-reported tokens with `selfReported` and `countAttempt` before `renameSync` replaces it, the way `moveMailboxAside` counts a prior attempt. When the rejected file carries `record.sessionID`, skip that count, so the adopted return's own `countAttempt(state, record.sessionID, tokens)` still records the session's tokens. If no file matches, return null.
3. **Tighten validation.** Extract the identity check into `validReturn(value, record)`, returning the value when `value.step === record.id`, `value.session === record.sessionID`, `value.status` is `"ok"` or `"failed"`, and `value.summary` is a string, and null otherwise. `readReturn` returns `validReturn(readJson(mailboxPath(runDir, record.id)), record)`, so a malformed canonical file reads as no return. The adoption scan calls the same `validReturn` on each candidate, so one file's content settles the record the same way whether it sits at the canonical name or a misnamed one, and a misnamed file that fails the check is skipped rather than adopted. This keeps a canonical file for another step or attempt from settling the record. The liveness task turns a persistently invalid canonical file into a `return_missing` failure after its grace period, so this task only needs to refuse the bad read.
4. **Preserve aside accounting.** Do not adopt or delete `${record.id}.<n>.json` files. They carry prior attempts' self-reported tokens, and `moveMailboxAside` already handles them on the next dispatch.
5. **Test the adoption and the rejection.** Extend `test/fake.ts` with a `replyPath(context)` seam that defaults to `context.mailboxPath`, so a test can write the return to a deliberately misnamed path without changing existing replies. Add tests for a misnamed matching return, a misnamed return from a different session, a canonical return whose `step` does not match, a canonical return whose `status` is outside `"ok"`/`"failed"`, canonical returns with a missing `summary` and with a non-string `summary`, and an unparseable canonical file.

**Out of scope:** the `macro_return` tool, which the return-tool task owns; the idle-child liveness check, which the child-liveness task owns; scanning outside the run's `mailbox/` directory; changing the canonical filename format.

## Acceptance

1. A test in `test/state-machine.test.ts` drives a dispatch whose fake child writes a valid return to a misnamed file in `mailbox/`, ticks, and asserts the record reaches `done`, the canonical file exists, and `log.jsonl` carries a `return_adopted` line naming the source basename.
2. A test writes a valid misnamed return whose `session` belongs to a different child and asserts the record stays `dispatched` and the canonical file is not created.
3. A test writes the canonical file for the dispatched record but sets its `step` field to another step id and asserts the record stays `dispatched`.
4. A test writes an unparseable canonical return and asserts the record stays `dispatched` rather than being accepted or crashed on.
5. A test writes an aside file for a prior attempt and asserts adoption leaves it in place and does not settle the current record from it.
6. The existing `test/state-machine.test.ts` case that ignores a mailbox return from another session still passes, and `test/token-accounting.test.ts` still passes.
7. A test drives a dispatch whose fake child writes no return at all and ticks while `mailbox/` does not exist, and asserts the tick completes without throwing and the record stays `dispatched`.
8. A test writes the canonical return for the dispatched record with `status` set to a value outside `"ok"` and `"failed"` (for example `"weird"`) and asserts the record stays `dispatched`.
9. A test writes the canonical return for the dispatched record with `summary` omitted, and a second with `summary` set to a non-string, and asserts the record stays `dispatched` in both cases.
10. A test writes a valid misnamed return whose `session` matches the dispatched record and whose `step` names another step, and asserts the record stays `dispatched` and the canonical file is not created.
11. A test writes a canonical return that `readReturn` rejects, whose `session` belongs to an interrupted prior attempt, beside a valid misnamed return for the dispatched record, and asserts the record reaches `done`, the canonical file holds the adopted return, and `state.spentTokens` includes the rejected canonical file's self-reported `tokens`.
12. A test writes a valid misnamed return for the dispatched record with `status` set to `"weird"` and asserts the record stays `dispatched` and the canonical file is not created, matching the canonical-file outcome of item 8.
13. A test writes a canonical return for the dispatched record whose `session` matches and whose `status` is outside `"ok"`/`"failed"`, self-reporting a `tokens` value, beside a valid misnamed return for the dispatched record that self-reports a different `tokens` value, and asserts the record reaches `done`, the canonical file holds the adopted return, and `state.spentTokens` includes the adopted return's self-reported `tokens`.
