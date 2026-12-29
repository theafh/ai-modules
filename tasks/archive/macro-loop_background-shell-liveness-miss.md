---
description: "Treat a backgrounded host shell tool part as running in macro-loop's liveness read until its shell completes, so reconcile holds the step instead of nudging it."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-29T12:41:38Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Hold a step while a backgrounded host shell tool part runs

## Goal

`sessionShellRunning` in `harness-plugins/opencode_v2/macro-loop/src/background.ts` treats a backgrounded host shell job as running until that shell completes, so reconcile's liveness read holds the dispatched step and does not nudge or fail a child whose verification shell is still active.

## Context

- `sessionShellRunning` checks a session-history shell message for `record.type === "shell" && record.status === "running"` and an assistant tool part for `tool.name === "shell"` with `state.status === "running"`.
- OpenCode records a backgrounded shell tool part with `state.status === "completed"` and `state.metadata.status === "running"` plus `state.metadata.shellID`; the code never inspects `state.metadata.status` or `shellID`, so a running host shell job is read as no background work.
- Run `run-20261223223759-fde32a` showed `return_nudged` at step `s5@w129.r1` attempt 2 and `s5@w129.r2` attempt 2 while the child's verification shell job was still running; `nudgeText` in `src/tick.ts` claimed "no live subagent and no background work held" and the child killed its job and returned with acceptance item 4 unverified.
- `test/background.test.ts` covers `running-shell-message.json` and `running-shell-tool-part.json`; the latter models `state.status === "running"`, not the backgrounded metadata shape. Archived `macro-loop_background-shell-liveness.md` added the shell-history read; it did not cover this metadata shape.

## Approach

1. Extend `sessionShellRunning` to recognize a shell tool part whose `state.metadata.status === "running"` as running for its `state.metadata.shellID`. Treat that shell as completed when the history carries a `type: "shell"` session message whose `shellID` equals that `state.metadata.shellID` and whose top-level `status` is terminal (`"exited"`, `"timeout"`, or `"killed"`). Match on the record's `shellID` and `status` over the whole history regardless of array position, because the client's `session.shell.ended` handler mutates the shell message `session.shell.started` inserted in place (`match.status`, `match.time.completed`) rather than appending a new message. Drop the "synthetic completion message" alternative: `SessionMessageSynthetic` carries no `shellID`, so it cannot match a backgrounded shell. Keep the existing `state.status === "running"` checks and the process-start-time boundary in `isCurrentShellPart`.
2. Add a fixture modeled on the real backgrounded shell tool part (completed state with `metadata.status: "running"` and a `shellID`) and tests in `test/background.test.ts` covering: the backgrounded part holds the step; a `type: "shell"` message with the same `shellID` and a terminal top-level `status` (`"exited"`, `"timeout"`, or `"killed"`) clears it, whether that message sits before or after the part; a completed shell still reads false; an older backgrounded part is ignored by the process-start boundary; and a two-shell history where one backgrounded shell has a completion and a second does not, asserting `sessionShellRunning` stays `true` until the second shell's own completion appears.
3. Add a reconcile/tick test proving a child whose liveness read sees the backgrounded shell is held and emits no `return_nudged`, while a genuinely idle child still receives one.
4. Rewrite in place each existing passage that enumerates the two-shape read so it names the backgrounded metadata shape instead of adding a new note beside it: the `sessionShellRunning` doc comment in `src/background.ts` ("Both shapes the `SessionMessageInfo` union carries count…"), the README `## Run directory` sentence ("a `type: "shell"` session message whose top-level `status` is `running`, or an assistant `type: "tool"` part named `shell` whose `state.status` is `running`"), and `wiki/concepts/macro-loop-bounds-and-retry-budget.md` `## An idle child is a lost return` ("in both shapes the `SessionMessageInfo` union carries"). Record the wiki edit in `wiki/log.md`, and refresh `test/docs.test.ts` if it pins the superseded wording. Coordinate with [the failed idle nudge task](../macro-loop_failed-idle-nudge.md), which also edits the `## An idle child is a lost return` section and appends to `wiki/log.md`; keep each other's sentence edits and both log entries.

**Out of scope:**

- Changing the nudge text or the nudge/return-grace policy; only the liveness observation is wrong here.
- Persisting shell state outside the session-history read.

## Acceptance

- `sessionShellRunning` returns `true` for a history carrying the backgrounded shell tool-part fixture and `false` after that shell's completion appears; existing `running-shell-message.json`, `running-shell-tool-part.json`, and `completed-shell.json` cases stay green.
- A history carrying two backgrounded shells where one has a completion and the other does not makes `sessionShellRunning` return `true` until the second shell's own completion appears.
- A tick/reconcile test holds a step whose child has a running backgrounded shell and asserts no `return_nudged` log event; a genuinely idle child still gets its single nudge.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
- The superseded two-shape enumeration no longer appears in the `sessionShellRunning` doc comment, the README `## Run directory` passage, or the wiki `## An idle child is a lost return` passage; each names the backgrounded shell tool-part metadata shape, and `wiki/log.md` records the wiki edit.
