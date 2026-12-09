---
title: Macro-loop run ownership and restart
created: 2026-12-07
updated: 2026-12-09
type: concept
tags: [opencode, plugin]
confidence: medium
---

# Macro-loop run ownership and restart

A macro run is a directory of state on disk, not a live object, so "who ticks
this run" is a separate question from "does this run exist". The ticker answers
it with process ownership: only the server process that started or resumed a run
visits it, and a run discovered after a restart waits for an explicit
`macro resume` instead of being adopted on boot.

## The tickable set is process-local

[`index.ts`](../../harness-plugins/opencode_v2/macro-loop/src/index.ts)
builds the 30-second ticker over `tickableRuns(service)`, and that function
returns exactly `service.runDirs()`. The service's
[`runDirs()`](../../harness-plugins/opencode_v2/macro-loop/src/service.ts) is the
set of run directories this process added through `run` or `resume`, pruned to
the ones whose state is still active. A stopped run is not active: `isActiveRun`
returns true only for `running`, `paused`, and `awaiting_operator`, so the stop
tick is the last one a stopped run receives. Its pending records stay pending,
which is what keeps its cursor for a later `resume`. Disk discovery is
deliberately not part of the ticker's list: `activeRunsIn(root)` serves
`findReturnTarget` (a lane child resolving its own step), and `isActiveRun(state)`
is the registry's disk discovery (`discoverRepoRuns`), never the ticker's list.

`setup` registers the interval but does not tick once on the way out, so a fresh
server process has an empty owned set and dispatches nothing at boot.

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

## Resume is the adoption verb

[`service.resume`](../../harness-plugins/opencode_v2/macro-loop/src/service.ts)
now accepts a `running` run as well as a `paused` or `stopped` one. For a running
run this process does not already track, it adds the run directory to the owned
set and ticks it once; for a running run it already tracks it refuses with
`run is running`. The paused and stopped paths keep their control-file
transition and their cursor-preserving semantics. A stopped resume applies a
pending spec edit before `resumeStopped` re-exits the repeat that stopped the
run, so a widened cap re-opens the rounds instead of the resume exiting them;
that early reload is safe because a stop already abandoned every dispatched
child. Because the run is owned from then on, the interval ticker keeps it in
`service.runDirs()` and continues it.

A run left behind by a dead server is still visible: `macro status` reads its
state, and [`macro registry`](macro-loop-run-registry.md) reports it as
`stalled` once its heartbeat passes the two-minute stale window, because no
process is publishing new ticks for it. Visibility and control stay separate from
execution.

## Consequences for the harness

The plugin stops itself from re-dispatching, and it also interrupts an abandoned
child the host resumes: a stop or bound overrun records the child as abandoned,
and the plugin re-interrupts it and logs `post_stop_resume` when the host brings
the session back. The host's decision to resume a busy session is still the
unverified premise above and remains OpenCode's policy. The archive is the guard
that prevents a resume outright, and the re-interrupt bounds a host that resumes
anyway. The ownership rule removes the plugin's half of the collision (the
duplicate dispatch) and makes the operator's intent explicit. The host's half is
not a contract this page can cite:
[OpenCode plugin loading](opencode-plugin-loading.md) records only that `setup`
runs at every server start, and what the harness does with a busy session across
that boundary is the unverified premise above.

## Related concepts

- [Macro-loop cross-repository run registry](macro-loop-run-registry.md): the heartbeat whose staleness marks a run with no live owner.
- [Macro-loop step bounds and retry budget](macro-loop-bounds-and-retry-budget.md): how a lost child is retried once the run is owned and ticked again.
- [OpenCode plugin loading](opencode-plugin-loading.md): when `setup` runs at each server start.

## Derived from

- `harness-plugins/opencode_v2/macro-loop/src/index.ts`: `tickableRuns`, `activeRuns`, and the `setup` ticker wiring.
- `harness-plugins/opencode_v2/macro-loop/src/service.ts`: `runDirs` and the `resume` adoption path.
- `harness-plugins/opencode_v2/macro-loop/src/tick.ts`: `schedule` and `dispatch`, the paths a boot tick would have reached; `applyControl`, `abandonDispatched`, `reconcile`, and `failMissingReturn`, the sites that record and archive an abandoned child.
- `harness-plugins/opencode_v2/macro-loop/src/abandoned.ts`: the abandoned-set scan and the `prompt` hook's re-interrupt guard.
- `harness-plugins/opencode_v2/macro-loop/README.md`: the shipped restart and ownership passage.
