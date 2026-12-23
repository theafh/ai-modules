---
description: "Print a top-level do selector placed directly inside a worktree block in dry-run preview."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-23T21:24:08Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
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
2. In `previewItems`, preview a `do` only when every enclosing frame in `instance.frames` is a worktree frame (`wt-<name>`); any `foreach` (`t<n>`), `repeat` (`r<n>`), or `do` (`w<n>`) frame suppresses it, including inside a worktree block.
3. Add a dry-run test in `test/cli.test.ts` inside `describe("do loop dry-run preview")` with a worktree block containing a top-level `do` and one nested in a loop.

## Acceptance

- A dry-run test of a macro with `worktree { do tasks(...) }` prints the item line(s) for the top-level `do`.
- A dry-run test of a `do` nested inside a `foreach` inside a worktree still omits its item lines, where the nested `do` selects items disjoint from the enclosing `foreach` work set (for example `foreach files(glob=*.md)` enclosing `do tasks(status=open)`), so the preview text contains no item id unique to the nested `do`.
- The package tests and type check pass.
