---
description: "Refuse an unknown agent name before a run directory is created, so a typo fails synchronously in the caller's turn instead of at the first tick."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-09T11:35:40Z
updated: 2026-12-10T09:00:00Z
status: implemented
implemented-by: Andreas Hoffmann
design-extended: false
reported-by: Andreas Hoffmann
---

# Validate the agent before a run directory exists

## Goal

`macro_run` and the CLI's `run` refuse an agent name the host does not know before any run directory or seed commit is created, so a typo fails synchronously in the caller's turn instead of surfacing at the first tick.

## Context

- `src/run.ts`'s `startRun` checks the spec, the repository scope, and the parameter set, then creates the run directory. It does not check the agent name.
- `src/run.ts` states its own invariant beside the parameter check: parameter completeness is refused before the run directory is created, so a missing parameter leaves no trace on disk. The agent name is the one start input outside that invariant.
- `src/deps.ts` declares an optional `agentExists` dependency, `src/index.ts` supplies it from the host, and `src/tick.ts` calls it at dispatch, throwing the `Missing key` error when the name is unknown.
- `src/error-policy.ts` classifies the `agent: Missing key` message as a non-retryable driver error, so the run fails at its first tick rather than retrying.
- Refusals in `startRun` are thrown errors, which the command and the tool already catch and return as one line.
- Observed in real use: a run created with an unknown agent produced a run id, a seeded repository, and a run directory, and failed at dispatch rather than at creation.

## Approach

Call `deps.agentExists` inside `startRun`, before the run directory is created, when the dependency is present. Throw one actionable line naming the agent, in the shape the other pre-flight refusals use. Leave the tick-time check in place as the guard for a run resumed after the agent list changed.

Keep the dependency optional so the CLI's `--server local` path, which runs without a host, keeps working.

**Out of scope:** validating the agent at resume time for a run resumed after the agent list changed, which the tick-time check already covers; and the `--dry-run` preview, owned by [the dry-run task](archive/macro-loop_dry-run-preview.md).

## Acceptance

- `startRun` with an unknown agent and `agentExists` present throws the refusal and leaves no run directory and no seed commit, proven on a dirty git fixture built with `tempRepo({ "a.md": "x" })` whose task file is uncommitted: the call throws, the run root is absent or empty, `git rev-parse HEAD` still returns the fixture's initial commit sha, and `git status --porcelain` still lists the task file as uncommitted.
- The refusal names the agent, proven by asserting the message text.
- `startRun` with an unknown agent and `agentExists` absent proceeds as it does today, proven by the existing CLI `--server local` suite passing.
- A known agent still creates the run, proven by the existing `startRun` assertions passing, and by a new `startRun` test in `test/state-machine.test.ts`'s `startRun` suite that supplies `agentExists: async () => true` alongside a known agent and asserts the call returns a run directory whose `state.json` carries that run's id, with no refusal thrown.
- The tick-time `Missing key` guard remains, proven by a new test in `test/error-policy.test.ts` that supplies `agentExists: async () => false` on the deps it ticks with: one tick leaves the step record `failed` and writes a `dispatch_failed` log line carrying `class: "driver_error"`.
- `macro_run` refuses an unknown agent with one `macro run:` line naming it, proven by a `test/tool.test.ts` case that calls the `macro_run` tool from `macroTools` over `makeService(deps, repo)` with `agentExists: async () => false` and a known macro, asserting the returned text is a single line beginning `macro run:` and containing the agent name.
- The CLI's `run` reports that refusal as one `macro run:` line naming the agent, proven in `test/run-scope.test.ts` by a new case that calls `rpcHandlers(makeService({ ...makeDeps(new FakeClock(NOW), new FakeChild()), agentExists: async () => false }, repo)).run({ spec: looseMacro(), agent: "build", repo })` and asserts the promise rejects with a message naming the agent and that `repo/.macro-loop` does not exist, together with the existing spawned-CLI case there that asserts a refusal thrown from `startRun` exits non-zero printing one `macro run:` line with no stack trace and no run root. The CLI's remote `run` calls exactly that handler through `connect`, and its catch prints `macro run: ${String(error)}` and returns 1.
