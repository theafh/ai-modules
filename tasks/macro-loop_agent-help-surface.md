---
description: "Add a read-only macro_help tool that explains the agent-side run model and renders the macro language reference from the parser's exported constants."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-11T22:17:53Z
updated: 2026-12-11T23:42:53Z
status: implemented
reported-by: Andreas Hoffmann
implemented-by: "Andreas Hoffmann"
design-extended: true
---

# Add an agent-facing macro_help reference built from the parser constants

## Goal

A read-only `macro_help` tool answers two questions from inside any repository, with no README, wiki, source checkout, task tree, or git history to read: how a macro run works from the agent's side, and how the macro language is written. The language half is generated from the parser's exported constants, so a verb, predicate, policy, selector, or budget field added to the grammar appears in help without a second edit. The run-model half states the one-fresh-child-session-per-step model, the `macro_return` contract and its file fallback, and the repo, user, and shipped stores with their resolution order.

## Context

- The tool surface has no discovery entry point: none of the tools `macroTools` registers answers "what can a macro express". `macro_specs` lists names and paths, `macro_show` needs a macro to exist, and `macro_create` scaffolds a copy of the shipped single-task template.
- The language lives only in `src/language/ast.ts`, as the exported `VERBS`, `VERB_SKILL`, `RETURN_PREDICATES`, `TOP_PREDICATES`, `PREDICATES`, `POLICIES`, `LOOP_POLICIES`, `DEFAULT_BUDGET`, and `DEFAULT_BOUND` constants plus the `Selector` kind union `tasks | files | git | picked`. The README restates them in prose across `## Parameters` through `## Failure policies`, and the deployed package ships that README, but no tool points at it and it runs to several hundred lines.
- The archived [tool-surface completion task](archive/macro-loop_tool-surface-completion.md) fixes the two suites this task must keep green: the README `### Tools` table test asserts the table's rows equal `macroTools` names in order, and the dispatcher drift guard checks verbs-to-tools only, so a tool with no verb behind it is not a gap. The archived [tool-output audience task](archive/macro-loop_tool-output-audience.md) fixes the third: its guard collects one answer per registered tool, asserts that set equals the `macroTools` names, and fails an answer that carries a runnable `macro <verb> …` invocation outside a backtick-quoted span and outside a line whose first token is `macro`. Help text therefore quotes every invocation in backticks or starts its line with `macro`.
- A standing repo rule keeps domain logic in its own module apart from the hook wiring, so the renderer is a pure module and `src/tool.ts` only registers it.

## Approach

1. **Render in a pure module.** Add `src/help.ts` exporting `renderHelp(language)` over a small input type carrying the verb list, the verb-to-skill map, the selector kinds and their keys, the return and top predicates, the step and loop policies, the budget fields with their defaults, and the default bound. Default every field to the real exported constants: the `src/language/ast.ts` exports for the verbs, predicates, policies, budget, and bound, and a new exported `SELECTORS` constant in `src/language/selector.ts` listing each selector kind with its argument keys, from which `SELECTOR_KINDS` and `TASK_ARG_KEYS` derive so `parseSelector` and help read one source. Production calls then take no argument and a test can pass a synthetic set. Keep the module free of filesystem and session access.
2. **Answer both questions in one text.** The run-model section states: a run executes a declarative `.macro` spec as one fresh child agent session per step; the child records its result through `macro_return` and falls back to the mailbox file its brief names; a run directory holds the state, the mailbox, and the log; the registry is cross-repository; and a macro resolves repo store, then user store, then shipped `specs/`. The language section renders the verbs with the skill each binds plus the `custom` escape, the selectors with their keys, the predicates, the policies including the `retry(n)` form with its optional `stop`/`skip`/`escalate` fallback, the statement keywords `step`, `ask`, `checkpoint`, `foreach … as … [parallel N]`, `repeat … until`, `do … until`, and `end`, the `param` and `$name` rules, the `budget` fields with defaults, rendering a null `tokens` budget as `unbounded` exactly as the canonical serializer in `src/language/render.ts` does, and one minimal spec that uses a step, a `do picked()` loop, a `foreach` with `parallel N`, and a `repeat`.
3. **Bound the output.** State one line budget in the module and keep the reference inside it, so help stays a compact lookup rather than a README dump; the shipped specs remain the worked examples that `macro_show` prints.
4. **Register the tool.** Add `macro_help` first in `macroTools` in `src/tool.ts`, with an empty input object, no required field, and an execute that returns the rendered text. It reads nothing and never throws.
5. **Keep the three suites green.** Insert the README `### Tools` row as the first table row so the row-order test still equals the `macroTools` order, add a sentence naming `macro_help` as a tool with no dispatcher verb behind it, and leave the three sentences the asymmetry test asserts intact. Add `macro_help` to `test/ticker.test.ts`'s `expectedTools` at its registered position, and add its answer to the audience guard's collected set in `test/tool.test.ts`.

**Out of scope:** a `macro_explain <ref>` per-macro explainer, since `macro_show` already prints a macro's source for the agent to read; a first-comment summary column in `macro_specs`, which stays a separate idea; and a `/macro help` command verb, since this task ships the agent-facing tool alone.

## Acceptance

- `macro_help` output names every member of `VERBS` and every skill in `VERB_SKILL`, `custom` included, proven in `test/help-reference.test.ts` by reading both constants and asserting each name appears in the rendered text.
- The renderer takes the language sets as parameters, proven by a test that passes a synthetic verb, selector kind, predicate, policy, budget field, and bound and asserts each appears in the output, so a constant added to the real sets reaches help with no renderer edit.
- The output names each selector kind with its keys and each `POLICIES` and `LOOP_POLICIES` token, proven one assertion per set read from the exported constants: iterate `SELECTORS` from `src/language/selector.ts`, asserting each kind and each of its keys appears, and iterate `POLICIES` and `LOOP_POLICIES` from `src/language/ast.ts`, asserting each token appears.
- The language section names every statement keyword — `step`, `ask`, `checkpoint`, `foreach`, `parallel`, `repeat`, `do`, `until`, `end` — and the `retry(n)` policy form, and the rendered minimal spec uses a step, a `do picked()` loop, a `foreach … parallel N`, and a `repeat`, proven by asserting each keyword and `retry(` appears in the rendered text and that `parse()` accepts the spec extracted from it.
- The production defaults carry the real predicate and budget constants, proven by calling `renderHelp()` with no argument and asserting each member of `RETURN_PREDICATES`, `TOP_PREDICATES`, and `PREDICATES` read from `src/language/ast.ts` appears in the output, and that each `DEFAULT_BUDGET` field appears with its default rendered from the constant — `String(value)` for `iterations`, `consecutive_errors`, and `reminder_minutes`, `unbounded` for `tokens` when `DEFAULT_BUDGET.tokens` is `null` (the spelling `src/language/render.ts` serializes), and the whole-hour rendering of `wallclock` — one assertion per field.
- The run-model section names `macro_return`, the mailbox file fallback, the repo-then-user-then-shipped resolution order, and the one-fresh-session-per-step rule, proven by asserting each phrase.
- `macro_help` takes no required input and returns text without throwing, proven by calling it with `{}`.
- The audience guard still passes with `macro_help` in its collected set and its answer carrying no runnable `macro` command invocation, proven by `bun test test/tool.test.ts`.
- The README `### Tools` table lists a `macro_help` row in the `macroTools` position, proven by the existing "lists a row for every tool macroTools registers" test passing unchanged.
- The rendered text stays within the module's stated line budget, proven by an assertion on its line count.
- `test/ticker.test.ts`'s `expectedTools` carries `macro_help` at its registered position, proven by `bun test test/ticker.test.ts`.
- `make plugin-test` passes.
