---
description: "Recognize the current host's synthetic background-result shell completion in macro-loop's liveness read so a completed shell releases its hold and the run reaches done."
scope: harness-plugins/opencode_v2/macro-loop
created: 2027-01-01T18:27:55Z
updated: 2027-01-01T22:35:21Z
status: finished
implemented-by: "Andreas Hoffmann"
design-extended: false
reported-by: "Andreas Hoffmann"
---

# Recognize the synthetic background-result shell completion in liveness

## Goal

`sessionShellRunning` in `harness-plugins/opencode_v2/macro-loop/src/background.ts` recognizes the current OpenCode host's synthetic background-result completion message for a backgrounded shell tool part, so a completed shell releases its background hold and a finished run reaches `done` instead of staying `running` forever. A shell whose completion has not appeared still holds its step.

## Context

- `sessionShellRunning` treats a backgrounded shell tool part — an assistant `type: "tool"` part named `shell` with `state.status === "completed"`, `state.metadata.status === "running"`, and `state.metadata.shellID` — as running until the history carries a `type: "shell"` message with the same `shellID` and a terminal top-level `status` (`exited`, `timeout`, or `killed`). `childStateFrom` in `src/child-state.ts` feeds that read into the background decision, and `sweepCountedSessions` / `completeIfReady` in `src/tick.ts` keep a run open while any counted session still reports active work.
- The current host records a backgrounded shell's completion as a `type: "synthetic"` session message whose `metadata` carries `source: "shell"`, `shellID`, `jobID`, `state: "completed"`, and `exit`, with text `<background-result kind="shell" id="…" state="completed" …>`. The original assistant tool part keeps `state.status: "completed"` while `state.metadata.status` stays `"running"`, and the host emits no `type: "shell"` message for that job: a current session store holds zero `type: "shell"` messages.
- Observed in a two-lane ship run: four completed child sessions whose backgrounded test shells had finished and returned `outcome: "succeeded"` stayed counted active because their synthetic completion messages were ignored, so the run remained `running` with every step terminal and both lanes pushed.
- Archived precedent [macro-loop_background-shell-liveness-miss.md](macro-loop_background-shell-liveness-miss.md) added the backgrounded tool-part metadata read and explicitly dropped the synthetic completion alternative because it assumed `SessionMessageSynthetic` carries no `shellID`; the current host carries `shellID` and `state` in that message's `metadata`, so the premise no longer holds.
- Pinned prose and tests that describe the current completion shape: the `sessionShellRunning` doc comment in `src/background.ts`, the README `## Run directory` liveness passage, the `wiki/concepts/macro-loop-bounds-and-retry-budget.md` liveness paragraph, and `test/docs.test.ts` `suite("the README, wiki, and code state the running-shell hold")`. `test/background.test.ts` covers the backgrounded shell part and its `type: "shell"` completion.

## Approach

1. Extend `sessionShellRunning` in `src/background.ts` so its completed-shell set is built from both completion shapes: an existing `type: "shell"` message with a terminal top-level `status` and its `shellID`, and a `type: "synthetic"` message whose `metadata` is an object with `source === "shell"`, a string `shellID`, and a terminal `state` (the host emits `"completed"`; treat a missing or non-terminal `state` as not a completion so an unrelated synthetic message never releases a hold). Keep the existing running-shell shapes, the process-start boundary, and the unreadable-history `null` result.
2. Add cases in `test/background.test.ts` with a fixture modeled on the real synthetic completion message: the backgrounded shell part holds while only the part is present; adding the matching synthetic completion clears it and maps to `{ background: false, backgroundObserved: true }`, whether the message sits before or after the part; a synthetic message with a different `shellID`, a missing `state`, or a non-terminal `state` leaves the hold in place; two backgrounded shells stay held until each one's own completion appears.
3. Add a ticker test proving the completion guard now closes: a run whose steps are all terminal with a counted session carrying the backgrounded shell part plus its synthetic completion reaches `status: "done"` on tick, while the same run without the synthetic completion stays `running`. This exercises the `sweepCountedSessions` / `completeIfReady` path that kept the observed run open.
4. Rewrite the affected passages in place to name both completion shapes rather than appending a second rule: the `sessionShellRunning` doc comment in `src/background.ts`, the README `## Run directory` liveness passage, and the wiki `wiki/concepts/macro-loop-bounds-and-retry-budget.md` liveness paragraph; record the wiki edit in `wiki/log.md`; update the pinned expectations in `test/docs.test.ts` `suite("the README, wiki, and code state the running-shell hold")` to assert the synthetic completion shape and the absence of the superseded single-shape claim.

**Out of scope:**

- Changing the harness so its completed shell tool part stops carrying `state.metadata.status: "running"`; this task makes macro-loop read the completion the host already records.
- Changing the other background sources (the idle hook, the cross-location marker, or the session tree) or the lost-return grace and step-bound policy.
- Retroactively closing runs already stuck in `running`.

## Acceptance

- `sessionShellRunning` returns `false` and the background decision maps to `{ background: false, backgroundObserved: true }` for a history with the backgrounded shell tool part and a matching `type: "synthetic"` message carrying `metadata.source: "shell"`, that `shellID`, and `metadata.state: "completed"`; the same history without that message still returns `true`.
- A synthetic message with a different `shellID`, a missing `metadata.state`, or a non-terminal `metadata.state` leaves `sessionShellRunning` `true`, and a history with two backgrounded shells stays `true` until both shells have their own completions.
- A ticker test reaches `run.status === "done"` for a run whose steps are terminal and whose counted session carries the backgrounded shell part plus its synthetic completion, and keeps the run `running` when that synthetic completion is absent.
- The `sessionShellRunning` doc comment, the README `## Run directory` liveness passage, and the wiki liveness paragraph each name the synthetic background-result completion shape, no passage still presents a `type: "shell"` terminal message as the only completion shape, and `wiki/log.md` records the wiki edit.
- `bun test` and `bun run typecheck` pass from `harness-plugins/opencode_v2/macro-loop`.
