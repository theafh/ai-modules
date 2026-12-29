/**
 * The pure child-state mapping the plugin's `state` seam builds over one
 * session-history read. `childIdleError` selects the child's own idle error
 * text; `childActivity` derives the compact activity summary; `childStateFrom`
 * folds those, the session-history shell read, the hook flags, the
 * cross-location marker, and the session-tree result into one `ChildState`. All
 * helpers are pure, so a deterministic test drives them without constructing
 * the plugin setup closure.
 */

import {
  backgroundDecision,
  sessionShellRunning,
  type BackgroundMarkerState,
} from "./background.js"
import type { ChildState } from "./deps.js"
import type { ActivitySummary } from "./state.js"

/** The byte cap on a persisted activity summary's JSON serialization. */
export const ACTIVITY_SUMMARY_LIMIT_BYTES = 1024

/** The maximum code points an activity excerpt keeps before the byte cap runs. */
export const ACTIVITY_EXCERPT_MAX_CHARS = 200

const utf8 = new TextEncoder()

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null
}

function finiteTime(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function createdOf(record: Record<string, unknown>): number | null {
  const time = recordOf(record.time)
  return time === null ? null : finiteTime(time.created)
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

function truncateChars(text: string, max: number): string {
  const chars = Array.from(text)
  return chars.length <= max ? text : chars.slice(0, max).join("")
}

/** The raw user/assistant text one entry yields, never tool output or reasoning. */
function entryExcerptText(entry: Record<string, unknown>): string {
  if (entry.type === "user") {
    return typeof entry.text === "string" ? entry.text : ""
  }
  if (entry.type === "assistant") {
    const content = Array.isArray(entry.content) ? entry.content : []
    const parts: string[] = []
    for (const rawPart of content) {
      const part = recordOf(rawPart)
      if (part === null || part.type !== "text") continue
      if (typeof part.text === "string") parts.push(part.text)
    }
    return parts.join(" ")
  }
  return ""
}

/**
 * Cap an activity summary so its JSON-serialized UTF-8 byte length stays within
 * `ACTIVITY_SUMMARY_LIMIT_BYTES`. The excerpt's 200-character cap applies first;
 * characters then drop from the excerpt's end and, once it is empty, from the
 * tool's end, keeping `at` and the object keys intact.
 */
export function capActivitySummary(summary: ActivitySummary): ActivitySummary {
  let excerpt = truncateChars(summary.excerpt, ACTIVITY_EXCERPT_MAX_CHARS)
  let tool = summary.tool
  const bytes = (candidateTool: string | null, candidateExcerpt: string): number =>
    utf8.encode(
      JSON.stringify({ at: summary.at, tool: candidateTool, excerpt: candidateExcerpt }),
    ).length
  if (bytes(tool, excerpt) > ACTIVITY_SUMMARY_LIMIT_BYTES && excerpt.length > 0) {
    const chars = Array.from(excerpt)
    while (
      chars.length > 0 &&
      bytes(tool, chars.join("")) > ACTIVITY_SUMMARY_LIMIT_BYTES
    ) {
      chars.pop()
    }
    excerpt = chars.join("")
  }
  if (bytes(tool, excerpt) > ACTIVITY_SUMMARY_LIMIT_BYTES && tool !== null && tool.length > 0) {
    const chars = Array.from(tool)
    let low = 0
    let high = chars.length
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      const candidate = chars.slice(0, mid).join("")
      if (bytes(candidate, excerpt) <= ACTIVITY_SUMMARY_LIMIT_BYTES) low = mid
      else high = mid - 1
    }
    tool = chars.slice(0, low).join("")
  }
  return { at: summary.at, tool, excerpt }
}

/**
 * Derive the compact activity summary from a session history: the latest finite
 * `time.created` across entries and content parts, the last tool or shell match
 * in history order, and the latest user/assistant message text, collapsed and
 * capped. A non-array or unreadable history yields the empty summary.
 */
export function childActivity(history: unknown): ActivitySummary {
  if (!Array.isArray(history)) return { at: null, tool: null, excerpt: "" }
  let at: number | null = null
  let tool: string | null = null
  let excerpt = ""
  const bump = (value: number | null): void => {
    if (value !== null && (at === null || value > at)) at = value
  }
  for (const rawEntry of history) {
    const entry = recordOf(rawEntry)
    if (entry === null) continue
    const entryCreated = createdOf(entry)
    bump(entryCreated)
    const content = Array.isArray(entry.content) ? entry.content : []
    for (const rawPart of content) {
      const part = recordOf(rawPart)
      if (part === null) continue
      bump(createdOf(part) ?? entryCreated)
      if (part.type === "tool" && typeof part.name === "string") tool = part.name
    }
    if (entry.type === "shell") tool = "shell"
    const candidate = collapseWhitespace(entryExcerptText(entry))
    if (candidate.length > 0) excerpt = truncateChars(candidate, ACTIVITY_EXCERPT_MAX_CHARS)
  }
  return capActivitySummary({ at, tool, excerpt })
}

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
    activity: childActivity(input.history),
  }
}
