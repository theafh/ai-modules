/**
 * The canonical AST the macro parser produces and the runtime executes.
 *
 * A macro is one `macro <name>` line, zero or more `param` lines, an optional
 * `budget` line, and a body of `foreach`, `repeat`, `step`, `ask`, and
 * `checkpoint` nodes. Every node carries an `id` assigned in document order
 * (`s1`, `s2`, …); the runtime derives its step-instance key from that id plus
 * the execution frame.
 */

/** One `budget` field set; omitted fields are defaulted by the parser. */
export interface Budget {
  /** Dispatches allowed in the run. */
  readonly iterations: number
  /** Elapsed milliseconds allowed from the budget origin. */
  readonly wallclock: number
  /** Summed child token count allowed, or null when unbounded. */
  readonly tokens: number | null
  /** Consecutive failed steps that stop the run. */
  readonly consecutive_errors: number
  /** Minutes between re-routes of an unanswered question. */
  readonly reminder_minutes: number
}

/** A parsed selector: its kind and its named arguments, never an expanded list. */
export interface Selector {
  readonly kind: "tasks" | "scopes" | "files" | "git" | "picked"
  readonly args: Readonly<Record<string, string>>
}

/**
 * The verbs a `step` may name, plus `prompt` (a free-form instruction with no
 * skill) and the `custom` escape (which names its own skill).
 */
export const VERBS = [
  "select",
  "pick",
  "check",
  "implement",
  "audit",
  "fix",
  "review",
  "commit",
  "push",
  "finish",
  "prompt",
  "custom",
] as const

export type Verb = (typeof VERBS)[number]

/**
 * The skill each verb runs; `push` has no skill and spawns a child session
 * whose prompt tells it to run git, `prompt` carries a free-form instruction
 * with no skill, and `custom` names its own skill.
 */
export const VERB_SKILL: Readonly<Record<Exclude<Verb, "custom" | "prompt">, string | null>> = {
  select: "task_select",
  pick: "task_select",
  check: "task_check",
  implement: "task_implement",
  audit: "task_audit",
  fix: "task_fix",
  finish: "task_finish",
  review: "git_auto_review",
  commit: "git_commit",
  push: null,
}

/**
 * The named tests a `repeat … until` may carry. A `repeat` may name only a
 * return-tested predicate; a `do` may name only a top-tested one.
 */
export const RETURN_PREDICATES = [
  "audit_stamped",
  "status_is",
  "findings_zero",
  "review_clean",
  "no_bugs",
] as const

/** The predicates a `do … until` may name; they test the selector before the body. */
export const TOP_PREDICATES = ["no_work_left"] as const

export const PREDICATES = [...RETURN_PREDICATES, ...TOP_PREDICATES] as const

/** The `on_error` policies a step may carry. */
export const POLICIES = ["stop", "skip", "escalate"] as const

/**
 * The `on_unmet` policies a loop may carry. `abandon` is loop-only: it leaves
 * the current work item the way a step-level `skip` does, where `skip` on a
 * loop only exits the loop and lets the rest of the item's steps run.
 */
export const LOOP_POLICIES = ["stop", "skip", "escalate", "abandon"] as const

export interface StepNode {
  readonly kind: "step"
  readonly id: string
  readonly verb: Verb
  readonly skill: string | null
  readonly args: readonly string[]
  readonly on_error: string
  /** A duration string such as `45m`; the parser always fills it. */
  readonly bound: string
}

/** The shells a `command` statement may select. */
export const COMMAND_SHELLS = ["sh", "bash", "zsh"] as const

export type CommandShell = (typeof COMMAND_SHELLS)[number]

/**
 * A direct shell `command` statement. It runs in the runtime with no child
 * session, unlike a `step`, and carries its own shell, working directory,
 * policy, and bound.
 */
export interface CommandNode {
  readonly kind: "command"
  readonly id: string
  readonly shell: string
  /** Omitted means the execution root; the runtime records it as `.`. */
  readonly cwd?: string
  readonly command: string
  readonly on_error: string
  /** A duration string such as `45m`; the parser always fills it. */
  readonly bound: string
}

export interface AskNode {
  readonly kind: "ask"
  readonly id: string
  readonly text: string
}

export interface CheckpointNode {
  readonly kind: "checkpoint"
  readonly id: string
}

export interface ForeachNode {
  readonly kind: "foreach"
  readonly id: string
  readonly selector: Selector
  readonly var: string
  /**
   * How many items of this block may run at once. Omitted means 1, so a spec
   * written before pooling existed keeps its one-child-at-a-time order.
   */
  readonly parallel?: number
  readonly body: readonly MacroNode[]
}

export interface RepeatNode {
  readonly kind: "repeat"
  readonly id: string
  readonly until: string
  readonly max_rounds: number
  readonly on_unmet: string
  readonly body: readonly MacroNode[]
}

/**
 * A top-level `worktree <name> [retain]` block closed by `end`. Its body runs
 * in a dedicated git worktree and branch derived from the name; `retain` keeps
 * the worktree after the block completes.
 */
export interface WorktreeNode {
  readonly kind: "worktree"
  readonly id: string
  readonly name: string
  /** Omitted means the worktree is removed after a clean completion fold. */
  readonly retain?: boolean
  readonly body: readonly MacroNode[]
}

/**
 * A `do` loop. Its body is not pre-expanded: the runtime resolves the selector
 * at the top of every iteration and splices one iteration's instances in.
 */
export interface DoNode {
  readonly kind: "do"
  readonly id: string
  readonly selector: Selector
  readonly var: string
  /** Omitted leaves the loop uncapped; `budget.iterations` is the only ceiling. */
  readonly max_rounds?: number
  readonly on_unmet: string
  readonly until: string
  readonly body: readonly MacroNode[]
}

export type MacroNode =
  | StepNode
  | CommandNode
  | AskNode
  | CheckpointNode
  | ForeachNode
  | RepeatNode
  | DoNode
  | WorktreeNode

/**
 * One declared macro parameter. A parameter with no `default` is required: a
 * run that omits it is refused before its run directory exists.
 */
export interface MacroParam {
  readonly name: string
  readonly default?: string
}

/** The resolved value of every declared parameter, keyed by name. */
export type ParamValues = Readonly<Record<string, string>>

export interface MacroAst {
  readonly name: string
  readonly params: readonly MacroParam[]
  readonly budget: Budget
  readonly body: readonly MacroNode[]
}

/** The parser's whole output: the AST plus the hash of the source it came from. */
export interface ParsedSpec {
  readonly ast: MacroAst
  readonly sourceHash: string
}

/** A line-numbered parse or validation error. */
export interface MacroError {
  readonly line: number
  readonly message: string
}

/** The default budget, applied to every omitted field. */
export const DEFAULT_BUDGET: Budget = {
  iterations: 200,
  wallclock: 8 * 60 * 60 * 1000,
  tokens: null,
  consecutive_errors: 3,
  reminder_minutes: 30,
}

/** The default bound a step carries when its node omits one. */
export const DEFAULT_BOUND = "30m"

const DURATION_UNITS: Readonly<Record<string, number>> = {
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
}

const DURATION_PATTERN = /^(\d+[smhd])+$/

/** Parse a duration such as `30m`, `90s`, or `1h30m` into milliseconds. */
export function parseDuration(value: string): number | null {
  if (!DURATION_PATTERN.test(value)) return null
  let total = 0
  for (const match of value.matchAll(/(\d+)([smhd])/g)) {
    total += Number(match[1]) * DURATION_UNITS[match[2]]
  }
  return total
}

/** Render milliseconds as the shortest canonical duration string. */
export function formatDuration(ms: number): string {
  if (ms <= 0) return "0s"
  const parts: string[] = []
  let rest = ms
  for (const [unit, size] of [
    ["d", DURATION_UNITS.d],
    ["h", DURATION_UNITS.h],
    ["m", DURATION_UNITS.m],
    ["s", DURATION_UNITS.s],
  ] as const) {
    const count = Math.floor(rest / size)
    if (count > 0) {
      parts.push(`${count}${unit}`)
      rest -= count * size
    }
  }
  return parts.join("")
}

/** Whether a policy token is legal. */
export function isPolicy(value: string): boolean {
  if (POLICIES.includes(value as (typeof POLICIES)[number])) return true
  return /^retry\(\d+\)( (stop|skip|escalate))?$/.test(value)
}

/** Whether an `on_unmet` policy token is legal on a loop header. */
export function isLoopPolicy(value: string): boolean {
  return LOOP_POLICIES.includes(value as (typeof LOOP_POLICIES)[number])
}

/** Whether a predicate token is legal. */
export function isPredicate(value: string): boolean {
  if (PREDICATES.includes(value as (typeof PREDICATES)[number])) return true
  return /^status_is\([a-z_]+\)$/.test(value)
}

/** Whether a predicate is top-tested, and therefore legal only on a `do`. */
export function isTopPredicate(value: string): boolean {
  return TOP_PREDICATES.includes(value as (typeof TOP_PREDICATES)[number])
}

/** Whether a predicate is return-tested, and therefore legal only on a `repeat`. */
export function isReturnPredicate(value: string): boolean {
  return isPredicate(value) && !isTopPredicate(value)
}


