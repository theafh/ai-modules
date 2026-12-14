---
description: "Add scopes(...) and tasks(scope_exact=...) selectors to macro-loop so parallel lanes can group ready tasks by exact frontmatter scope."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-14T19:09:38Z
updated: 2026-12-14T20:10:01Z
status: checked
reported-by: Andreas Hoffmann
---

# Group macro-loop lanes by exact task scope

## Goal

macro-loop's selector language gains `scopes(...)`, which yields one work item per distinct exact `scope` value among the live tasks, and `tasks(scope_exact=...)`, which matches the whole frontmatter scope value. A macro can then write `foreach scopes(status=ready) as scope parallel 4` around an inner `do tasks(scope_exact=$scope) as task` so same-scope tasks run sequentially in one lane worktree while up to four scopes run concurrently and later scopes open a fresh lane worktree as slots free.

## Context

- `src/language/selector.ts` `SELECTORS` lists the selector kinds and their argument keys, and `parseSelector` validates them. `taskItems` matches `tasks(scope=...)` with `startsWith`, so `tests` also selects `tests/task` tasks and `harness-plugins/opencode_v2` also selects its child scopes' tasks.
- `src/language/ast.ts` `Selector` names the selector kind union; `src/expander.ts` resolves a `foreach` selector through `resolveSelector` and substitutes `$name` in selector arguments from the enclosing loop item id; `src/help.ts` renders `SELECTORS` into the language reference.
- `README.md` `## Selectors` documents the selector forms and their argument keys.
- `.opencode/macros/four-lane-scope-ship.macro` currently hardcodes the scope grouping and task order because the language lacks these selectors; the new selectors let a macro iterate distinct scopes and select a scope's tasks exactly.

## Approach

1. Confirm the selector semantics before landing them: `scopes()` yields one item per distinct non-empty exact frontmatter `scope` value among live `tasks/*.md`, sorted by scope, and accepts either no key or a single `status` key taking the same comma-separated status list as `tasks(status=...)`. `tasks(scope_exact=...)` matches the whole scope value, while `tasks(scope=...)` keeps its prefix matching. `parseSelector` rejects any other `scopes` key or combination.
2. Implement the capability in `src/language/ast.ts` (`Selector` kind union) and `src/language/selector.ts` (`SELECTORS` entry, `parseSelector` validation, exact-scope key in `taskItems`, scope collection in `resolveSelector`). Document both selectors in `README.md` `## Selectors` and let `src/help.ts` render the new `SELECTORS` entry.
3. Add unit tests in `test/parser.test.ts` covering `scopes()` and `scopes(status=...)` parsing and resolution, invalid `scopes` keys, distinct sorted exact scopes, and `tasks(scope_exact=...)` excluding a scope that merely shares a prefix while `tasks(scope=...)` still matches both.
4. Raise the `macro-loop` package version in `package.json` at commit time per the standing versioning rule, choosing the increment the additive selector capability earns.

**Out of scope:** changing the existing `tasks(scope=...)` prefix behavior; changing lane folding, push, or worktree cleanup; the consumer macro's pipeline or task list.

## Acceptance

- `parseSelector("scopes()")` and `parseSelector("scopes(status=ready)")` succeed, while `scopes(scope=alpha)` and a multi-key `scopes(...)` return null.
- `resolveSelector` on a task tree returns each distinct non-empty exact scope once in sorted order, filtered by the optional status list.
- On a tree holding one task with scope `alpha` and one with scope `alpha/sub`, `tasks(scope_exact=alpha)` returns only the exact `alpha` task and `tasks(scope=alpha)` still returns both tasks.
- `README.md` `## Selectors` documents `scopes(...)` and `tasks(scope_exact=...)`, including the scope-grouped parallel lane shape.
- `bun test` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass, and `markdownlint harness-plugins/opencode_v2/macro-loop/README.md` exits 0.
