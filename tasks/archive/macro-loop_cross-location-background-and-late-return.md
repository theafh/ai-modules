---
description: "Keep a macro step waiting while its child runs background work in another location, and adopt its late return before the retry discards it."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-07T17:52:56Z
updated: 2026-12-08T15:09:30Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: true
---

# Carry a macro child's background work across locations and adopt its late return

## Goal

A dispatched macro child that still has background work running in another plugin location holds its step past the 60-second lost-return grace, and a return that lands after a false `return_missing` failure settles the step instead of being moved aside by the retry. The motivating case: a lane-worktree child ran the repository gate as a background shell, went idle at its own turn boundary, was failed as a lost return, then wrote a valid return about half a minute later; the retry had already been scheduled, and the next dispatch renamed that return aside, spending a second attempt to reproduce work the first attempt had finished.

## Context

- `src/index.ts` registers the `experimental.idle` hook in `setup` and keeps its report in `const background = new Set<string>()`; the spawner's `state()` reports `background.has(sessionID) || live === true`. That set is closure state of one plugin instance.
- `@opencode/plugin`'s `Context` carries one `location`, and the host runs `setup` once per location. A lane child is created in its lane worktree because `spawner.create` passes the instance's `repo`. The run's ticker lives in the main checkout: `tickableRuns` collects `activeRuns(repo)` for the instance's own run root plus the service's run dirs, so the lane instance never ticks the run. The lane instance's hook records the background set where the ticking instance cannot read it.
- The fallback in `src/liveness.ts` is `hasLiveDescendant`, which walks child sessions. A background shell is not a session, so it finds nothing.
- `src/tick.ts` fails a dispatched record once the child is idle, no background flag is held, and `RETURN_GRACE_MS` has passed since both dispatch and idle, logging `return_missing`.
- The retry path never reads that return: `reconcile` reads a return only for a `dispatched` record, and once the record is `pending` the next `dispatch` calls `moveMailboxAside` after `create`, renaming the canonical file to the `${step}.${attempts}.json` aside name and counting only its self-reported `tokens`.
- Prior art: the archived [child-liveness task](macro-loop_child-liveness.md) added the idle check and the session-tree fallback and left a missed idle event across plugin downtime to the grace period; the location boundary is the same gap it did not cover. The [wiki page](../../wiki/concepts/macro-loop-bounds-and-retry-budget.md) records that gap's sibling in its liveness paragraph: the hook's record spans one plugin lifetime, so a background child whose idle event was missed across plugin downtime is failed at the grace period. The README's liveness paragraph says the session tree covers "a child created in another worktree", which holds for subagents and not for shells.
- Evidence: run `run-20261207144653-ace7d2`, step `s22@t1.w1.r1`. Attempt 1 session `ses_daedc942cffeh37xivKmPcrLDn` sat in `lanes/s15-t1-s16-w1`; `return_missing` logged at 16:04:55Z, attempt 2 dispatched at 16:05:55Z, and the first attempt's valid return was renamed to the aside file at that dispatch. Attempt 2 returned at 16:12:55Z with 5,244,506 measured tokens.

## Approach

1. **Carry background work across locations.** Move the marker logic into a small module (for example `src/background.ts`) with pure functions for the marker path, write, clear, and read, and have `setup`'s idle hook call it. On an idle event with a non-empty `background` list, write a marker under the run directory keyed by the child session id; on the next idle event for that session with an empty list, remove it. Resolve the run directory by scanning the run roots behind `runRootsFor(repo)` for a step record carrying that session id, so a lane instance finds the main checkout's run. The hook writes only its own marker file, never `state.json`, because the tick owns the whole-document write. In the ticking instance's `state()`, resolve the run directory the same way, read the marker, and OR it into `background`; factor that background decision into an exported helper that takes the hook set, the live-descendant result, and the marker read, so it tests without a host. Clear the marker on dispatch so a new attempt starts clean.
2. **Keep a stale marker from stalling the run.** Write the marker with the OpenCode server's pid and process start time, and have the reader ignore a marker whose pid and start time do not match the current process. A marker left by a previous server process then cannot hold a step to its bound, which would otherwise turn this fix into the hours-long stall the grace period was added to remove.
3. **Adopt a late return before re-dispatching.** In `dispatch`, before `create`, read the canonical mailbox and, when it is a valid return for `record.id` and the record's current `sessionID`, clear `settledActionApplied` and `background` as a fresh dispatch does, then accept it through `acceptReturn` and return without spawning. Keep `moveMailboxAside` for a mailbox whose session belongs to an earlier attempt, so a genuinely stale file is still counted and set aside.
4. **Test both paths.** Add a `test/fake.ts` seam for the background marker and for a mailbox return that exists before the retry, then cover the acceptance cases below.
5. **Update the two prose claims.** Rewrite the wiki page's liveness paragraph as the canonical account, naming the location boundary, the marker that carries background work across it, and the session-tree fallback for subagents, and rewrite the README's liveness paragraph to state those same three facts as one self-contained passage, because the README ships to an installed plugin cache without the wiki.

**Out of scope:** the rendered brief's `macro_return` route wording, a one-line polish that the child already worked around through the Code Mode `search` and `execute` route and that did not cause this incident; the second `return_missing` in the same run, where the completion for a `Dry run round 1` follow-up arrived under the child session's original `placeholder` title, so the child read the finished follow-up as still pending while the session tree correctly found no live descendant — the misleading completion label belongs to the OpenCode harness, and the plugin-side recovery is owned by the [nudge task](../macro-loop_nudge-idle-child-before-lost-return.md); changing the tick interval or the grace period; a cross-process marker protocol beyond the run's own directory.

## Acceptance

1. A test drives the marker module and the exported background decision: a non-empty background list writes the marker for the session, the decision reports `background: true` from the marker with an empty hook set and no live descendant, and the next empty list removes the marker so the decision reports `false` with `backgroundObserved: true`.
2. A test writes a marker carrying a different pid and process start time and asserts the background decision ignores it and reports no background work.
3. A test writes the real marker file for the dispatched session under the run directory, has the tick's `stateOf` seam return `background` from the exported decision reading that marker with an empty hook set and no live descendant, advances past the grace, and asserts the record stays `dispatched` with `background` `true`; removing the marker file and ticking again asserts `log.jsonl` carries a `return_missing` event for the step. The seam derives its value from the exported decision and the marker on disk, so a hand-set `background: true` does not satisfy the item.
4. A test dispatches a `retry(1)` step, fails attempt 1 through `return_missing`, writes a valid return from attempt 1's session to the canonical mailbox, advances past the retry backoff, ticks, and asserts the record settles from that return to `done`, no second child is created, and `log.jsonl` carries no attempt-2 `dispatch` line. It further asserts the adopted step fully settles: `log.jsonl` carries the step's `done` event after the adoption tick, and `state.consumed.consecutive_errors` reads `0`.
5. A test leaves a canonical mailbox from a different session before a retry and asserts the dispatch still moves it aside and the record does not settle from it.
6. The existing `liveness`, `state-machine`, `token-accounting`, and `resume` tests pass, and the package's `bun test` and `tsc --noEmit` pass.
7. The wiki page's liveness paragraph (the plugin-lifetime paragraph) and the README's liveness paragraph each state the location boundary, the marker that carries background work across locations, and the session-tree fallback for subagents; the README keeps no claim that the session tree alone covers a shell in another worktree.

8. A test in `test/ticker.test.ts` boots a run under a repo, dispatches a step, adds a lane worktree, and drives `setup`'s idle hook with a non-empty background list from that lane-style directory: the marker lands under the main checkout's run directory for the dispatched session, and the ticking instance's background decision reads it and reports `background: true` with an empty hook set and no live descendant.
