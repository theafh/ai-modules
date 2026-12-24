---
description: "Require a live-prerequisite check in every repo ship macro's select override and pin that wording with a deterministic test."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T09:02:17Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Require a live-prerequisite check in select overrides

## Goal

Every repo ship macro's `select` step refuses a task that still has live prerequisites, returning a concrete blocker summary, and a deterministic test pins that wording so a macro edit cannot drop the requirement.

## Context

- The repo ship macros under `.opencode/macros/` (for example `six-lane-slice-ship.macro`, `tests-single-lane-ship.macro`, `four-lane-scope-ship.macro`, `five-lane-scope-ship.macro`, `backlog-single-lane-ship.macro`) carry a `select` override that accepts a task when it needs no operator decision and no Claude-only verification or run, and never requires checking live prerequisites.
- `tests-single-lane-ship.macro` already declares a dependency order and orders its `do tasks(...)` blocks, but the override wording still lets a blocked task through.
- `src/prompt.ts`'s runtime select rule still tells the child to select the yielded item whatever its status and refuse only an unresolved operator decision.
- Weekly finding 11 covers this defect.
- Preferred direction: tighten the select override wording in every repo ship macro to require no live prerequisites and fail with a concrete blocker summary, and add a deterministic test pinning the wording.

## Approach

1. Update the `select` override text in place in every repo ship macro whose `select` override carries the "needs no operator decision and needs no Claude-only verification or run" contract, adding the live-prerequisite check and refusal. Leave the tracked macros whose select contract differs untouched: `macro-backlog-driver.macro` and `macro-loop-full-ship.macro` accept a task whatever its frontmatter status, and `git-rcq-dual-lane.macro` gates on frontmatter status. Step 2's test selects the same set by that contract property.
2. Add a deterministic test (for example in `harness-plugins/opencode_v2/macro-loop/test/specs.test.ts` or a repo script test) asserting that it parses every `step select` in each matched macro and that each one carries the prerequisite wording.
3. Keep the runtime generic select rule as the fallback; the macro override remains the contract for these ship macros.
4. Update the README or wiki select-rule note if it states the old override scope.

## Acceptance

- A deterministic test finds every repo ship macro under `.opencode/macros/` whose `select` override carries the "needs no operator decision and needs no Claude-only verification or run" contract and asserts each carries the live-prerequisite check and refusal wording.
- The same test fails if the prerequisite clause is removed from any one `select` step in a matched macro.
- `tests-single-lane-ship.macro`'s dependency order and `do` ordering remain intact.
- The package tests and type check pass.
