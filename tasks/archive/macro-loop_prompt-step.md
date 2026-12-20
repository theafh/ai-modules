---
description: "Add a generic `prompt` step verb to the macro language that dispatches a fresh child session with one free-form instruction and no skill binding."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-19T10:52:11Z
updated: 2026-12-20T16:06:47Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Add a generic prompt step to the macro language

## Goal

The macro language gains a `prompt` step verb that dispatches a fresh child session with one arbitrary instruction and no skill binding, so a macro can express ad-hoc agent work (for example "run these evals and fix test issues, file tasks for product issues") that no existing skill verb covers. The new verb preserves the existing child return contract (`macro_return` and the mailbox fallback), `on_error`/retry, `bound=`, budget accounting, lane/worktree working directory, prompt hashing, compaction behavior, logging, and the existing unattended question handling.

## Context

The language's verb set lives in [`ast.ts`](../../harness-plugins/opencode_v2/macro-loop/src/language/ast.ts) as `VERBS` and `VERB_SKILL`. Every verb except `custom` binds a fixed skill or git action; `custom <skill-name>` still requires a skill name. No verb carries free-form instruction text without a skill, so ad-hoc agent work has no expression.

The relevant surfaces:

- [`parser.ts`](../../harness-plugins/opencode_v2/macro-loop/src/language/parser.ts) `parseStep` maps verbs to skills, consumes the `custom` skill token, parses `on_error` and `bound=`, and checks placeholders.
- [`render.ts`](../../harness-plugins/opencode_v2/macro-loop/src/language/render.ts) `renderNode` serializes a `step`, with a `custom`-specific head.
- [`expander.ts`](../../harness-plugins/opencode_v2/macro-loop/src/expander.ts) `collectDrafts` copies `verb`, `skill`, and `args` into each `StepInstance`, so a step's verb needs no expander change when it uses those fields.
- [`prompt.ts`](../../harness-plugins/opencode_v2/macro-loop/src/prompt.ts) `renderPrompt` renders the child brief, `resolveArgs` substitutes `$name`, `promptHash` hashes `verb`, `skill`, resolved `args`, and the work item, and `RETURN_CONTRACT` carries the mailbox and `macro_return` contract.
- [`tick.ts`](../../harness-plugins/opencode_v2/macro-loop/src/tick.ts) `dispatch` is verb-agnostic: it spawns in the instance's repository/lane worktree, logs the verb, applies the bound and retry policies, and reconciles returns and questions.
- [`help.ts`](../../harness-plugins/opencode_v2/macro-loop/src/help.ts) `renderVerb` and `renderHelp` render the verbs from `VERBS`/`VERB_SKILL` within `HELP_LINE_BUDGET`.
- [`README.md`](../../harness-plugins/opencode_v2/macro-loop/README.md) documents the language sections; tests live in [`parser.test.ts`](../../harness-plugins/opencode_v2/macro-loop/test/parser.test.ts), [`help-reference.test.ts`](../../harness-plugins/opencode_v2/macro-loop/test/help-reference.test.ts), [`state-machine.test.ts`](../../harness-plugins/opencode_v2/macro-loop/test/state-machine.test.ts), [`params.test.ts`](../../harness-plugins/opencode_v2/macro-loop/test/params.test.ts), and [`docs.test.ts`](../../harness-plugins/opencode_v2/macro-loop/test/docs.test.ts).

**Coordination:** `src/language/ast.ts`, `src/language/parser.ts`, `src/language/render.ts`, `src/help.ts`, and `README.md` under `harness-plugins/opencode_v2/macro-loop/` are co-edited with [macro-loop_command-step.md](../macro-loop_command-step.md) and [macro-loop_worktree-scope.md](../macro-loop_worktree-scope.md); the shared regions must be coordinated when the edits land.

**Decision.** The new verb is `prompt`, written `step prompt "<instruction>"`. It is a new verb rather than an extension of `custom`: `custom` stays skill-only, and a free-form instruction has no skill name. `agent` is not chosen because the runtime already uses "agent" for the run's child agent name. The instruction is stored in the existing `args` field with `skill: null`, so expansion, hot-swap freezing, `resolveArgs`, and `promptHash` reuse the existing fields. Existing skill verbs and `custom` remain the canonical way to run their work; `prompt` is for work no skill verb covers, and help and README direct the author to the dedicated verb when one exists. Generic command or shell execution and worktree-scoping changes are separate tasks and are not part of this work.

## Approach

1. **AST.** Add `"prompt"` to `VERBS` in `src/language/ast.ts` and exclude it from `VERB_SKILL` alongside `custom` so no skill is bound; update the surrounding comments. `StepNode` keeps its shape: `skill` is `null` and `args` holds the single instruction string.
2. **Parser.** In `parseStep`, treat `prompt` like `custom`'s leading token but store the next token as the instruction in `args`. Reject a `prompt` with no instruction token and a `prompt` with more than one positional token (an unquoted multi-word instruction) with line-numbered errors that tell the author to quote one instruction. Keep `on_error`, `bound=`, the `parallel` rejection, and the existing placeholder check unchanged, so `$param` and `$var` in the instruction are checked at parse time and substituted at render time. Leave `custom` parsing unchanged.
3. **Renderer.** In `renderNode`, emit `step prompt "<escaped instruction>"` using the same quote escaping as the `ask` renderer, with no extra positional args, so `parse(render(ast))` round-trips an instruction containing spaces, quotes, `#`, and `$name`.
4. **Brief.** In `renderPrompt`, render the resolved instruction for a `prompt` step as an `Instruction: <text>` line in place of the generic `Arguments:` line — a `prompt` step emits `Instruction:` and no `Arguments:` line, while every other verb keeps `Arguments:` unchanged — in the header block that is emitted for both normal and compacted briefs, so compaction keeps the instruction. Keep the existing `Verb: prompt` line, repository and lane lines, bound rule, `RETURN_CONTRACT`, operator-answer block, prior-attempt block, and prior-round findings block unchanged. `promptHash` already covers verb, skill, resolved args, and work item, so two prompt steps with different instructions hash differently.
5. **Help.** In `renderVerb`, add the `prompt` case so its line starts `- prompt ->` and says it carries a free-form instruction with no skill; keep `renderHelp` within `HELP_LINE_BUDGET` and keep every `VERBS` member rendered for `help-reference.test.ts`.
6. **README.** Add a `## Prompt steps` section before `## Parameters` documenting `step prompt "<instruction>"`, the single quoted instruction rule, `$name` substitution, `on_error`/`bound=`, the unchanged return contract and lane/bound behavior, and the preference for a dedicated skill verb when one fits.

**Out of scope:** generic command or shell execution as a step verb, owned by `macro-loop_command-step.md`; changes to worktree or lane scoping, owned by `macro-loop_worktree-scope.md`; changing `custom` or any existing skill verb; a per-step agent or model override; and any new interactive question prompt, since `prompt` inherits the existing return-question and parking behavior.

## Acceptance

- `parse` accepts `step prompt "run these evals and fix test issues" on_error retry(2) skip bound=45m` and yields a step node with verb `prompt`, `skill: null`, the single instruction in `args`, that `on_error` policy, and that bound, proven in `test/parser.test.ts`.
- `parse(render(ast))` equals the parsed AST for a `prompt` step whose instruction contains spaces, `#`, an escaped `"`, and a `$param` placeholder, and the rendered line is a quoted `step prompt "..."` line, proven in `test/parser.test.ts`.
- `validate` reports a line-numbered error for `step prompt` with no instruction, for `step prompt run these` with an unquoted multi-token instruction, and for an undeclared `$missing` placeholder in the instruction; `custom` and existing verbs still parse as before, proven in `test/parser.test.ts`.
- A `foreach` or parameterized `prompt` step resolves its `$name` in the instruction, and `renderPrompt` emits the resolved `Instruction:` line once, with no `Arguments:` line, while other verbs keep `Arguments:`, plus the repository, lane branch when in a lane, bound rule, and `RETURN_CONTRACT` mailbox and `macro_return` text; a compacted brief still carries the instruction and return contract, proven in `test/params.test.ts`.
- `promptHash` differs between two prompt steps whose instructions differ and matches for identical instructions, proven in `test/params.test.ts`.
- A `prompt` step dispatches through the existing tick path: the child is created in the step's repository or lane worktree, the `dispatch` log line names verb `prompt` without logging the instruction text, a mailbox return completes the step, and `on_error` retry/skip and bound handling behave like any verb, proven in `test/state-machine.test.ts`.
- A `prompt` step accounts against the run budget like any other verb: its dispatch increments `consumed.iterations`, an attempt's measured tokens add to `consumed.tokens`, and a `prompt` step under `budget iterations=1` pauses the run with stop reason `budget`, proven in `test/state-machine.test.ts`.
- A `prompt` step that returns a `question` parks and answers through the existing question path, proven in `test/state-machine.test.ts`.
- `renderHelp()` contains a `- prompt ->` verb line naming the free-form instruction with no skill, still renders every `VERBS` member, and stays within `HELP_LINE_BUDGET`, proven in `test/help-reference.test.ts`.
- `README.md` carries a `## Prompt steps` section showing `step prompt "<instruction>"`, the single quoted instruction rule, placeholder support, unchanged return/bound/lane behavior, and the preference for a dedicated verb, with no contradicting verb claim left elsewhere in the README.
