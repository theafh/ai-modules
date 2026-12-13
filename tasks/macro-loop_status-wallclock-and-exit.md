---
description: "Print the wallclock dimension in macro status's budget line and exit 0 for a stopped run, matching the registry detail and the resumable-stop semantics."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-13T17:25:31Z
updated: 2026-12-13T17:25:31Z
status: open
reported-by: Andreas Hoffmann
---

# Report the wallclock budget and a resumable stop in macro status

## Goal

`macro status` prints the wallclock budget beside iterations, tokens, and consecutive errors, as the registry detail already does, and exits 0 for a stopped run because a stop is a valid, resumable state. Only a failed run exits 1.

## Context

- `printSnapshot` renders a budget line with `iterations`, `tokens`, and `consecutive_errors` (`src/snapshot.ts`, the `budget ${budget("iterations"...` template).
- The snapshot already carries a `wallclock` budget view (`src/snapshot.ts`, the `readonly wallclock: BudgetView` field and its assignment), and the registry detail renders it (`src/registry.ts`, the `budget ... wallclock ...` line), so the status surface is the only one that omits it.
- The status verb returns `result.status === "failed" || result.status === "stopped" ? 1 : 0` (`src/cli.ts`, the `case "status"` block), so a stopped run reads as a failure to a script while a wedged `awaiting_operator` run reads as success.
- A stopped run is resumable through `macro resume` (`src/service.ts`, the resume branch that accepts a stopped run), so its exit code should not signal failure.

## Approach

1. Add the `wallclock` segment to `printSnapshot`'s budget line, formatted as elapsed over bound, or `unbounded` when the bound is null, matching the registry detail.
2. Return 1 only for `failed`; return 0 for `stopped`, `paused`, and `awaiting_operator`.
3. Update the CLI tests that assert the status exit code and the snapshot text.

## Acceptance

1. `macro status` prints a `wallclock` segment in its budget line, and the JSON output is unchanged.
2. `macro status` on a stopped run exits 0, and on a failed run exits 1.
3. The status tests assert both the new budget segment and the exit codes.
