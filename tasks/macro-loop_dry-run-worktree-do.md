---
description: "Print a top-level do selector placed directly inside a worktree block in dry-run preview."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Show a worktree-block do in dry-run preview

## Goal

Dry-run preview prints the item line for a top-level `do` selector placed directly inside a `worktree` block, while still suppressing a `do` nested inside another loop.

## Context

- `src/run.ts` `previewItems` treats any instance with a non-empty `frames` array as nested in a loop.
- `src/expander.ts` appends the `worktree` frame (`wt-<name>`) to `ctx.frames`, so a top-level `do` inside a worktree looks nested and prints no `item` line.
- The README preview contract promises one line per top-level `do` selector and excludes only a `do` nested inside another loop.

## Approach

1. Distinguish loop frames from worktree frames when deciding whether an instance is nested for preview.
2. Keep suppression for a `do` inside a `foreach` or another `do`, including inside a worktree block.
3. Add a dry-run test in `test/run-scope.test.ts` or the dry-run preview test with a worktree block containing a top-level `do` and one nested in a loop.

## Acceptance

- A dry-run test of a macro with `worktree { do tasks(...) }` prints the item line(s) for the top-level `do`.
- A dry-run test of a `do` nested inside a `foreach` inside a worktree still omits its item lines.
- The package tests and type check pass.
