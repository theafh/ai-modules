---
description: "Make git-review-loop push without spawning a child session, using a command step, and fix the stale push contract comment."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T00:50:22Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Stop git-review-loop pushing through a child session

## Goal

`git-review-loop.macro` performs its push directly in the runtime with no child agent session, and the `push` verb contract comment matches what the runtime actually does.

## Context

- `harness-plugins/opencode_v2/macro-loop/specs/git-review-loop.macro` has a `step push` inside the review repeat.
- `src/language/ast.ts` sets `VERB_SKILL.push` to null and the dispatch path spawns a child session whose prompt tells the child to run git, while a `command` statement runs a shell directly with no child session.
- The `push` contract comment in `ast.ts` still says "push runs git directly" while the verb spawns a child.
- `test/specs.test.ts` pins `git-review-loop`'s repeat body to step verbs `review`, `commit`, `push` and step policies `push`, `stop`.
- The `push` contract text in scope is the `ast.ts` comment only: `README.md`'s Specs table says "review, commit, push" without claiming direct execution, and `src/help.ts` `renderVerb`'s `push -> git direct` line derives from `VERB_SKILL.push = null` and stays out of scope for this task.

## Approach

1. Replace the `step push` in `git-review-loop.macro` with a `command` step that runs the push directly in the runtime (`command on_error stop bound=30m "git push"`). `command` parses inside a `repeat` (`test/command-step.test.ts`), so no new direct-verb dispatch path is needed.
2. Update `test/specs.test.ts` to the new repeat body and update the `ast.ts` push comment to match the actual behavior.
3. Leave `README.md` and `src/help.ts` unchanged: the README Specs table names push without claiming direct execution, and `renderVerb`'s `push -> git direct` line follows from `VERB_SKILL.push = null` and is out of scope here.

## Acceptance

- A spec test asserts `git-review-loop.macro`'s push is a `command` node with its `on_error`/`bound`, and the repeat body test reflects the new shape.
- The `ast.ts` push comment matches the implemented behavior.
- The package tests and type check pass.
