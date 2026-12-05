---
description: "Let a macro child record its step return through a macro_return tool that writes the canonical mailbox path, so a mis-typed filename can no longer stall a run."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-05T09:34:52Z
updated: 2026-12-05T22:04:29Z
status: open
reported-by: Andreas Hoffmann
---

# Record a macro step return through a tool, not a transcribed filename

## Goal

A macro child records its step return by calling a `macro_return` tool instead of writing a mailbox file by path. The tool resolves the caller's dispatched step from the child session id and writes the canonical `mailbox/<step-id>.json` itself, so the child never copies or types an absolute filename. The existing file contract stays as a fallback for deployments and agents whose tool list excludes the new tool. A run whose child uses the tool advances with no path-derived return, and the child's brief no longer carries the mailbox path as the primary instruction.

## Context

`src/prompt.ts`'s `RETURN_CONTRACT` asks the child to write `mailboxPath(runDir, instance.id)` and then stop. `src/state.ts`'s `mailboxPath` builds that path from the step id, and `src/tick.ts`'s `readReturn` accepts only that exact path. The prompt path is correct; the transcription step is the defect. A child that dropped the dot in `s5@w12.r1.json` wrote `s5@w12r1.json` with otherwise valid content, and the runtime waited on the canonical path until the step's 8 h bound. The incident is the motivating case, not the scope: the task removes the filename from the child's job.

`src/tool.ts`'s `macroTools` already registers the agent-callable `macro_*` tools, and `src/index.ts` wires them through `ctx.tool.transform` with the calling `sessionID`. The same `setup` closure can resolve a run directory from `activeRuns(repo)` and `service.runDirs()`, read its `state.json`, and find the record whose `sessionID` matches the caller and whose status is `dispatched`.

The sibling tasks are [the return-adoption task](macro-loop_return-adoption.md) and [the child-liveness task](archive/macro-loop_child-liveness.md). This task shares `src/index.ts` and `test/fake.ts` with them; re-read both files before editing and keep each task's edit to its own region. The [core runtime](archive/macro-loop_core-runtime.md) established the mailbox contract, the [operator-inbox task](archive/macro-loop_operator-inbox.md) fixed the `question` shape, the [token-accounting task](archive/macro-loop_token-accounting.md) added the spawner's measured usage read, and the [test-harness task](archive/macro-loop_test-harness.md) established the fake spawner.

## Approach

1. **Add the tool.** In `src/tool.ts`, add a `macro_return` entry to `macroTools` whose input is an object with `status` (`"ok"` or `"failed"`), `summary` (string), and optional `artifacts` (string array), `tokens` (non-negative integer), `selected` (string or null), and `question` (the existing question object shape). Mark `status` and `summary` required. The handler must not accept a path, step id, or session id from the child; it derives all three.
2. **Resolve the target.** Extend `MacroToolContext` with a `findReturnTarget(sessionID)` callback and a `now()` clock callback. Implement the callback in `src/index.ts` over `activeRuns(repo)` plus `service.runDirs()`, reading each run's state and returning the first record with `record.sessionID === sessionID` and `record.status === "dispatched"`, together with its run directory. Return null when no live run holds that session. This keeps `src/tool.ts` independent of run discovery and makes the handler unit-testable.
3. **Write the return.** When a target is found, refuse the call if a canonical return already exists for that session (first-wins, so a child cannot overwrite a good return with a later bad one). Otherwise write `writeJsonAtomic(record.returnPath, { step: record.id, session: sessionID, ...payload })` and append a `return_recorded` log line carrying `step`, `session`, and `source: "tool"`. Return a short confirmation naming the step. When no target is found, return an actionable error text and write no file; the prompt's file fallback remains the child's path.
4. **Rewrite the brief.** Change `RETURN_CONTRACT` in `src/prompt.ts` to ask for the `macro_return` tool first, with the same JSON fields, and keep the file fallback as a second paragraph that names the canonical path plus the `step` and `session` fields. Keep the `question` example and the "a return whose session is not your own is ignored" line.
5. **Document the surface.** Add `macro_return` to the Tools table in `README.md` and rewrite the return-contract passage to state the tool-first order and the file fallback. State that the tool is for macro children and that a parent session has no dispatched record to return.
6. **Test the handler and the brief.** Add a handler test over a temporary run directory: dispatch a step with the fake spawner, call the handler with that child session, assert the canonical file and the `return_recorded` line, then tick and assert the step settles. Add a second call asserting first-wins. Add a call from an unknown session asserting no file and an error. Add a prompt assertion that the brief names `macro_return` and still carries the file path.

**Out of scope:** adopting a misnamed file, which the return-adoption task owns; failing an idle child with no return, which the child-liveness task owns; changing the mailbox path format or removing the file contract.

## Acceptance

1. A test in `test/tool.test.ts` builds a run with a dispatched step, calls the `macro_return` handler with that step's child session and a valid payload, and asserts `state.steps[step].returnPath` holds `step`, `session`, `status`, and `summary`; the `log.jsonl` carries a `return_recorded` line for that step; a following `tick` settles the step.
2. A second call for the same session returns the already-recorded message and leaves the first file's bytes unchanged.
3. A call from a session with no dispatched record writes no mailbox file and returns an error text stating that no dispatched macro step belongs to that session.
4. A prompt test asserts the rendered brief names `macro_return`, keeps the `question` example, and still carries the canonical file path as the fallback.
5. `README.md`'s Tools table lists `macro_return`, and its return-contract passage states the tool-first order and the file fallback in place of the current file-only instruction.
6. The existing `test/tool.test.ts`, `test/state-machine.test.ts`, and `test/params.test.ts` cases pass unchanged.
