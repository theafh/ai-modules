---
description: "Stop the host from resuming an abandoned macro child after its run stops, so a stopped or failed step cannot keep making model requests and spending tokens."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-08T23:17:24Z
updated: 2026-12-08T23:17:24Z
status: open
reported-by: Andreas Hoffmann
---

# Guard a stopped run against a resumed abandoned child

## Goal

A macro child whose step became terminal through `stop` or a bound overrun is never resumed into further model requests after its run stops. When the host resumes such a session, the plugin interrupts it again, appends a `post_stop_resume` log line naming the session and the step, and leaves the run stopped. The observable outcome: a stopped run's abandoned children stop spending at the stop instead of continuing for minutes after the run recorded `stop`.

## Context

- `src/tick.ts` `applyControl`'s `stop` branch interrupts every dispatched child and sets it `abandoned`; the bound-overrun branch in `reconcile` interrupts the session before it retries or fails the record. Both call `deps.spawner.interrupt`.
- `src/index.ts`'s spawner exposes `create`, `prompt`, `interrupt`, `usage`, `state`, and `questionPending`. The host's session surface also carries `update` and `remove`, and the event stream carries a `SessionArchived` event, so the plugin can archive a session it abandoned.
- The host resumes a session that was busy at a server restart by injecting the synthetic message "The server restarted while you were working. Continue from where you left off without repeating completed work." The wiki page `wiki/concepts/macro-loop-run-ownership.md` records that behaviour as an unverified premise and the duplicate-dispatch collision it caused.
- Incident: run `run-20261207144653-ace7d2`, step `s8@t1.w1.r1`, attempt 2 session `ses_dae25b451ffeVCvdKXyx5TDQ5i`. The step was failed as a lost child at `2026-12-07T21:53:12Z` and the run stopped `on_error`. The session then received three synthetic restart notices at `2026-12-07T21:56:08Z`, `21:58:34Z`, and `22:27:36Z`, reported `resume_attempts: 3`, and went idle again at `22:31:44Z` with `idle_outcome: interrupted`. Its recorded usage was `tokens_input 83,008`, `tokens_output 8,811`, `tokens_cache_read 2,732,928`, so it kept spending after the stop.
- A stopped run is not ticked (`isActiveRun` returns false for `stopped`), so a run tick alone cannot carry this guard. The guard belongs to a session hook or a plugin-level sweep over the abandoned set.

## Approach

1. **Record the abandoned session.** Add `abandonedSessions` to `RunState`, or a small per-run file under the run directory, and add a session id when the stop branch abandons a record or the bound branch interrupts a lost child. Clear an id when the step is re-dispatched, so a retry is not guarded.
2. **Archive the abandoned session.** After the interrupt, call the host's archive path (`ctx.session.update` with the archived flag, and `ctx.session.remove` when update is unavailable) so the host has no live session to resume. Keep the call best-effort: a failed archive never fails the stop.
3. **Re-interrupt a resumed session.** Register a session hook or a small sweep in `setup` that, for a session in the abandoned set whose step is terminal or whose run is stopped, calls `interrupt` again and appends `post_stop_resume` with the session, the step, and the measured tokens. When the archive path is unavailable, this handler is the only guard.
4. **Test the seam.** Extend `FakeChild` to report a session busy after the run stops, and assert one second interrupt plus one `post_stop_resume` line; assert a child that stays idle is not re-interrupted.

**Out of scope:** the host's own resume policy and the synthetic restart message, which the plugin does not control; the return-adoption path, which the archived cross-location task already owns.

## Acceptance

1. A test drives a run to `stop` with a dispatched child, then makes the fake session report busy again; it asserts the spawner received a second `interrupt` for that session and the log carries exactly one `post_stop_resume` line naming the session.
2. A test drives a run to `stop`, leaves the fake session idle, and asserts no `post_stop_resume` line and no second interrupt.
3. A test asserts the abandoned session id is cleared when the step is re-dispatched, so the retry is not interrupted.
4. The README's restart and ownership passage states that an abandoned child is archived and re-interrupted, and `wiki/concepts/macro-loop-run-ownership.md` records the guard beside the existing resume premise, with its `updated:` bumped and one `wiki/log.md` entry.
