/**
 * The cross-location background marker.
 *
 * The idle hook is the only reporter of a child's background work, and the host
 * runs one plugin instance per location. A lane child works in its lane
 * worktree while the run is ticked by the main checkout's instance, so the
 * hook's in-memory set cannot reach the reader. The hook therefore writes a
 * small marker under the run directory keyed by the child session id, and the
 * ticking instance reads it into the same background decision as the hook set
 * and the session-tree result.
 *
 * A marker carries the server's pid and process start time. A reader ignores a
 * marker written by a different process, so a file left by a previous server
 * cannot hold a step to its bound after a restart. The hook writes only its own
 * marker files, never `state.json`, because the tick owns the whole-document
 * write.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { readState } from "./state.js"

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
 * hook's own record and the cross-location marker. The session-tree result is
 * deliberately not folded in here: it is a separate `liveDescendant` fact, so a
 * reader can tell a definite empty tree from a held one and the nudge never
 * claims more than the runtime actually observed.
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

/**
 * The run directory that carries a step record for this session. A lane
 * instance scans the run roots behind `runRootsFor(repo)` so it finds the main
 * checkout's run, not a nonexistent `.macro-loop` in its own worktree.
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
      const state = readState(runDir)
      if (!state) continue
      for (const record of Object.values(state.steps)) {
        if (record.sessionID === sessionID) return runDir
      }
    }
  }
  return null
}
