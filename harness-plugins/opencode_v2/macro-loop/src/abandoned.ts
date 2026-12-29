/**
 * The guard for a child session a stopped or bound-overrun run left behind.
 *
 * A stop or a bound overrun records the session it abandons in the run's
 * `abandonedSessions` set and archives it at the host. Archiving is the plugin's half of the guard;
 * whether the host's restart-resume sweep then skips an archived session is
 * OpenCode's policy and stays unverified. For a host that resumes it anyway, the
 * `prompt` hook calls `guardResumedSession` when a prompt is delivered to the
 * session, which interrupts the abandoned child again at that turn's opening and
 * logs `post_stop_resume`.
 */

import { readdirSync } from "node:fs"
import { join } from "node:path"
import type { ChildState, RuntimeDeps } from "./deps.js"
import {
  isSessionIndexEntry,
  readSessionIndex,
  validateSessionEntry,
} from "./sessions.js"
import { appendLog, readState, writeState, type RunState } from "./state.js"

/** The run directory and step whose abandoned set holds a session. */
export interface AbandonedOwner {
  readonly runDir: string
  readonly step: string
  readonly state: RunState
}

/** The abandoned owner recorded in one run's state, or null. */
function ownerFromState(
  runDir: string,
  state: RunState,
  sessionID: string,
): AbandonedOwner | null {
  const abandoned = (state.abandonedSessions ?? []).find(
    (candidate) => candidate.sessionID === sessionID,
  )
  if (abandoned === undefined) return null
  const dispatched = Object.values(state.steps).some(
    (record) => record.status === "dispatched" && record.sessionID === sessionID,
  )
  if (dispatched) return null
  return { runDir, step: abandoned.step, state }
}

/**
 * The run directory whose abandoned set holds the session, or null. The scan
 * runs over every run root, so a child instance in a lane worktree reaches the
 * main checkout's run the way the idle hook does. The run is resolved whatever
 * its status reads: the incident's restart notices arrived while the run read
 * `running`, so a stopped-run key would fire zero times in the case this guard
 * exists to fix. A dispatched record that currently holds the session is live
 * work, not a resumed abandoned child, so that run is skipped.
 *
 * A run is scanned through its `abandonedSessions` whenever its index file is
 * absent, its present index holds no entry for the session, or its index holds
 * an entry that fails validation for its kind. A valid index entry proves the
 * session is live dispatched work, so that run yields no abandoned owner and
 * the lookup continues over the remaining runs; the entry never itself supplies
 * the owner, whose `state` and membership still come from `state.json`.
 */
export function findAbandonedSession(
  roots: readonly string[],
  sessionID: string,
): AbandonedOwner | null {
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
      if (index !== null) {
        const indexed = index[sessionID]
        if (indexed !== undefined && isSessionIndexEntry(indexed)) {
          const state = readState(runDir)
          if (state === null) continue
          if (validateSessionEntry(state, sessionID, indexed) !== "invalid") continue
          const owner = ownerFromState(runDir, state, sessionID)
          if (owner !== null) return owner
          continue
        }
      }
      const state = readState(runDir)
      if (!state) continue
      const owner = ownerFromState(runDir, state, sessionID)
      if (owner !== null) return owner
    }
  }
  return null
}

/**
 * Whether a child state reads as currently busy: it has a busy instant that is
 * later than its last idle instant, or no idle instant at all. A session the host
 * has not resumed reads idle, and the guard leaves it alone.
 */
export function busy(child: ChildState): boolean {
  return child.busyAt !== null && (child.idleAt === null || child.busyAt > child.idleAt)
}

/** The outcome of one interrupt-then-verify attempt on an abandoned child. */
export type InterruptOutcome = "stopped" | "interrupt_failed" | "still_busy" | "unverifiable"

/**
 * Interrupt a child and verify it stopped with one state read, then log the
 * outcome so a post-stop active session stays attributable. A thrown interrupt,
 * a still-busy state, and an unreadable or null state all count as not confirmed
 * stopped; the caller still archives the session, matching the best-effort
 * archive contract.
 */
export async function interruptChild(
  deps: RuntimeDeps,
  runDir: string,
  now: number,
  sessionID: string,
  step: string,
): Promise<InterruptOutcome> {
  let failure: string | null = null
  try {
    await deps.spawner.interrupt({ sessionID })
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  }
  let child: ChildState | null = null
  let readFailed = false
  try {
    child = await deps.spawner.state({ sessionID, runDir })
  } catch {
    child = null
    readFailed = true
  }
  let outcome: InterruptOutcome
  if (failure !== null) outcome = "interrupt_failed"
  else if (child === null) outcome = "unverifiable"
  else if (busy(child)) outcome = "still_busy"
  else outcome = "stopped"
  const record: Record<string, unknown> = {
    event: "child_interrupt",
    session: sessionID,
    step,
    outcome,
  }
  if (failure !== null) record.error = failure
  if (child !== null) {
    record.busyAt = child.busyAt
    record.idleAt = child.idleAt
  }
  if (readFailed) record.stateRead = "failed"
  appendLog(runDir, record, now)
  return outcome
}

/**
 * Interrupt an abandoned child whose session the host resumed, log the
 * observation, and record the measured tokens on the step record. Returns true
 * when it fired. The run's status is neither read as a predicate nor written:
 * membership in the abandoned set plus "no dispatched record holds the session"
 * decides. The handler re-reads the run state after the log so it updates only
 * the step record's `tokens` field and keeps every concurrent write.
 */
export async function guardResumedSession(
  roots: readonly string[],
  sessionID: string,
  deps: RuntimeDeps,
): Promise<boolean> {
  const owner = findAbandonedSession(roots, sessionID)
  if (owner === null) return false
  let child: ChildState | null
  try {
    child = await deps.spawner.state({ sessionID, runDir: owner.runDir })
  } catch {
    child = null
  }
  if (child === null || !busy(child)) return false
  try {
    await deps.spawner.interrupt({ sessionID })
  } catch {
    // The session is already gone; the log line still records the observation.
  }
  let tokens = 0
  try {
    const usage = await deps.spawner.usage({ sessionID })
    tokens = usage?.tokens ?? 0
  } catch {
    tokens = 0
  }
  appendLog(
    owner.runDir,
    { event: "post_stop_resume", session: sessionID, step: owner.step, tokens },
    deps.clock.now(),
  )
  // Re-read rather than writing the pre-await `owner.state` snapshot, which
  // would clobber any concurrent ticker, service, hot-swap, or second-guard
  // write made while the spawner calls awaited. The read, assignment, and write
  // are synchronous with no await between them, so no other in-process writer
  // can interleave.
  const fresh = readState(owner.runDir)
  if (fresh !== null && fresh.steps[owner.step] !== undefined) {
    fresh.steps[owner.step].tokens = tokens
    writeState(owner.runDir, fresh)
  }
  return true
}
