/**
 * The runtime seam: the clock, the child spawner, and the run-root access the
 * tick takes as arguments. The plugin wires the real implementations; the test
 * harness injects fakes, so no deterministic suite touches a real session, the
 * real timer, or the real clock.
 */

import type { MacroRoots } from "./macros.js"

/** The time source the tick reads. */
export interface Clock {
  now(): number
}

/**
 * The token categories a session's usage reports. Every category is optional so
 * a provider or API version that omits one still yields a usable total.
 */
export interface SessionUsage {
  readonly input?: number
  readonly output?: number
  readonly reasoning?: number
  readonly cache?: {
    readonly read?: number
    readonly write?: number
  }
}

/**
 * The one token quantity this package counts: the sum of a session's
 * assistant-message usage categories, with any category the API does not report
 * counting as 0. The `usage` read, `countTokens`, and the run total
 * `spentTokens` all carry this number; no site redefines it.
 */
export function usageTokens(usage: SessionUsage | null | undefined): number {
  const category = (value: number | undefined): number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0
  if (!usage) return 0
  return (
    category(usage.input) +
    category(usage.output) +
    category(usage.reasoning) +
    category(usage.cache?.read) +
    category(usage.cache?.write)
  )
}

/** The child-session operations the runtime drives. */
export interface ChildSpawner {
  create(input: { agent: string; directory: string }): Promise<string>
  prompt(input: { sessionID: string; text: string }): Promise<void>
  interrupt(input: { sessionID: string }): Promise<void>
  /**
   * The session's measured token usage, or `null` when it is unreadable. The
   * runtime falls back to the child's self-reported count on `null`.
   */
  usage(input: { sessionID: string }): Promise<{ tokens: number } | null>
}

/** Everything the tick needs, injected so tests replace each part. */
export interface RuntimeDeps {
  readonly clock: Clock
  readonly spawner: ChildSpawner
  /** The `.macro-loop` root for a repository. */
  runRoot(repo: string): string
  /** Whether the run's child agent exists; the plugin checks before dispatch. */
  agentExists?(name: string): Promise<boolean>
  /** The user, repo, and shipped macro store roots for a repository. */
  macroRoots?(repo: string): MacroRoots
}
