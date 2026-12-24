/**
 * The pure child-state mapping the plugin's `state` seam builds over one
 * session-history read. `childIdleError` selects the child's own idle error
 * text; `childStateFrom` folds that text, the session-history shell read, the
 * hook flags, the cross-location marker, and the session-tree result into one
 * `ChildState`. Both helpers are pure, so a deterministic test drives them
 * without constructing the plugin setup closure.
 */

import {
  backgroundDecision,
  sessionShellRunning,
  type BackgroundMarkerState,
} from "./background.js"
import type { ChildState } from "./deps.js"

/** The inputs `childStateFrom` reads, including the one history read. */
export interface ChildStateInput {
  /** The session history from `ctx.session.context`, or null when the read rejected. */
  readonly history: unknown
  readonly outcome: "succeeded" | "failed" | "interrupted" | null
  readonly idleAt: number | null
  readonly busyAt: number | null
  /** The session-tree result: true, definite empty false, or unreadable null. */
  readonly live: boolean | null
  /** Whether the idle hook's in-memory set holds this session. */
  readonly hookBackground: boolean
  /** Whether the idle hook has reported this session at all. */
  readonly hookObserved: boolean
  /** The cross-location background marker state for this session. */
  readonly marker: BackgroundMarkerState
}

/**
 * The latest `type: "idle"` message's `error?.message`, or null when no idle
 * message is present, the latest idle message carries no error, or the history
 * is unreadable. An earlier idle error never wins over a later errorless idle.
 */
export function childIdleError(history: unknown): string | null {
  if (!Array.isArray(history)) return null
  let message: string | null = null
  for (const entry of history) {
    if (typeof entry !== "object" || entry === null) continue
    const record = entry as { type?: unknown; error?: unknown }
    if (record.type !== "idle") continue
    const error =
      typeof record.error === "object" && record.error !== null
        ? (record.error as { message?: unknown }).message
        : undefined
    message = typeof error === "string" ? error : null
  }
  return message
}

/**
 * Map the session record, the one session-history read, the hook flags, the
 * marker, and the session-tree result into `ChildState`. The same history feeds
 * both the running-shell background read and the idle-error selection, so the
 * seam issues one history read.
 */
export function childStateFrom(input: ChildStateInput): ChildState {
  const shellRunning = sessionShellRunning(input.history)
  const decision = backgroundDecision({
    hookBackground: input.hookBackground || shellRunning === true,
    hookObserved: input.hookObserved || shellRunning !== null,
    live: input.live,
    marker: input.marker,
  })
  return {
    outcome: input.outcome,
    idleAt: input.idleAt,
    busyAt: input.busyAt,
    background: decision.background,
    backgroundObserved: decision.backgroundObserved,
    liveDescendant: input.live,
    idleError: childIdleError(input.history),
  }
}
