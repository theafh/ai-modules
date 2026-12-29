---
description: "Give every macro-loop test file that spawns the Bun CLI an explicit 30-second timeout so Bun's 5-second default does not fail it under load."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-29T19:57:49Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Set an explicit timeout on macro-loop's CLI test spawns

## Goal

Every macro-loop test file under `test/` that spawns the Bun CLI (calls `Bun.spawnSync` with a `bun` command) sets an explicit 30-second timeout, so Bun's 5-second default no longer fails it when the machine is loaded.

## Context

- The five files call `Bun.spawnSync(["bun", BIN, ...args], ...)` (and `Bun.spawnSync` in `run-scope.test.ts`) with no explicit timeout or `setDefaultTimeout`.
- A Claude eval session in worktree `claude-eval-sweep` observed four ~5000ms failures under load and added `setDefaultTimeout(30_000)` there; the change is uncommitted and absent from HEAD.
- The archived `macro-loop_test-harness.md` established the package test harness; this is a load-sensitivity fix for the CLI-spawning files.

## Approach

1. Add `setDefaultTimeout(30_000)` imported from `bun:test` at the top of every test file under `test/` that spawns the Bun CLI, as `## Goal` defines the set, matching the worktree's observed fix.
2. Keep all existing spawn assertions and test bodies unchanged.
3. Re-run the `## Goal` selector over the package and apply the timeout to every file it finds, so no test file with a Bun CLI spawn is left unhandled.

## Acceptance

- Every test file under `test/` that spawns the Bun CLI (calls `Bun.spawnSync` with a `bun` command) imports `setDefaultTimeout` from `bun:test` and calls `setDefaultTimeout(30_000)` at file top level, raising Bun test's per-test timeout to 30 seconds so no test in those files runs under Bun's 5000 ms per-test default; re-running that selector over `test/` finds no matching file left unhandled.
- `bun test`, `bun run typecheck`, and `make test-packages PKG=macro-loop` pass.
