---
description: "Stop the host from resuming an abandoned macro child after its run stops, so a stopped or failed step cannot keep making model requests and spending tokens."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-08T23:17:24Z
updated: 2026-12-09T01:39:39Z
status: ready
reported-by: Andreas Hoffmann
---

# Guard a stopped run against a resumed abandoned child

## Goal

A macro child whose step became terminal through `stop` or a bound overrun is never resumed into further model requests after its run stops. When the host resumes such a session, the plugin interrupts it again, appends a `post_stop_resume` log line naming the session and the step, and leaves the run stopped. The observable outcome: a stopped run's abandoned children stop spending at the stop instead of continuing for minutes after the run recorded `stop`.

## Context

- `src/tick.ts` `applyControl`'s `stop` branch and `abandonDispatched` interrupt every record still `dispatched` and set it `abandoned`. In `reconcile`'s bound-overrun handling, only the retry branch (`if (record.retries < 1)`) interrupts the session before setting `pending`; the fail branch sets `failed` with no interrupt, and `failMissingReturn` sets `failed` with no interrupt. The incident's step reached attempt 2 and failed in that interrupt-free `reconcile` fail branch, so its session was never interrupted; `abandonDispatched` then skipped it because it was no longer `dispatched`, and the run stopped without ever guarding it.
- `src/index.ts`'s spawner exposes `create`, `prompt`, `interrupt`, `usage`, `state`, and `questionPending`. The host's session surface also carries `update` and `remove`, and the event stream carries a `SessionArchived` event, so the plugin can archive a session it abandoned.
- The host resumes a session that was busy at a server restart by injecting the synthetic message "The server restarted while you were working. Continue from where you left off without repeating completed work." The wiki page `wiki/concepts/macro-loop-run-ownership.md` records that behaviour as an unverified premise and the duplicate-dispatch collision it caused.
- Incident: run `run-20261207144653-ace7d2`, step `s8@t1.w1.r1`, attempt 2 session `ses_dae25b451ffeVCvdKXyx5TDQ5i`. The step was failed as a lost child at `2026-12-07T21:53:12Z` and the run stopped `on_error`. The session then received three synthetic restart notices at `2026-12-07T21:56:08Z`, `21:58:34Z`, and `22:27:36Z`, reported `resume_attempts: 3`, and went idle again at `22:31:44Z` with `idle_outcome: interrupted`. Its recorded usage was `tokens_input 83,008`, `tokens_output 8,811`, `tokens_cache_read 2,732,928`, so it kept spending after the stop.
- A stopped run is not ticked (`isActiveRun` returns false for `stopped`), so a run tick alone cannot carry this guard. The guard belongs to a session hook or a plugin-level sweep over the abandoned set.

## Approach

1. **Record the abandoned session.** Add `abandonedSessions?: string[]` to `RunState` in `src/state.ts` — optional, so a `state.json` written before the field loads unchanged, the shape `countedSessions` already uses — and record a session id at every site that makes a dispatched child terminal, so no branch is missed:

   | Site | Where | Interrupts today | Records the id |
   | --- | --- | --- | --- |
   | `stop` control verb | `applyControl`, the `if (verb === "stop")` loop over `dispatched` records | yes, before `abandoned` | yes |
   | Policy stop (`on_error`, `fail_fast`, `do_unmet`, `repeat_unmet`) | `abandonDispatched`, which skips every record not still `dispatched` | yes | yes |
   | Bound overrun, retry | `reconcile`, `if (record.retries < 1)` | yes, before `pending` | yes, then cleared on re-dispatch |
   | Bound overrun, fail | `reconcile`, the `record.status = "failed"` after that guard | no | yes — the incident's `s8@t1.w1.r1` attempt 2 session `ses_dae25b451ffeVCvdKXyx5TDQ5i` |
   | Lost return | `failMissingReturn` | no | yes |

   Clear an id when the step is re-dispatched, so a retry is not guarded.
2. **Archive the abandoned session.** At every site the terminal-site table's `Records the id` column marks — after the interrupt where one runs, and directly at the interrupt-free fail and lost-return sites — call `deps.spawner.archiveSession({ sessionID })`, and call `deps.spawner.removeSession({ sessionID })` when `archiveSession` rejects or is absent, so the host has no live session to resume. Declare both as optional methods on `ChildSpawner` in `src/deps.ts` (the `questionPending?` precedent, which keeps the `nullDeps` spawner literal in `src/cli.ts` type-valid), implement them in `src/index.ts` over `ctx.session.update({ sessionID, archived: true })` and `ctx.session.remove({ sessionID })`, and record each call in `FakeChild`. Keep the call best-effort: a failed archive never fails the stop.
3. **Re-interrupt a resumed session.** Register the `prompt` session hook in `setup` with `ctx.session.hook("prompt", …)` — the registration form the existing `experimental.idle` hook already uses — and from its handler, for a session in the abandoned set whose run is stopped and whose session reads busy through `deps.spawner.state`, call `interrupt` again and append `post_stop_resume` with the session, the step, and the measured tokens. The `prompt` hook fires for a prompt delivered to a session, so it is where the host's restart notice reaches the plugin; whether the host delivers that notice through this hook is the unverified premise Context bullet 3 records. Timing is fixed by the surface: a hook observes the request it fires for and cannot block it, so the resumed turn is admitted and the interrupt cancels it at that turn's opening. The archive in step 2 is therefore the guard that prevents the resume outright, and this handler bounds an unarchived host's spend to the opening of one resumed turn instead of the minutes the incident recorded.
4. **Test the seam.** Settle which double each test drives, here once: drive every run state with `tick(runDir, deps)` over `FakeChild` and `FakeClock` — the boot the ticker tests already use — so the run reaches `stopped` or the `reconcile` fail branch and `state.json` carries the abandoned session id; then call `plugin.setup(ctx as never)` with the setup fake `ctx`, extended with `get`, `list`, `interrupt`, and a capturing `hook`, to register the `prompt` hook, invoke it for the resumed session, and assert on `ctx.session.interrupt`. Items 1, 2, and 5 each follow that two-part shape: the tick drives the run to its state, and the setup fake delivers the resume and carries the interrupt assertion. The setup fake reports the abandoned session busy after the run stops, so the registered hook handler sees a busy session and issues one `interrupt` for that session and one `post_stop_resume` line; an idle session draws neither. `FakeChild` also carries the re-dispatch that clears the abandoned id and the recorded `archiveSession` and `removeSession` calls for items 3 and 6.

**Out of scope:** the host's own resume policy and the synthetic restart message, which the plugin does not control; the return-adoption path, which the archived cross-location task already owns.

## Acceptance

1. A test registers the guard by calling `plugin.setup(ctx as never)` with the setup fake `ctx` (Approach step 4), drives a run to `stop` with a dispatched child, then delivers the resume through the surface `setup` registered for it (Approach step 3) with the fake session reporting busy; it asserts the stop path's interrupt landed on `FakeChild.interrupted` for that session and the setup fake's `ctx.session.interrupt` received the guard's one call for that session, and the log carries exactly one `post_stop_resume` line naming the session.
2. A test drives a run to `stop`, leaves the fake session idle, and asserts no `post_stop_resume` line and no second interrupt.
3. A test asserts the abandoned session id is cleared when the step is re-dispatched, so the retry is not interrupted.
4. The README's restart and ownership passage states that an abandoned child is archived and re-interrupted, and `wiki/concepts/macro-loop-run-ownership.md` rewrites in place the `## Consequences for the harness` sentence "The plugin can stop itself from re-dispatching, but it cannot stop the host from resuming a busy session; that recovery belongs to OpenCode." to read "The plugin stops itself from re-dispatching, and it also interrupts an abandoned child the host resumes: a stop or bound overrun records the child as abandoned, and the plugin re-interrupts it and logs `post_stop_resume` when the host brings the session back. The host's decision to resume a busy session is still the unverified premise above and remains OpenCode's policy." — keeping the page's caveat that the host's resume behaviour is that unverified premise, with its `updated:` bumped and one `wiki/log.md` entry.
5. A test drives a step to a bound-overrun failure in the `reconcile` fail branch (attempt 2, no return past the bound), asserts the abandoned session id was recorded before the run stopped `on_error`, then makes the fake session report busy and asserts an `interrupt` for that session (step 2's table records the fail site as interrupt-free, so this is that session's first) and exactly one `post_stop_resume` line naming the session and the step.
6. A test drives a run to `stop` with a dispatched child through `tick(runDir, deps)` and asserts the fake spawner recorded `archiveSession` for that session; with a fake whose `archiveSession` rejects, it asserts the same tick records `removeSession` for that session. A run driven to a bound-overrun failure in the `reconcile` fail branch (attempt 2, no return past the bound), which interrupts nothing, records `archiveSession` for its abandoned session.
