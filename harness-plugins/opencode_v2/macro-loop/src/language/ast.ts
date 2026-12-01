/**
 * The canonical AST the macro parser produces and the runtime executes.
 *
 * A macro is one `macro <name>` line, an optional `budget` line, and a body of
 * `foreach`, `repeat`, `step`, `ask`, and `checkpoint` nodes. Every node carries
 * an `id` assigned in document order (`s1`, `s2`, …); the runtime derives its
 * step-instance key from that id plus the execution frame.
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
  readonly kind: "tasks" | "files" | "git"
  readonly args: Readonly<Record<string, string>>
}

/** The verbs a `step` may name, plus the `custom` escape. */
export const VERBS = [
  "select",
  "check",
  "implement",
  "audit",
  "fix",
  "review",
  "commit",
  "push",
  "finish",
  "custom",
] as const

export type Verb = (typeof VERBS)[number]

/** The skill each verb runs; `push` runs git directly and `custom` names its own. */
export const VERB_SKILL: Readonly<Record<Exclude<Verb, "custom">, string | null>> = {
  select: "task_select",
  check: "task_check",
  implement: "task_implement",
  audit: "task_audit",
  fix: "task_fix",
  finish: "task_finish",
  review: "git_auto_review",
  commit: "git_commit",
  push: null,
}

/** The named tests a `repeat … until` may carry. */
export const PREDICATES = [
  "audit_stamped",
  "status_is",
  "findings_zero",
  "review_clean",
  "no_bugs",
] as const

/** The error/unmet policies a step or repeat may carry. */
export const POLICIES = ["stop", "skip", "escalate", "retry"] as const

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

export type MacroNode = StepNode | AskNode | CheckpointNode | ForeachNode | RepeatNode

export interface MacroAst {
  readonly name: string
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

/** Whether a predicate token is legal. */
export function isPredicate(value: string): boolean {
  if (PREDICATES.includes(value as (typeof PREDICATES)[number])) return true
  return /^status_is\([a-z_]+\)$/.test(value)
}

/** The `retry(n)` cap a policy declares, or 0 when it declares none. */
export function retryCap(policy: string): number {
  const match = /^retry\((\d+)\)/.exec(policy)
  return match ? Number(match[1]) : 0
}
