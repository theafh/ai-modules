/**
 * The runtime seam: the clock, the child spawner, and the run-root access the
 * tick takes as arguments. The plugin wires the real implementations; the test
 * harness injects fakes, so no deterministic suite touches a real session, the
 * real timer, or the real clock.
 */

import type { CommandChild } from "./command-capture.js"
import type { MacroRoots } from "./macros.js"
import type { Registry } from "./registry.js"
import type { ActivitySummary } from "./state.js"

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

/**
 * A child session's liveness, as its own session record reports it. `idleAt` is
 * the end of the session's previous execution and keeps that value while a new
 * execution runs, so a session is currently idle only when `idleAt` is set and
 * is not older than `busyAt`. `background` reports the child's own shells that
 * were still running at its last idle, and `backgroundObserved` says whether the
 * idle hook has reported that session at all: a session the hook never saw
 * cannot be cleared by a definite-empty observation. `liveDescendant` is the
 * tri-state session-tree read: `true` means a subagent still runs, `false` a
 * definite empty read, and `null` an unreadable tree, which keeps the step held
 * rather than treating it as idle. `idleError` is the latest idle message's
 * error text, or null when no idle message carried one or the history was
 * unreadable, so a lost return can still be classified by the child's own error.
 */
export interface ChildState {
  readonly outcome: "succeeded" | "failed" | "interrupted" | null
  readonly idleAt: number | null
  readonly busyAt: number | null
  readonly background: boolean
  readonly backgroundObserved: boolean
  readonly liveDescendant: boolean | null
  readonly idleError: string | null
  /** The compact, capped activity summary read from the history, when provided. */
  readonly activity?: ActivitySummary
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
  /**
   * The session's direct child sessions, or `null` when the tree cannot be
   * read. Optional so a fake or caller that does not model the seam stays
   * valid; an absent method reads as no descendants. The runtime walks this
   * tree so a dispatched session's usage includes its nested subagent sessions.
   */
  descendants?(
    input: { sessionID: string },
  ): Promise<ReadonlyArray<{ id: string }> | null>
  /**
   * The session's liveness, or `null` when it is unreadable. A `null` read
   * leaves the step bound as the only limit on a child that never returns. The
   * `runDir` is the run being ticked, so a cross-location background marker is
   * read from that run rather than from the ticking instance's own repo.
   */
  state(input: { sessionID: string; runDir: string }): Promise<ChildState | null>
  /**
   * Whether the session is waiting on a host question prompt. Optional so a
   * fake or caller that does not model the seam stays valid; an absent method
   * reads as `false`, so the bound applies as it did before.
   */
  questionPending?(input: { sessionID: string }): Promise<boolean>
  /**
   * Mark an abandoned child's session archived at the host, so its restart-resume
   * sweep skips it. Optional for the same reason as `questionPending`: the
   * `nullDeps` spawner in the CLI stays type-valid. A failed archive falls back
   * to `removeSession`.
   */
  archiveSession?(input: { sessionID: string; archived: boolean }): Promise<void>
  /** Remove an abandoned child's session when archiving it is unavailable. */
  removeSession?(input: { sessionID: string }): Promise<void>
}

/**
 * Whether a session's pending permission requests include the host's built-in
 * `question` action. The host returns the request list directly, with no
 * `.data` wrapper. Any other action, an empty list, and a read that throws all
 * read as no question, so a permission wait for a shell or edit approval never
 * pauses a step's bound.
 */
export async function questionPendingFrom(
  read: () => Promise<ReadonlyArray<{ action?: string }>>,
): Promise<boolean> {
  try {
    const requests = await read()
    return requests.some((request) => request.action === "question")
  } catch {
    return false
  }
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
  /** The cross-repository run registry; absent skips publishing and pruning. */
  registry?: Registry
  /**
   * Whether one run is being ticked in supervise-only mode. Absent reads as
   * false, so every existing caller keeps normal dispatch. The predicate gates
   * the tick's re-dispatch paths and the single `spawner.create` call.
   * `dispatchedAt` is the record's dispatch instant: the mode covers only the
   * children the run already carried when this instance claimed it, so a record
   * dispatched afterwards is this instance's own child and reads false.
   */
  superviseOnly?(runDir: string, dispatchedAt?: number): boolean
  /**
   * Test seam: read a process's start time. Absent uses the default `ps`
   * lookup, so tests can supply start times without real processes.
   */
  processStartTime?(pid: number): Promise<number | null>
  /**
   * Test seam: signal a recorded command's process group by its positive pid.
   * Absent uses `process.kill(-pid, signal)`, so tests can observe or fail a
   * kill without a real process group.
   */
  killProcessGroup?(pid: number, signal: NodeJS.Signals): void
  /**
   * Test seam: spawn a command child. Absent uses the default shell spawner
   * with the resolved executable path, cwd, and single `-c` argument.
   */
  spawnCommand?(input: {
    readonly shell: string
    readonly shellPath: string
    readonly command: string
    readonly cwd: string
  }): CommandChild
}
