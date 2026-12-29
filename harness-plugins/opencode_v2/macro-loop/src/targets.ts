/**
 * Child-session target resolution shared by the service, the tick's control
 * application, and the plugin entry. One accepted target set decides which
 * sessions a return, a control message, or a session lookup may name: a step
 * record with `status === "dispatched"` carrying that session, or a pending
 * fold-conflict or lane-fold resolver carrying it.
 */

import { readdirSync, statSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { repoIdentity } from "./run.js"
import {
  isSessionIndexEntry,
  readSessionIndex,
  validateSessionEntry,
} from "./sessions.js"
import { mailboxPath, readState, runRootOf, type RunState } from "./state.js"

/** The dispatched step a child's `macro_return` call resolves to. */
export interface ReturnTarget {
  readonly runDir: string
  readonly step: string
  readonly returnPath: string
  /** The active attempt for a step-record target; absent for a fold resolver. */
  readonly attempt?: number
}

/** Every subdirectory under one run root, without reading any run's state. */
export function runDirsIn(root: string): string[] {
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return []
  }
  const runs: string[] = []
  for (const entry of entries) {
    const runDir = join(root, entry)
    try {
      if (statSync(runDir).isDirectory()) runs.push(runDir)
    } catch {
      continue
    }
  }
  return runs
}

/**
 * Every run root that can hold a step this session belongs to. A lane child is
 * spawned with its lane worktree as the directory (`repoOf`), so its plugin
 * instance sees `<lane>/.macro-loop`, which never exists; the run lives in the
 * main checkout, reachable from the worktree's shared git common directory and
 * from the `.macro-loop` ancestor of the lane path (`<runDir>/lanes/<key>`).
 */
export function runRootsFor(repo: string): string[] {
  const roots = new Set<string>([runRootOf(repo)])
  // A worktree's identity is its main repository's git common directory, so its
  // parent is the main checkout. Outside git the identity is the directory
  // itself, and a run root already covers it.
  const identity = repoIdentity(repo)
  if (identity !== resolve(repo)) roots.add(runRootOf(dirname(identity)))
  let dir = resolve(repo)
  for (;;) {
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
    if (basename(dir) === ".macro-loop") roots.add(dir)
  }
  return [...roots]
}

/** Scan one run's state for the return target carrying this session. */
function returnTargetInState(
  runDir: string,
  state: RunState,
  sessionID: string,
): ReturnTarget | null {
  for (const record of Object.values(state.steps)) {
    if (record.status === "dispatched" && record.sessionID === sessionID) {
      return { runDir, step: record.id, returnPath: record.returnPath, attempt: record.attempts }
    }
    const resolver = record.foldResolver
    if (
      resolver !== undefined &&
      resolver.status === "pending" &&
      resolver.sessionID === sessionID
    ) {
      return {
        runDir,
        step: resolver.resolverStep,
        returnPath: mailboxPath(runDir, resolver.resolverStep),
      }
    }
  }
  for (const fold of Object.values(state.laneFolds ?? {})) {
    const resolver = fold.resolver
    if (
      resolver !== undefined &&
      resolver.status === "pending" &&
      resolver.sessionID === sessionID
    ) {
      return {
        runDir,
        step: resolver.resolverStep,
        returnPath: mailboxPath(runDir, resolver.resolverStep),
      }
    }
  }
  return null
}

export function findReturnTarget(
  repo: string,
  service: { runDirs(): string[]; candidateRunDirs?(): string[] },
  sessionID: string,
): ReturnTarget | null {
  // Candidate directories are enumerated without reading any run's state; each
  // run's session index decides whether its state needs to be read at all.
  const dirs = new Set(service.candidateRunDirs?.() ?? service.runDirs())
  for (const root of runRootsFor(repo)) {
    for (const runDir of runDirsIn(root)) dirs.add(runDir)
  }
  for (const runDir of dirs) {
    const index = readSessionIndex(runDir)
    if (index === null) {
      const state = readState(runDir)
      if (!state) continue
      const found = returnTargetInState(runDir, state, sessionID)
      if (found !== null) return found
      continue
    }
    const indexed = index[sessionID]
    if (indexed === undefined) continue
    const state = readState(runDir)
    if (!state) continue
    if (isSessionIndexEntry(indexed)) {
      const kind = validateSessionEntry(state, sessionID, indexed)
      if (kind === "step") {
        const record = state.steps[indexed.step]
        if (record !== undefined) {
          return { runDir, step: record.id, returnPath: record.returnPath, attempt: record.attempts }
        }
      } else if (kind === "resolver") {
        return {
          runDir,
          step: indexed.step,
          returnPath: mailboxPath(runDir, indexed.step),
        }
      }
    }
    const found = returnTargetInState(runDir, state, sessionID)
    if (found !== null) return found
  }
  return null
}

/** A live child target a control message may name in one run's state. */
export interface MessageTarget {
  readonly step: string
}

/**
 * The accepted message target for a session in one run's state: a dispatched
 * step record carrying the session, or a pending fold-conflict or lane-fold
 * resolver carrying it. Any other target is null.
 */
export function messageTargetInState(state: RunState, sessionID: string): MessageTarget | null {
  for (const record of Object.values(state.steps)) {
    if (record.status === "dispatched" && record.sessionID === sessionID) {
      return { step: record.id }
    }
    const resolver = record.foldResolver
    if (
      resolver !== undefined &&
      resolver.status === "pending" &&
      resolver.sessionID === sessionID
    ) {
      return { step: resolver.resolverStep }
    }
  }
  for (const fold of Object.values(state.laneFolds ?? {})) {
    const resolver = fold.resolver
    if (
      resolver !== undefined &&
      resolver.status === "pending" &&
      resolver.sessionID === sessionID
    ) {
      return { step: resolver.resolverStep }
    }
  }
  return null
}

/** A session recorded on a non-accepted step or resolver in one run's state. */
export interface SessionRecord {
  readonly kind: "step" | "resolver"
  readonly step: string
  readonly status: string
}

/** Find the first step or resolver record that carries this session, live or not. */
export function sessionRecordInState(state: RunState, sessionID: string): SessionRecord | null {
  for (const record of Object.values(state.steps)) {
    if (record.sessionID === sessionID) {
      return { kind: "step", step: record.id, status: record.status }
    }
    const resolver = record.foldResolver
    if (resolver !== undefined && resolver.sessionID === sessionID) {
      return { kind: "resolver", step: resolver.resolverStep, status: resolver.status }
    }
  }
  for (const fold of Object.values(state.laneFolds ?? {})) {
    const resolver = fold.resolver
    if (resolver !== undefined && resolver.sessionID === sessionID) {
      return { kind: "resolver", step: resolver.resolverStep, status: resolver.status }
    }
  }
  return null
}
