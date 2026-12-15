---
description: "Print the wallclock dimension in macro status's budget line and exit 0 for a stopped run, matching the registry detail and the resumable-stop semantics."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-13T17:25:31Z
updated: 2026-12-15T01:39:56Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Report the wallclock budget and a resumable stop in macro status

## Goal

`macro status` prints the wallclock budget beside iterations, tokens, and consecutive errors, as the registry detail already does, and exits 0 for a stopped run because a stop is a valid, resumable state. Only a failed run exits 1.

## Context

- `formatSnapshot` renders the budget line with `iterations`, `tokens`, and `consecutive_errors` (`src/snapshot.ts`, the `budget ${budget("iterations"...` template in `export function formatSnapshot`), and both status surfaces print through it: the CLI via `printSnapshot` (`src/cli.ts`, `console.log(formatSnapshot(snapshot))`) and the `macro_status` tool directly (`src/command.ts`, `return answer(formatSnapshot(result))`).
- The snapshot already carries a `wallclock` budget view (`src/snapshot.ts`, the `readonly wallclock: BudgetView` field and its assignment), and the registry detail renders it (`src/registry.ts`, the `budget ... wallclock ...` line), so the status surface is the only one that omits it.
- The status verb returns `result.status === "failed" || result.status === "stopped" ? 1 : 0` (`src/cli.ts`, the `case "status"` block), so a stopped run reads as a failure to a script while a wedged `awaiting_operator` run reads as success.
- A stopped run is resumable through `macro resume` (`src/service.ts`, the resume branch that accepts a stopped run), so its exit code should not signal failure.

## Approach

1. Add the `wallclock` segment to `formatSnapshot`'s budget line (`src/snapshot.ts`), formatted as elapsed over bound, or `unbounded` when the bound is null, matching the registry detail.
2. Return 1 only for `failed`; return 0 for `stopped`, `paused`, and `awaiting_operator`.
3. Update the CLI tests that assert the status exit code and the snapshot text.

## Acceptance

1. `macro status` prints a `wallclock` segment in its budget line, and the JSON output is unchanged.
2. `macro status` exits 0 for every run fixture under `test/fixtures/runs/` whose `state.json` `run.status` is not `failed` — the `stopped`, `paused`, `awaiting_operator`, `running`, and `done` fixtures — and exits 1 for the `failed` fixture, with the test enumerating that directory at run time (via `copyFixture` in `test/cli.test.ts`) and asserting one expected code per fixture it finds.
3. The status tests assert both the new budget segment and the exit codes.
4. A status test renders two snapshots whose `wallclock` `used` values differ by a whole second, blanks each through `withoutElapsed` (`test/cli.test.ts`), and expects the two results equal, so the `status prints exactly formatSnapshot's text` comparison stays green when the spawned CLI and the in-test render read different clocks.
