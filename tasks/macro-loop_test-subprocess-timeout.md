---
description: "Give macro-loop's five CLI-spawning test files an explicit 30-second timeout so Bun's 5-second default does not fail them under load."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T22:03:33Z
status: open
reported-by: "Andreas Hoffmann"
---

# Set an explicit timeout on macro-loop's CLI test spawns

## Goal

The five macro-loop test files that spawn the Bun CLI (`test/cli.test.ts`, `test/params.test.ts`, `test/recovery.test.ts`, `test/registry.test.ts`, and `test/run-scope.test.ts`) set an explicit 30-second timeout, so Bun's 5-second default no longer fails them when the machine is loaded.

## Context

- The five files call `Bun.spawnSync(["bun", BIN, ...args], ...)` (and `Bun.spawnSync` in `run-scope.test.ts`) with no explicit timeout or `setDefaultTimeout`.
- A Claude eval session in worktree `claude-eval-sweep` observed four ~5000ms failures under load and added `setDefaultTimeout(30_000)` there; the change is uncommitted and absent from HEAD.
- The archived `macro-loop_test-harness.md` established the package test harness; this is a load-sensitivity fix for the CLI-spawning files.

## Approach

1. Add `setDefaultTimeout(30_000)` at the top of each of the five test files (or pass an explicit 30-second timeout on the `Bun.spawnSync` calls), matching the worktree's observed fix.
2. Keep all existing spawn assertions and test bodies unchanged.
3. Confirm no other test file in the package needs the same timeout for a CLI spawn.

## Acceptance

- `test/cli.test.ts`, `test/params.test.ts`, `test/recovery.test.ts`, `test/registry.test.ts`, and `test/run-scope.test.ts` each set an explicit 30-second timeout for their Bun CLI spawns; no `Bun.spawnSync` in those files runs under Bun's 5-second default.
- `bun test`, `bun run typecheck`, and `make test-packages PKG=macro-loop` pass.
