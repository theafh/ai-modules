/**
 * Render the agent-facing macro help: how a run works from the agent's side and
 * how the macro language is written.
 *
 * The language half reads the parser's exported constants through the
 * `HelpLanguage` input, so a verb, selector kind, predicate, policy, budget
 * field, or bound added to the grammar reaches help without a second edit. The
 * module reads no filesystem and no session, so a tool returns its text as is.
 */

import {
  COMMAND_SHELLS,
  DEFAULT_BOUND,
  DEFAULT_BUDGET,
  LOOP_POLICIES,
  POLICIES,
  RETURN_PREDICATES,
  TOP_PREDICATES,
  VERBS,
  VERB_SKILL,
  formatDuration,
} from "./language/ast.js"
import { SELECTORS } from "./language/selector.js"

/** One selector kind with the argument keys help lists for it. */
export interface HelpSelector {
  readonly kind: string
  readonly keys: readonly string[]
}

/** One `budget` field with its default already rendered. */
export interface HelpBudgetField {
  readonly key: string
  readonly value: string
}

/**
 * Every language set help renders. Production passes the parser's exported
 * constants; a test passes a synthetic set to prove no renderer edit is needed
 * when the grammar grows.
 */
export interface HelpLanguage {
  readonly verbs: readonly string[]
  readonly verbSkill: Readonly<Record<string, string | null>>
  readonly selectors: readonly HelpSelector[]
  readonly returnPredicates: readonly string[]
  readonly topPredicates: readonly string[]
  readonly policies: readonly string[]
  readonly loopPolicies: readonly string[]
  readonly budget: readonly HelpBudgetField[]
  readonly defaultBound: string
  readonly commandShells: readonly string[]
}

/**
 * The most lines help may render, so the reference stays a compact lookup. A
 * sibling task that adds a CLI verb or tool adds its catalogue entry here and
 * raises this budget together with the `test/help-reference.test.ts` assertion.
 */
export const HELP_LINE_BUDGET = 124

/** One CLI verb the `macro` executable accepts, with its usage and summary. */
export interface HelpCliVerb {
  readonly usage: string
  readonly summary: string
}

/** One macro tool the plugin registers, with its name and summary. */
export interface HelpTool {
  readonly name: string
  readonly summary: string
}

/** Every CLI verb, backtick-quoted at render time so no tool answer reads as an invocation. */
export const HELP_CLI_VERBS: readonly HelpCliVerb[] = [
  { usage: "new <name> [--from <ref>] [--local] [--repo DIR]", summary: "scaffold a macro in the user or repo store" },
  { usage: "show <ref>", summary: "print the macro source" },
  { usage: "validate <ref> [--run <run>]", summary: "report parse errors, preflight frozen-work refusals, or `valid`" },
  { usage: "specs", summary: "list repo, user, and shipped macros with their origin" },
  { usage: "update <ref> <instruction>", summary: "print the edit instruction for that macro" },
  { usage: "describe <ref>", summary: "report params, steps, description, origin, and shadowing" },
  { usage: "search <term>", summary: "match macros by name, description, or step verb" },
  { usage: "delete <ref>", summary: "delete a non-shipped, inactive macro in a store root" },
  { usage: "rename <ref> <new-name>", summary: "rename a non-shipped, inactive macro in its store root" },
  { usage: "run <ref> --agent NAME [--repo DIR] [--dry-run] [--param key=value ...]", summary: "start or preview a run" },
  { usage: "status [<run>] [--repo DIR] [--json]", summary: "report one run or the latest" },
  { usage: "steps <run> [<step>] [--repo DIR]", summary: "report bounded per-step diagnosis" },
  { usage: "list [--repo DIR] [--json]", summary: "list runs in one repository" },
  { usage: "resume <run> [--repo DIR]", summary: "resume a paused, stopped, failed, or restarted run" },
  { usage: "pause <run> [--repo DIR]", summary: "pause a running run at the next tick" },
  { usage: "stop <run> [<step>] [--repo DIR]", summary: "stop a run or one dispatched step at the next tick" },
  { usage: "requeue <run> <step> [--repo DIR]", summary: "retry one dispatched, failed, abandoned, or parked step" },
  { usage: "budget <run> iterations=N ... [--repo DIR]", summary: "top up a run's budget at the next tick" },
  { usage: "message <run> <session> TEXT [--repo DIR]", summary: "send an on-demand message to a named live child" },
  { usage: "answer <run> <step> TEXT [--repo DIR]", summary: "answer a parked question" },
  { usage: "logs <run> [--repo DIR] [--tail N] [--step STEP] [--event EVENT]", summary: "print a run's log tail" },
  { usage: "stats <run> [--repo DIR]", summary: "report per-verb step durations and overruns" },
  { usage: "registry [--repo-filter DIR] [--search TERM] [--status STATUS] [--run <run>] [--json]", summary: "list runs across every repository and worktree" },
]

/** Every registered macro tool, in `macroTools` order. */
export const HELP_TOOLS: readonly HelpTool[] = [
  { name: "macro_help", summary: "this run model, language reference, CLI verbs, and tool catalogue" },
  { name: "macro_specs", summary: "list macros with origin and path" },
  { name: "macro_show", summary: "print one macro's source" },
  { name: "macro_describe", summary: "report params, steps, description, origin, and shadowing" },
  { name: "macro_search", summary: "search macros by name, description, or step verb" },
  { name: "macro_create", summary: "scaffold a macro into the user or repo store" },
  { name: "macro_validate", summary: "validate and preflight a macro against active runs" },
  { name: "macro_delete", summary: "delete a guarded non-shipped, inactive macro" },
  { name: "macro_rename", summary: "rename a guarded non-shipped, inactive macro" },
  { name: "macro_run", summary: "start or preview a run" },
  { name: "macro_status", summary: "report one run or the latest" },
  { name: "macro_steps", summary: "report bounded per-step diagnosis" },
  { name: "macro_registry", summary: "list runs across every repository and worktree" },
  { name: "macro_logs", summary: "return a run's log tail" },
  { name: "macro_stats", summary: "report per-verb step durations and overruns" },
  { name: "macro_stop", summary: "request a run or step stop at the next tick" },
  { name: "macro_pause", summary: "pause a running run" },
  { name: "macro_resume", summary: "resume or adopt a run" },
  { name: "macro_requeue", summary: "retry one dispatched, failed, abandoned, or parked step" },
  { name: "macro_budget", summary: "top up a run's budget at the next tick" },
  { name: "macro_message", summary: "send an on-demand message to a named live child" },
  { name: "macro_answer", summary: "answer a parked question" },
  { name: "macro_return", summary: "record the calling child's step return" },
]

/** Render one budget default the way the canonical serializer in `render.ts` does. */
function renderBudgetDefault(key: string, value: number | null): string {
  if (key === "wallclock") return formatDuration(value ?? 0)
  if (key === "tokens") return value === null ? "unbounded" : String(value)
  return String(value)
}

/** The default language sets, read from the parser's exported constants. */
export const DEFAULT_LANGUAGE: HelpLanguage = {
  verbs: VERBS,
  verbSkill: VERB_SKILL,
  selectors: SELECTORS,
  returnPredicates: RETURN_PREDICATES,
  topPredicates: TOP_PREDICATES,
  policies: POLICIES,
  loopPolicies: LOOP_POLICIES,
  budget: (Object.entries(DEFAULT_BUDGET) as Array<[string, number | null]>).map(([key, value]) => ({
    key,
    value: renderBudgetDefault(key, value),
  })),
  defaultBound: DEFAULT_BOUND,
  commandShells: COMMAND_SHELLS,
}

/** One verb line: the skill it runs, `git direct`, or the `custom` escape. */
function renderVerb(verb: string, skill: string | null | undefined): string {
  if (verb === "prompt") return `${verb} -> free-form instruction, no skill`
  if (verb === "custom") return `${verb} -> names its own skill`
  if (skill === null || skill === undefined) return `${verb} -> git direct`
  return `${verb} -> ${skill}`
}

/** Render the run model and the language reference as one text. */
export function renderHelp(language: HelpLanguage = DEFAULT_LANGUAGE): string {
  const lines: string[] = [
    "# Macro help",
    "",
    "## Run model",
    "A run executes a declarative `.macro` spec as one fresh child agent session per step, while a `command` statement runs its shell directly with no child session.",
    "The child records its result with the `macro_return` tool, or writes the mailbox file its brief names when that tool is unavailable.",
    "A run directory holds `state.json`, `mailbox/`, and `log.jsonl`; the registry spans every repository and worktree.",
    "A macro resolves from the repo store, then the user store, then the shipped `specs/`.",
    "A `macro_run` `agent` value must be one of the harness agent list: the host's configured agent ids, validated through `ctx.agent.get`.",
    "",
    "## Verbs",
    ...language.verbs.map((verb) => `- ${renderVerb(verb, language.verbSkill[verb])}`),
    "",
    "## Selectors",
    ...language.selectors.map((entry) => {
      const lead = `- ${entry.kind}(${entry.keys.join(", ")})`
      if (entry.kind === "tasks" || entry.kind === "files") return `${lead} takes exactly one key`
      if (entry.kind === "scopes") {
        return `${lead} takes no key, or only \`status\`, and yields each distinct non-empty scope`
      }
      if (entry.kind === "git") return `${lead} requires \`ahead_of\``
      if (entry.kind === "picked") {
        return `${lead} names the task the preceding \`step pick\` seeded; it takes no key, or only \`status\``
      }
      return lead
    }),
    "",
    "## Predicates",
    `- return-tested (on \`repeat … until\`): ${language.returnPredicates.join(", ")}`,
    `- top-tested (on \`do … until\`): ${language.topPredicates.join(", ")}`,
    "",
    "## Policies",
    `- \`on_error\`: ${language.policies.join(", ")}, or \`retry(n)\` with an optional stop/skip/escalate fallback`,
    `- \`on_unmet\` on a loop: ${language.loopPolicies.join(", ")}`,
    "",
    "## Statements",
    `- \`step <verb> [args] [on_error P] [bound=D]\` runs one verb; the bound defaults to ${language.defaultBound}.`,
    `- \`command [shell=<${language.commandShells.join("|")}>] [cwd=<path>] [on_error P] [bound=D] "<command>"\` runs the shell directly with no child session; the shell defaults to ${language.commandShells[0] ?? "sh"}.`,
    '- `ask "text"` parks the run for an operator answer; `checkpoint` records a resumable point.',
    "- `foreach <selector> as <var> [parallel N]` runs its body per item and closes with `end`.",
    "- `repeat [max_rounds=N] [on_unmet P]` runs its body until a return-tested predicate.",
    "- `worktree <name> [retain]` runs its body in a dedicated git worktree and branch, closed with `end`; it is a skip/abandon lane boundary.",
    "- `do <selector> as <var> [max_rounds=N] [on_unmet P]` re-resolves its selector each round until a top-tested predicate; a `picked()` do needs a `step pick` before it and one first in its body.",
    '- `param <name> [default="…"]` declares a parameter before `budget`; `$name` reads a parameter or loop variable and `\\$` writes one literal `$`.',
    `- \`budget\` fields and defaults: ${language.budget
      .map((field) => `${field.key}=${field.value}`)
      .join(" ")}`,
    "",
    "## Minimal spec",
    "macro demo",
    'param target default="tasks/one.md"',
    "budget iterations=10",
    "step implement $target",
    "step pick",
    "do picked() as task",
    "  step pick",
    "  step check $task",
    "until no_work_left",
    "foreach tasks(status=open) as item parallel 3",
    "  step audit $item",
    "end",
    "repeat max_rounds=2 on_unmet stop",
    "  step fix $target",
    "until findings_zero",
    "",
    "## CLI verbs",
    ...HELP_CLI_VERBS.map((entry) => `- \`macro ${entry.usage}\` — ${entry.summary}`),
    "",
    "## Tools",
    ...HELP_TOOLS.map((entry) => `- \`${entry.name}\` — ${entry.summary}`),
  ]
  return lines.join("\n")
}
