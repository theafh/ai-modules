---
description: "Make git-review-loop push without spawning a child session, using a command step or a direct push verb, and fix the stale push contract comment."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Stop git-review-loop pushing through a child session

## Goal

`git-review-loop.macro` performs its push directly in the runtime with no child agent session, and the `push` verb contract comment matches what the runtime actually does.

## Context

- `harness-plugins/opencode_v2/macro-loop/specs/git-review-loop.macro` has a `step push` inside the review repeat.
- `src/language/ast.ts` sets `VERB_SKILL.push` to null and the dispatch path spawns a child session whose prompt tells the child to run git, while a `command` statement runs a shell directly with no child session.
- The `push` contract comment in `ast.ts` still says "push runs git directly" while the verb spawns a child.
- `test/specs.test.ts` pins `git-review-loop`'s repeat body to step verbs `review`, `commit`, `push` and step policies `push`, `stop`.
- The same misleading push comment exists in the shipped spec docs.

## Approach

1. Replace the `step push` in `git-review-loop.macro` with a `command` step that runs the push directly in the runtime, or implement `push` as a direct runtime verb if the macro language requires a step.
2. Update `test/specs.test.ts` to the new repeat body and update the `ast.ts` push comment to match the actual behavior.
3. Update the README Specs or command section if it describes the push step.

## Acceptance

- A spec test asserts `git-review-loop.macro`'s push runs without a child session (a `command` step or direct verb), and the repeat body test reflects the new shape.
- The `ast.ts` push comment matches the implemented behavior.
- The package tests and type check pass.
