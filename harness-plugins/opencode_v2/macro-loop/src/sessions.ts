/**
 * The per-run session index: a small `<runDir>/sessions.json` mapping each
 * live child session id to the run directory and step it was dispatched for.
 * The ticking instance writes it whenever it dispatches a step or fold-conflict
 * resolver and clears an entry at settlement, so session lookups read one small
 * file per run instead of scanning every run's whole `state.json`.
 */

import { existsSync } from "node:fs"
import { join } from "node:path"
import { readJson, writeJsonAtomic } from "./atomic.js"
import type { RunState } from "./state.js"

/** One session's owning run directory and synthetic/real step id. */
export interface SessionIndexEntry {
  readonly runDir: string
  readonly step: string
}

/** The whole per-run index document, keyed by session id. */
export type SessionIndex = Record<string, SessionIndexEntry>

/** The path of one run's session index. */
export function sessionsIndexPath(runDir: string): string {
  return join(runDir, "sessions.json")
}

/**
 * Read one run's session index, or null when the file is absent or unreadable.
 * A null answer tells a lookup to fall back to scanning that run's state.
 */
export function readSessionIndex(runDir: string): SessionIndex | null {
  const path = sessionsIndexPath(runDir)
  if (!existsSync(path)) return null
  const value = readJson<unknown>(path)
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null
  return value as SessionIndex
}

/** Write one run's session index atomically. */
export function writeSessionIndex(runDir: string, index: SessionIndex): void {
  writeJsonAtomic(sessionsIndexPath(runDir), index)
}

/** Whether a synthetic step id names a fold-conflict resolver child. */
export function isResolverStepId(stepId: string): boolean {
  return stepId.endsWith(".fold-resolver")
}

/**
 * Derive and write the index from the run's live records: every dispatched step
 * record and every pending fold-conflict resolver (step-borne or lane-borne).
 * Terminal and settled records drop out, so a settlement clears its entry while
 * leaving the file present to prove the run holds no session.
 */
export function syncSessionIndex(runDir: string, state: RunState): void {
  const index: SessionIndex = {}
  for (const record of Object.values(state.steps)) {
    if (record.status === "dispatched" && record.sessionID !== undefined) {
      index[record.sessionID] = { runDir, step: record.id }
    }
    const resolver = record.foldResolver
    if (
      resolver !== undefined &&
      resolver.status === "pending" &&
      resolver.sessionID !== undefined
    ) {
      index[resolver.sessionID] = { runDir, step: resolver.resolverStep }
    }
  }
  for (const fold of Object.values(state.laneFolds ?? {})) {
    const resolver = fold.resolver
    if (
      resolver !== undefined &&
      resolver.status === "pending" &&
      resolver.sessionID !== undefined
    ) {
      index[resolver.sessionID] = { runDir, step: resolver.resolverStep }
    }
  }
  writeSessionIndex(runDir, index)
}

/** Whether a raw index value is shaped like an entry. */
export function isSessionIndexEntry(value: unknown): value is SessionIndexEntry {
  if (typeof value !== "object" || value === null) return false
  const entry = value as { runDir?: unknown; step?: unknown }
  return typeof entry.runDir === "string" && typeof entry.step === "string"
}

/**
 * Validate an index entry against its run's state by kind: a step entry is
 * valid when the named step is dispatched with the matching session; a resolver
 * entry when a step-borne or lane-borne resolver carries that resolverStep,
 * is pending, and matches the session. Anything else is invalid and the caller
 * falls back to scanning this run's state.
 */
export function validateSessionEntry(
  state: RunState,
  sessionID: string,
  entry: SessionIndexEntry,
): "step" | "resolver" | "invalid" {
  if (!isResolverStepId(entry.step)) {
    const record = state.steps[entry.step]
    if (
      record !== undefined &&
      record.status === "dispatched" &&
      record.sessionID === sessionID
    ) {
      return "step"
    }
    return "invalid"
  }
  for (const record of Object.values(state.steps)) {
    const resolver = record.foldResolver
    if (
      resolver !== undefined &&
      resolver.resolverStep === entry.step &&
      resolver.status === "pending" &&
      resolver.sessionID === sessionID
    ) {
      return "resolver"
    }
  }
  for (const fold of Object.values(state.laneFolds ?? {})) {
    const resolver = fold.resolver
    if (
      resolver !== undefined &&
      resolver.resolverStep === entry.step &&
      resolver.status === "pending" &&
      resolver.sessionID === sessionID
    ) {
      return "resolver"
    }
  }
  return "invalid"
}
