---
description: "Kill a stranded command process group owned by this process even when no in-memory handle exists, before marking the record failed."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T05:12:21Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: true
---

# Do not orphan an owned command without a handle

## Goal

When a stranded command record's marker belongs to this process but no in-memory command handle exists, the runtime kills the recorded process group before marking the record failed, or reports that it could not, instead of leaving the live command running while the run believes it was interrupted.

## Context

- `src/tick.ts` `killStrandedCommandGroup` returns without killing when the marker runtime matches this process's `processIdentity()` and no `commandHandles` entry exists.
- `reconcileCommand` still marks the record failed with `command interrupted` and runs the `on_error` policy.
- `processIdentity` is process-wide, so a plugin reload in the same server process or another plugin instance ticking the run can produce an owned marker with no handle.
- The live command process is left orphaned while the run believes it was interrupted.

## Approach

1. When the marker is owned but no handle exists, `killStrandedCommandGroup` verifies the child identity and kills the recorded process group, returning one of three outcomes: `killed` (the group was killed), `already_gone` (the marker is missing, `child.pid` or `child.startedAt` is not a number, the live start time mismatches, or the kill raised `ESRCH`), or `failed` (the kill threw a non-`ESRCH` error such as `EPERM`). `reconcileCommand` performs the kill before it marks the record failed. On `killed` or `already_gone`, it sets the summary to `command interrupted` and applies `on_error` as today. On `failed`, it marks the record failed and applies `on_error` as today, but sets the summary to `command kill failed` and appends a `command_kill_failed` log event carrying `step`, `attempt`, and the error code, so the operator sees the command was not confirmed dead.
2. `killStrandedCommandGroup` returns an outcome — `killed`, `already_gone`, or `failed` — for every caller: a missing marker, a pid or start time the marker does not record, a live start time that mismatches the marker, or an `ESRCH` on kill counts as `already_gone`, while any other kill error (for example `EPERM`) counts as `failed`. Keep the existing kill path for markers owned by another process. The operator `stop` branch and `abandonDispatched` abandon and interrupt the record as they do today on every outcome, and on `failed` they also log a `command_kill_failed` event naming the step, verb, attempt, and reason, so the record still transitions while the operator sees the group may still be running.
3. Add a `killProcessGroup?(pid: number, signal: NodeJS.Signals): void` seam to `RuntimeDeps` in `src/deps.ts` beside `processStartTime`, defaulting to `process.kill(-pid, signal)`, and route the `killStrandedCommandGroup` kill through it. Add tests in `test/command-tick.test.ts` with an owned marker and an empty handle map: the test injects a `killProcessGroup` recorder that notes the kill and reads `state.json` at that moment, alongside a fake or spawned process group.

4. Rewrite in place the `harness-plugins/opencode_v2/macro-loop/README.md` `## Command steps` sentence that currently reads "On restart a stranded `dispatched` command record is owned only by the runtime whose `processIdentity()` matches its marker; an unowned record kills the recorded process group only when the live process at `child.pid` reports the marker's `child.startedAt`, then fails as `command interrupted` through `on_error`". Replace it with the rule this task ships: a stranded `dispatched` command record whose marker's `processIdentity()` matches this process kills the recorded process group after verifying the live child identity, whether or not an in-memory handle exists, and only then fails through `on_error` — as `command interrupted` when the group was killed or already gone, and as `command kill failed` with a `command_kill_failed` log event when the kill failed; the unowned-marker path keeps its existing rule.

## Acceptance

- A test with an owned marker and no handle injects a `killProcessGroup` seam that records the kill and reads `state.json` while it runs, asserting the recorded process group is killed while the record is still `dispatched` and the record is marked failed only after the kill returns.
- A test with an owned marker, an empty handle map, and a `killProcessGroup` seam that throws `EPERM` asserts the record summary is `command kill failed`, a `command_kill_failed` log event carrying the step, attempt, and error code is written, and the record is not marked `command interrupted`.
- A test with an owned marker and `on_error retry(1)` asserts the retried attempt 2 dispatches only after the recorded process group is gone, and that exactly one `command_interrupted` event is logged.
- A test using the `killProcessGroup` seam that throws `EPERM` asserts that a `failed` kill during the operator `stop` branch and during `abandonDispatched` still marks the record abandoned and logs `command_kill_failed` naming the step, verb, attempt, and reason.
- The package tests and type check pass.
- A `test/docs.test.ts` check asserts the README `## Command steps` section states that a stranded `dispatched` record with an owned marker kills the recorded process group after verifying the live child identity, even when no in-memory handle exists, and then fails through `on_error` as `command interrupted` when the group was killed or already gone and as `command kill failed` with a `command_kill_failed` log event when the kill failed.
