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

/** The child-session operations the runtime drives. */
export interface ChildSpawner {
  create(input: { agent: string; directory: string }): Promise<string>
  prompt(input: { sessionID: string; text: string }): Promise<void>
  interrupt(input: { sessionID: string }): Promise<void>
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
