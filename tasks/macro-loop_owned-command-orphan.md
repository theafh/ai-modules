---
description: "Kill a stranded command process group owned by this process even when no in-memory handle exists, before marking the record failed."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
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

1. When the marker is owned but no handle exists, kill the recorded process group (verify identity first) and only then mark the record failed; if the kill cannot be performed, surface the condition rather than silently marking interrupted.
2. Keep the existing kill path for markers owned by another process.
3. Add tests in `test/command-tick.test.ts` with an owned marker and an empty handle map, using a fake or spawned process group.

## Acceptance

- A test with an owned marker and no handle asserts the recorded process group is killed and only then is the record marked failed.
- A test asserts a successful kill prevents a later reconcile from marking the same record failed again.
- The package tests and type check pass.
