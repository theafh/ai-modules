---
title: Macro-loop run ownership and restart
created: 2026-12-07
updated: 2026-12-29
type: concept
tags: [opencode, plugin]
confidence: medium
---

# Macro-loop run ownership and restart

A macro run is a directory of state on disk, not a live object, so "who ticks
this run" is a separate question from "does this run exist". The ticker answers
it with process ownership: a run is ticked only by the server process that
started, resumed, or re-adopted it. `setup` re-adopts a stranded `running` run in
supervise-only mode, so a recorded return is processed on the next tick while no
child the run already carried when it was claimed is ever failed or re-dispatched.
The guard is scoped to those pre-claim children because they are the ones the host
may have resumed: a child this instance dispatches after the claim reconciles
normally, so its lost return and its bound still fail it.

## The tickable set is process-local

[`index.ts`](../../harness-plugins/opencode_v2/macro-loop/src/index.ts)
builds the 30-second ticker over `tickableRuns(service)`, and that function
returns exactly `service.runDirs()`. The service's
[`runDirs()`](../../harness-plugins/opencode_v2/macro-loop/src/service.ts) is the
set of run directories this process added through `run`, `resume`, or a
supervise-only re-adoption, pruned to the ones whose state is still active. A
stopped run is not active: `isActiveRun` returns true only for `running`,
`paused`, and `awaiting_operator`, so the stop tick is the last one a stopped run
receives. Its pending records stay pending, which is what keeps its cursor for a
later `resume`. Disk discovery is deliberately not part of the ticker's list:
`activeRunsIn(root)` serves `findReturnTarget` (a lane child resolving its own
step), `isActiveRun(state)` is the registry's disk discovery
(`discoverRepoRuns`), and `adoptStrandedRuns` reads the registry entries whose
run directories sit under the instance's run roots.

`setup` registers the interval and, before the first tick, re-adopts each
stranded `running` run under its run roots in supervise-only mode. A fresh
heartbeat means another instance owns the run, so it is skipped; a paused or
awaiting-operator run keeps its explicit-resume path. Two plugin instances in one
host process are kept apart by an exclusive per-run lease in the run directory,
and a lease left by a dead holder or one whose timestamp has not advanced for the
two-minute stale window is taken over.

## Why auto-adoption was removed

Before this rule, the ticker listed `activeRuns(repo)` from disk, and `setup`
ran one tick immediately. A server restarted after a crash therefore adopted
every active run and reached `schedule` → `dispatch`, which creates a new agent
session and prompts it. That collided with two facts about the harness:

- OpenCode resumes a session that was busy at the previous shutdown by injecting
  a synthetic "The server restarted while you were working. Continue from where
  you left off" message. A macro child left `dispatched` at the crash is such a
  session, so the host continues it on its own.
- The run state still records that child as the step's live attempt. A boot tick
  that decides the child is lost dispatches a second child for the same step, so
  the resumed child and the new child run the step twice.

That resume mechanism is a verification gap rather than an established fact: the
only evidence in the repository is the incident below, where the resumed
children's turns made model requests on several launches, and neither provider
documentation nor the OpenCode source has been checked for it. It is load-bearing
here, because a boot tick's duplicate dispatch collides only if the host resumes
the child, so this claim caps the page's `confidence` at `medium`.

The observed failure: several macro child sessions and their subagent children
were busy when the server died, the host resumed them on each of several
launches, and the boot stalled while those resumed turns made model requests.
The run state alone cannot tell a live child from an orphan, because the child is
a top-level session the plugin does not own across processes.

Supervised boot adoption now returns under the guard rather than restoring the
old tick: the re-adopted tick accepts a recorded return and advances a settled
step, but never fails or re-dispatches a child the run carried when it was
claimed, so the duplicate dispatch this section records cannot recur. The claim
instant is what scopes the guard: a child dispatched after it is this instance's
own child, so its lost return and its bound still fail it. A `command` record is
never a host-resumable child, so the supervise-only guard does not hold it: a
stranded `dispatched` command record is failed as `command interrupted` even
when the run was adopted in supervise-only mode, and `supervision.settle` then
clears the mode because no step remains `dispatched`.

## Surviving host location eviction

The host evicts an idle **location** (one workspace directory's cached services)
while the run directories on disk stay intact. `setup` is the location's plugin
instance, so eviction runs the instance's cleanup: it calls `clearInterval` on the
30-second ticker and `supervision.releaseAll()`. The run still exists, but no
ticker visits it, so its heartbeat freezes and the bar reports it `stalled` even
while the machine is busy in other locations. This is not a sleep or a crash; the
run is orphaned, not lost.

Before 2026-12-08 the ticker listed `activeRuns(repo)` from disk and ran one
immediate boot tick, so a booting location resumed the runs in its repo. Commit
`cf6566ae` ("tick only the runs this process owns") removed both to stop a
restart from re-dispatching a crashed run's children, and left only the
supervise-only adoption in `setup`. That is safe but too narrow: a run whose
owner location was evicted waits for its *own* location to boot again, which can
be hours. Observed in `run-20261211225824-60859c`: the owning `ai-modules`
location was evicted at 00:56:47, the recorded review return sat unread until
07:43:42, and the worktree location only picked it up when it booted at 07:43:12.

The fix keeps the supervise-only guard and widens adoption instead. On every
interval cycle, `index.ts` calls `adoptStrandedRuns` with `allRepos: true`, so any
booted location adopts a stranded `running` run from any repository once its
heartbeat is older than the stale window and its lease is free. The `setup` pass
stays scoped to the location's own run roots, so a test or a fresh boot does not
touch unrelated repositories; the interval pass is global. Adoption is
supervise-only, so a carried child is never re-dispatched, and the per-run lease
keeps exactly one location ticking it. An unreadable state entry is skipped, so
one bad registry entry never throws out of the ticker.

The effect: a run whose owner location is evicted is taken over by whatever
location is still booted (the desktop app's current workspace, or an automation's
hourly boot) within one stale window, instead of waiting for its own location.

## Resume is the adoption verb

[`service.resume`](../../harness-plugins/opencode_v2/macro-loop/src/service.ts)
accepts a `running` run as well as a `paused`, `stopped`, or `failed` one. `setup` already
supervises a stranded run while `macro resume` clears that mode as the operator's
explicit takeover: the run stays tracked, the supervise-only flag clears, and the
tick runs normally, so the next tick may fail a lost child or dispatch fresh
work. For a running run this process does not track, resume adds the run
directory to the owned set and ticks it once. For a running run it already tracks
that is not supervise-only, it refuses with `run is running`. That refusal is the
one signal that separates "no live owner, resume it" from "owned but wedged,
reload first": when a tracked run is not advancing, an unfinished host call has
wedged the ticker, so reload the plugin and then resume. A reload is never the
first step for a run with no live owner, because `resume` alone adopts it. The
paused, stopped, and failed paths keep their control-file transition. A stopped
or failed run with no parked record keeps its cursor-preserving semantics and
continues from its cursor, while a stopped run whose record is still parked resumes into
`awaiting_operator` for the answer: the stop leaves that record `parked`, and
the parked adoption clears `preParkStatus` and leaves the run waiting so the
answer's later restore lands `running` instead of the `paused` the park
recorded. A stopped resume applies a pending spec edit before
`resumeStopped` re-exits the repeat that stopped the run, so a widened cap
re-opens the rounds instead of the resume exiting them; that early reload is safe
because a stop leaves no dispatched record in flight. Because the run is owned
from then on, the interval ticker keeps it in `service.runDirs()` and continues
it.

An `awaiting_operator` run is the fourth accepted state, and only when one of its
parked records carries a fresh answer: `answer` writes the answer and never
ticks, so a parked run whose owner died would otherwise hold an answer no tick
reads. `resume` looks for a fresh answer on any parked record, not only the first
one the refusal names, because `answer` accepts a question for any of them. An
answer is fresh when its `at` is not before the current question's `created`, the
same condition `consumeAnswers` applies; the record's `answered` flag is not the
test, because a re-park resets it while the consumed answer file stays on disk.
When a fresh answer exists, resume clears the recorded pre-park status so the tick
restores `running` rather than the `paused` the park interrupted, adds the run
directory to the owned set, and ticks it once, so that same tick consumes the
answer and re-dispatches the answered step with the answer in its brief; the
answer reaches every retry of the answered attempt until it settles, and the
brief states that the answer settles the question and forbids re-asking it. A run
whose other records stay parked stays `awaiting_operator`, because
`consumeAnswers` returns before its restore step while any record is still
parked. With no fresh answer, the `use 'macro answer'` refusal stands.

A run left behind by a dead server is still visible: `macro status` reads its
state, and [`macro registry`](macro-loop-run-registry.md) reports it as
`stalled` once its heartbeat passes the two-minute stale window, because no
process is publishing new ticks for it. Visibility and control stay separate from
execution. A stalled entry whose status is `running` or `paused` prints the
recovery recipe: resume first, and reload the plugin only when `resume` refuses
with `run is running` because this process owns the run and a tick is wedged. A
stalled parked entry with a readable open question prints the answer-then-resume
recipe instead — `macro answer` for its open question, then `macro resume` to
adopt the run — because the answer alone does not advance a run no process owns;
when no open question is readable, the hint drops the `macro answer` clause and
keeps the `macro resume` step alone.

A live run with a stuck dispatched step is the case `macro resume` cannot reach,
because `resume` refuses a tracked running run, so its hint is step-scoped
instead: the entry's published `dispatchedSteps` list names any record with
`dispatchedAt !== null` and `elapsedMs > boundMs`, and `recoveryHintOf` prints
the `macro requeue <run> <step>` recipe (worded as `macro_requeue` on the tool
surface) naming that record's own id rather than the display `currentStep`,
which a parallel-lane run may point at a sibling or pending step. Requeue resets
only that record to `pending`, interrupting only its child, while a fresh
dispatch still within its bound carries no hint; a legacy entry with no
`dispatchedSteps` list and no recorded `currentStep.status` falls back to
run-level wording with no step id when its `currentStep` reads stale, while an
entry whose `currentStep` publishes a parked or returned status carries no such
fallback.

`requeue` widened beyond a stuck dispatched record to retry a `failed`,
`abandoned`, or `parked` one through the same step-scoped control. On a
`stopped` or `failed` run it adopts the run as `resume` does, tracks the run
directory, and ticks it so the control is consumed on the requeue's own tick,
clearing `stopReason` and `stopDimension` and resetting only the named record;
an untracked `paused` or `awaiting_operator` run is adopted and ticked the same
way, while a tracked one's ticker consumes the control. A `paused` run's pause
clears the way `resume` clears it, resetting `consumed` and `budgetOrigin` for a
budget pause, so the next tick re-dispatches when the budget allows or re-pauses
at the budget gate when it still excludes. A parked record requeue removes its
question and answer files and clears `answered`, leaving sibling parked records
parked, and restores the recorded `preParkStatus` only when no parked record
remains, clearing a stale stop reason when the restored status is `running`. A
step-targeted `stop` narrows the stop to one dispatched record and keeps the run
`running`, while a `budget` control tops up `Budget` fields on the next tick
without changing `paramValues` or `childAgent`, adopting and ticking an untracked
paused run so the control is consumed, and `answer` validates an explicit answer
against the stored question's `options` while `default` stays a suggestion only.

## Consequences for the harness

The plugin stops itself from re-dispatching, and it also interrupts an abandoned
child the host resumes: a stop or bound overrun records the child it abandons,
and the plugin re-interrupts it and logs `post_stop_resume` when the host brings
the session back. The host's decision to resume a busy session is still the
unverified premise above and remains OpenCode's policy. The archive is the guard
that prevents a resume outright, and the re-interrupt bounds a host that resumes
anyway. The ownership rule and its supervised boot adoption remove the plugin's
half of the collision (the duplicate dispatch): the re-adopted tick records the
resumed child's return and never creates a second child, while `macro resume`
remains the operator's explicit takeover. The host's half is not a contract this
page can cite:
[OpenCode plugin loading](opencode-plugin-loading.md) records only that `setup`
runs at every server start, and what the harness does with a busy session across
that boundary is the unverified premise above.

## Related concepts

- [Macro-loop cross-repository run registry](macro-loop-run-registry.md): the heartbeat whose staleness marks a run with no live owner.
- [git_auto_review run identity and resume](git-auto-review-run-identity-and-resume.md): the analogous resume question one layer down, where a run's relay directory and `state.json` carry the position a `resume` reads.
- [Macro-loop step bounds and retry budget](macro-loop-bounds-and-retry-budget.md): how a lost child is retried once the run is owned and ticked again.
- [OpenCode plugin loading](opencode-plugin-loading.md): when `setup` runs at each server start.

## Derived from

- `harness-plugins/opencode_v2/macro-loop/src/index.ts`: `tickableRuns`, `activeRuns`, `adoptStrandedRuns`, and the `setup` ticker wiring.
- `harness-plugins/opencode_v2/macro-loop/src/supervision.ts`: the per-run lease, the claim instant that scopes the guard, and the supervise-only settle rule.
- `harness-plugins/opencode_v2/macro-loop/src/service.ts`: `runDirs`, `adoptSupervised`, and the `resume` adoption and takeover paths.
- `harness-plugins/opencode_v2/macro-loop/src/registry.ts`: `recoveryHintOf` and `livenessOf`, the stalled entry's resume-first recipe and the stale dispatched step's step-scoped requeue hint.
- `harness-plugins/opencode_v2/macro-loop/src/tick.ts`: `schedule` and `dispatch`, the paths a boot tick would have reached; `applyControl`, `abandonDispatched`, `reconcile`, and `failMissingReturn`, the sites that record and archive an abandoned child.
- `harness-plugins/opencode_v2/macro-loop/src/abandoned.ts`: the abandoned-set scan and the `prompt` hook's re-interrupt guard.
- `harness-plugins/opencode_v2/macro-loop/README.md`: the shipped restart and ownership passage.
