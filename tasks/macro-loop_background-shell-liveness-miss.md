---
description: "Treat a backgrounded host shell tool part as running in macro-loop's liveness read until its shell completes, so reconcile holds the step instead of nudging it."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T22:03:33Z
status: open
reported-by: "Andreas Hoffmann"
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

1. Extend `sessionShellRunning` to recognize a shell tool part whose `state.metadata.status === "running"` as running for its `state.metadata.shellID`, and treat that shell as completed once a later completion or synthetic completion message for the same `shellID` appears in the history. Keep the existing `state.status === "running"` checks and the process-start-time boundary in `isCurrentShellPart`.
2. Add a fixture modeled on the real backgrounded shell tool part (completed state with `metadata.status: "running"` and a `shellID`) and tests in `test/background.test.ts` covering: the backgrounded part holds the step; a later completion for that `shellID` clears it; a completed shell still reads false; an older backgrounded part is ignored by the process-start boundary.
3. Add a reconcile/tick test proving a child whose liveness read sees the backgrounded shell is held and emits no `return_nudged`, while a genuinely idle child still receives one.

**Out of scope:**

- Changing the nudge text or the nudge/return-grace policy; only the liveness observation is wrong here.
- Persisting shell state outside the session-history read.

## Acceptance

- `sessionShellRunning` returns `true` for a history carrying the backgrounded shell tool-part fixture and `false` after that shell's completion appears; existing `running-shell-message.json`, `running-shell-tool-part.json`, and `completed-shell.json` cases stay green.
- A tick/reconcile test holds a step whose child has a running backgrounded shell and asserts no `return_nudged` log event; a genuinely idle child still gets its single nudge.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
