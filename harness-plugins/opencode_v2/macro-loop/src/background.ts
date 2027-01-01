/**
 * The background decision and its cross-location marker.
 *
 * Background work reaches the ticking instance from three sources: the idle
 * hook's in-memory set, the child session's own history (a running `shell` job
 * the hook missed), and the cross-location marker. The host runs one plugin
 * instance per location, so a lane child works in its lane worktree while the
 * run is ticked by the main checkout's instance; the hook's in-memory set
 * cannot reach that reader. The hook therefore writes a small marker under the
 * run directory keyed by the child session id, and the ticking instance reads
 * it into the same background decision as the hook set, the session-history
 * shell read, and the session-tree result.
 *
 * A marker carries the server's pid and process start time. A reader ignores a
 * marker written by a different process, so a file left by a previous server
 * cannot hold a step to its bound after a restart. The same process-start-time
 * boundary ignores a shell part in the session history that predates this
 * process. The hook writes only its own marker files, never `state.json`,
 * because the tick owns the whole-document write.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  isSessionIndexEntry,
  readSessionIndex,
  validateSessionEntry,
} from "./sessions.js"
import { readState, type RunState } from "./state.js"

/** The process that wrote a marker: its pid and start instant. */
export interface ProcessIdentity {
  readonly pid: number
  readonly startedAt: number
}

/**
 * The process start instant, computed once so a write and a read in the same
 * process compare equal even while the clock advances.
 */
const PROCESS_STARTED_AT = Math.round(Date.now() - process.uptime() * 1000)

/** This server process's identity. */
export function processIdentity(): ProcessIdentity {
  return { pid: process.pid, startedAt: PROCESS_STARTED_AT }
}

/** The marker path for one child session under a run directory. */
export function backgroundMarkerPath(runDir: string, sessionID: string): string {
  return join(runDir, "background", `${sessionID}.json`)
}

/** Write a session's background marker, creating the marker directory. */
export function writeBackgroundMarker(
  runDir: string,
  sessionID: string,
  identity: ProcessIdentity = processIdentity(),
): void {
  const path = backgroundMarkerPath(runDir, sessionID)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ session: sessionID, ...identity }))
}

/** Remove a session's background marker, if one exists. */
export function clearBackgroundMarker(runDir: string, sessionID: string): void {
  const path = backgroundMarkerPath(runDir, sessionID)
  if (existsSync(path)) rmSync(path, { force: true })
}

/**
 * What the marker on disk says about a session:
 *
 * - `active`: a marker written by this process reports background work.
 * - `clear`: no marker exists, or the marker belongs to another process, so it
 *   reports no background work and the absence is a definite observation.
 * - `unknown`: the run directory could not be resolved, or the marker is
 *   unreadable, so the reader keeps the hook-based state instead of clearing it.
 */
export type BackgroundMarkerState = "active" | "clear" | "unknown"

/** Read a session's marker, ignoring one written by another process. */
export function readBackgroundMarker(
  runDir: string | null,
  sessionID: string,
  identity: ProcessIdentity = processIdentity(),
): BackgroundMarkerState {
  if (runDir === null) return "unknown"
  const path = backgroundMarkerPath(runDir, sessionID)
  let raw: string
  try {
    raw = readFileSync(path, "utf8")
  } catch (error) {
    // A missing marker is a definite absence. Any other read failure leaves the
    // marker unreadable, so the reader keeps the hook-based state instead of
    // clearing it on an observation it could not make.
    if ((error as { code?: string }).code === "ENOENT") return "clear"
    return "unknown"
  }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return "unknown"
  }
  if (typeof value !== "object" || value === null) return "unknown"
  const marker = value as Partial<ProcessIdentity>
  if (marker.pid !== identity.pid || marker.startedAt !== identity.startedAt) return "clear"
  return "active"
}

/** The one background decision every reader computes. */
export interface BackgroundDecision {
  readonly background: boolean
  readonly backgroundObserved: boolean
}

/**
 * Combine the observations into the child state's two background flags: the
 * hook's own record, the session-history shell read (a running `shell` message
 * or assistant `tool` part), and the cross-location marker. The session-tree
 * result is deliberately not folded in here: it is a separate `liveDescendant`
 * fact, so a reader can tell a definite empty tree from a held one and the
 * nudge never claims more than the runtime actually observed.
 */
export function backgroundDecision(input: {
  readonly hookBackground: boolean
  readonly hookObserved: boolean
  readonly live: boolean | null
  readonly marker: BackgroundMarkerState
}): BackgroundDecision {
  return {
    background: input.hookBackground || input.marker === "active",
    backgroundObserved:
      input.hookObserved || input.live !== null || input.marker !== "unknown",
  }
}

/** A message or tool part's creation instant, when it carries a finite one. */
function createdAtOf(value: unknown): number | null {
  if (typeof value !== "object" || value === null) return null
  const time = (value as { time?: unknown }).time
  if (typeof time !== "object" || time === null) return null
  const created = (time as { created?: unknown }).created
  return typeof created === "number" && Number.isFinite(created) ? created : null
}

/** A part with no readable creation instant cannot be shown to predate this process. */
function isCurrentShellPart(createdAt: number | null, startedAt: number): boolean {
  return createdAt === null || createdAt >= startedAt
}

/** Top-level shell-message statuses that mean the shell job has ended. */
const TERMINAL_SHELL_STATUSES = new Set(["exited", "timeout", "killed"])

/** Synthetic background-result `metadata.state` values that mean the job ended. */
const TERMINAL_SYNTHETIC_SHELL_STATES = new Set([
  "completed",
  "failed",
  "cancelled",
  "timeout",
  "killed",
])

/**
 * Read a session's history for a shell job that is still running.
 *
 * Three shapes count: a `type: "shell"` session message whose top-level
 * `status` is `running`, an assistant `type: "tool"` part named `shell` whose
 * `state.status` is `running`, and a backgrounded shell tool part that the
 * host records with `state.status` completed while `state.metadata.status` is
 * still `running` for its `state.metadata.shellID`. A backgrounded shell is
 * treated as completed once the history carries either completion shape for
 * the same `shellID`: a `type: "shell"` message with a terminal top-level
 * `status` (`exited`, `timeout`, or `killed`), matched anywhere in the history
 * because the host mutates the shell message in place when the shell ends, or
 * a `type: "synthetic"` background-result message whose `metadata` carries
 * `source: "shell"`, that `shellID`, and a terminal `state` (the host emits
 * `completed`; a missing or non-terminal `state` is not a completion). A shell
 * that predates this process's start is ignored under the same
 * process-start-time boundary that ignores a previous process's background
 * marker, so a shell that outlives a server restart is not held to the bound.
 *
 * Returns `null` for an unreadable history, `false` for a readable history with
 * no running shell job, and `true` for one with a running shell job.
 */
export function sessionShellRunning(
  history: unknown,
  identity: ProcessIdentity = processIdentity(),
): boolean | null {
  if (!Array.isArray(history)) return null
  const completedShellIDs = new Set<string>()
  for (const message of history) {
    if (typeof message !== "object" || message === null) continue
    const record = message as {
      type?: unknown
      status?: unknown
      shellID?: unknown
      metadata?: unknown
    }
    if (
      record.type === "shell" &&
      typeof record.status === "string" &&
      TERMINAL_SHELL_STATUSES.has(record.status) &&
      typeof record.shellID === "string"
    ) {
      completedShellIDs.add(record.shellID)
    }
    if (
      record.type === "synthetic" &&
      typeof record.metadata === "object" &&
      record.metadata !== null
    ) {
      const metadata = record.metadata as {
        source?: unknown
        shellID?: unknown
        state?: unknown
      }
      if (
        metadata.source === "shell" &&
        typeof metadata.shellID === "string" &&
        typeof metadata.state === "string" &&
        TERMINAL_SYNTHETIC_SHELL_STATES.has(metadata.state)
      ) {
        completedShellIDs.add(metadata.shellID)
      }
    }
  }
  for (const message of history) {
    if (typeof message !== "object" || message === null) continue
    const record = message as {
      type?: unknown
      status?: unknown
      content?: unknown
    }
    if (
      record.type === "shell" &&
      record.status === "running" &&
      isCurrentShellPart(createdAtOf(record), identity.startedAt)
    ) {
      return true
    }
    if (record.type !== "assistant" || !Array.isArray(record.content)) continue
    const messageCreated = createdAtOf(record)
    for (const part of record.content) {
      if (typeof part !== "object" || part === null) continue
      const tool = part as {
        type?: unknown
        name?: unknown
        state?: unknown
      }
      if (tool.type !== "tool" || tool.name !== "shell") continue
      if (typeof tool.state !== "object" || tool.state === null) continue
      const state = tool.state as { status?: unknown; metadata?: unknown }
      const partCreated = createdAtOf(tool) ?? messageCreated
      if (state.status === "running") {
        if (isCurrentShellPart(partCreated, identity.startedAt)) return true
        continue
      }
      if (typeof state.metadata !== "object" || state.metadata === null) continue
      const metadata = state.metadata as { status?: unknown; shellID?: unknown }
      if (metadata.status !== "running") continue
      const shellCompleted =
        typeof metadata.shellID === "string" && completedShellIDs.has(metadata.shellID)
      if (!shellCompleted && isCurrentShellPart(partCreated, identity.startedAt)) {
        return true
      }
    }
  }
  return false
}

/** Scan one run's state for any record carrying the session. */
function scanStateForSession(state: RunState, sessionID: string): boolean {
  return Object.values(state.steps).some((record) => record.sessionID === sessionID)
}

/**
 * The run directory that carries a step record for this session. A lane
 * instance scans the run roots behind `runRootsFor(repo)` so it finds the main
 * checkout's run, not a nonexistent `.macro-loop` in its own worktree.
 *
 * Each run's small `sessions.json` index answers first. A run whose index is
 * absent, or whose entry for the session fails validation for its kind, is
 * scanned through its own `state.json`; a run whose present index holds no
 * entry for the session is not read at all.
 */
export function findRunDirForSession(
  roots: readonly string[],
  sessionID: string,
): string | null {
  for (const root of roots) {
    let entries: string[]
    try {
      entries = readdirSync(root)
    } catch {
      continue
    }
    for (const entry of entries) {
      const runDir = join(root, entry)
      const index = readSessionIndex(runDir)
      if (index === null) {
        const state = readState(runDir)
        if (state !== null && scanStateForSession(state, sessionID)) return runDir
        continue
      }
      const indexed = index[sessionID]
      if (indexed === undefined) continue
      const state = readState(runDir)
      if (state === null) continue
      if (
        isSessionIndexEntry(indexed) &&
        validateSessionEntry(state, sessionID, indexed) !== "invalid"
      ) {
        return runDir
      }
      if (scanStateForSession(state, sessionID)) return runDir
    }
  }
  return null
}
