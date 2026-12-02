---
description: "Give the macro language declared parameters and placeholder substitution, so one spec covers a class of runs instead of being hand-edited per task."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T08:09:48Z
updated: 2026-12-02T08:09:48Z
status: open
reported-by: Andreas Hoffmann
---

# Parameterize macros with declared placeholders

## Goal

A macro declares named parameters and uses `$name` placeholders in its selector values, step arguments, and ask text. One spec runs any task, branch, or glob supplied at invocation, so an operator no longer edits a copy of the macro before every run.

## Context

The single-task macro's only parameter is a glob the operator must replace by hand; its header instructs the edit, and the README repeats it. That hand-edit is the design, not a stray comment, and the user store carries a copy of the same hand-edited shape.

The language has one sigil and one namespace. `$name` is legal only inside a `foreach` because the parser keeps a var-name stack pushed at `foreach` and popped at `end`, and the only `$` check compares a step argument against that stack. An `ask` text and a selector argument value are never checked, so `$name` in a selector parses, then compiles to a literal `$` glob that matches nothing — a silent zero-instance run rather than an error.

Resolution runs in `prompt.ts` `resolveArgs` at brief-render time, not at expand time, so no resolved value reaches `state.json`. `sourceHash` hashes the spec's source text, so every run of one parameterized macro shares it regardless of the values supplied. `promptHash` hashes `resolveArgs` and the work item id: a selector parameter changes the expanded work item and therefore the hash, while an ask-text parameter does not reach `promptHash` at all, because an `ask` step is parked rather than dispatched and `promptHash` is set only on dispatch. The `resolveArgs` fallback returns the enclosing work item's id for a name it cannot resolve, which would mask a half-implemented parameter as a successful substitution of the task name.

## Approach

1. **Declare parameters.** Add a `param <name> [default="…"]` statement, allowed only before `budget` and the first body node. `budget` is accepted on any line today, so this placement rule is new behavior, not a mirror of it. Add `params` to `MacroAst` and to `ParseState`, and add the `param` line to `language/render.ts` so the serializer stays lossless. Reject a duplicate name and a name equal to any `foreach` variable name at parse time.
2. **Substitute at every site.** Replace `$name` in a selector argument value before `resolveSelector`, in a step argument token, and in an `ask` text. Keep the AST raw, as `StepNode.args` already is, and substitute during expansion and brief rendering. Add an escape for a literal `$` that names no parameter, so an ask text quoting a shell variable still parses.
3. **Fix precedence and failure.** Resolve a name against the innermost `foreach` frame first, then the macro parameter, and return a parse error for an undeclared name. Replace the `resolveArgs` fallback that returns the work item id with an explicit unresolvable-name error.
4. **Persist the values.** Record the resolved parameter map on `RunState.run.params` and echo it into `spec.json`, so a resume re-renders the same briefs. Add `params` to the `SpecDocument` type as well as `RunState`. Decide `STATE_VERSION` explicitly, because `readState` casts blindly. Thread the map into `resolveArgs(instance, params)` and `promptHash(instance, params)` so a step-argument parameter changes the brief hash; an ask-text parameter reaches the rendered ask text through the expander instead.
5. **Thread the invocation.** Add a repeatable `--param key=value` to `src/cli.ts` and `src/command.ts`, and change both flag parsers from a single-value map to a collected list. Add a `params` object to `MacroService.run` in `src/service.ts`, the RPC `run` schema in `src/rpc.ts`, and the `macro_run` tool schema in `src/tool.ts`. Thread `params` through `dryRun` so a preview shows the parameterized work set, and validate completeness in `startRun` before any run directory exists.
6. **Convert the shipped template.** In `single-task-implement-audit.macro`, add `param task_file` with a `<name>` default, change the glob to `tasks/$task_file.md`, and delete the hand-edit instruction block. Update `test/specs.test.ts`'s selector assertion and `test/cli.test.ts`'s dry run to pass a value. Document `param` and `--param` in the README. The operator's user-store `task-implement-audit-review` macro takes the same edit as an operator step outside this repo's working tree.

**Out of scope:** a runtime template copy (`sed` into a per-run spec) and environment-variable substitution. Both avoid the grammar but make a run's inputs invisible in `state.json` and unreproducible from the spec alone.

## Acceptance

1. A parser test accepts `param task_file` before `budget`, and rejects a `param` after the first body node, a duplicate parameter, and a parameter name equal to a `foreach` variable.
2. A parser test accepts `$task_file` in a selector value, a step argument, and an ask text, and rejects an undeclared `$name` with a line-numbered error.
3. An expander test runs `foreach files(glob=tasks/$task_file.md)` with `task_file=foo` and asserts the resolved selector matches `tasks/foo.md`, not a literal `$` glob.
4. A run started with `--param task_file=foo` persists `{task_file: "foo"}` on `state.json` and `spec.json`, and a resume re-renders the same step brief.
5. Two runs of one spec with different step-argument parameter values produce different `promptHash` values, and a resumed run reuses its persisted value rather than a fresh flag.
6. `single-task-implement-audit.macro` carries `param task_file`, its glob reads `tasks/$task_file.md`, and its hand-edit block is gone; the README documents both the statement and the flag.
