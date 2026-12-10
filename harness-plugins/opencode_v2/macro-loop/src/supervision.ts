/**
 * Supervise-only re-adoption of stranded runs. A run left `running` by a reload
 * is claimed through an exclusive per-run lease, then ticked in a mode that
 * processes recorded returns, queued answers, reminders, and child settlement
 * but never fails or re-dispatches a step whose child the host may have resumed.
 * The lease keeps two plugin instances in one host process from claiming the
 * same run, and a stale lease or a dead holder lets a later setup take over.
 */

import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { readJson } from "./atomic.js"
import { processAlive, STALE_MS } from "./registry.js"
import { readState } from "./state.js"

/** The lease file a supervising instance writes into the run directory. */
export const LEASE_FILE = "lease.json"

/** One instance's claim on a run directory. */
export interface LeaseRecord {
  readonly pid: number
  readonly token: string
  readonly at: number
}

/** The lease file path for one run directory. */
export function leasePath(runDir: string): string {
  return join(runDir, LEASE_FILE)
}

function isLease(value: unknown): value is LeaseRecord {
  if (typeof value !== "object" || value === null) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.pid === "number" &&
    typeof record.token === "string" &&
    typeof record.at === "number"
  )
}

/** The lease one run directory currently records, or null. */
export function readLease(runDir: string): LeaseRecord | null {
  const parsed = readJson<unknown>(leasePath(runDir))
  return isLease(parsed) ? parsed : null
}

/**
 * Whether a live holder other than `token` holds the run's lease. A lease is
 * stale once its timestamp has not advanced for `STALE_MS`, so a reused pid
 * cannot pin a run forever. A holder pid naming another process is probed with
 * `process.kill(pid, 0)`; a holder pid naming this process is told apart from
 * this instance by its token.
 */
export function leaseHeldByOther(runDir: string, token: string, now: number): boolean {
  const lease = readLease(runDir)
  if (lease === null) return false
  if (now - lease.at > STALE_MS) return false
  if (lease.pid !== process.pid) return processAlive(lease.pid)
  return lease.token !== token
}

function writeLease(runDir: string, token: string, now: number): void {
  writeFileSync(
    leasePath(runDir),
    `${JSON.stringify({ pid: process.pid, token, at: now })}\n`,
  )
}

/**
 * Claim one run directory. The first write uses `O_EXCL`, so two instances in
 * one process cannot both create the lease; an existing lease is taken over
 * only when no live holder owns it, and the takeover writes a temp file and
 * renames it over the old lease so a reader never sees a torn record.
 */
export function acquireLease(runDir: string, token: string, now: number): boolean {
  if (leaseHeldByOther(runDir, token, now)) return false
  try {
    writeFileSync(leasePath(runDir), `${JSON.stringify({ pid: process.pid, token, at: now })}\n`, {
      flag: "wx",
    })
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false
  }
  if (leaseHeldByOther(runDir, token, now)) return false
  const temp = `${leasePath(runDir)}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`
  try {
    writeFileSync(temp, `${JSON.stringify({ pid: process.pid, token, at: now })}\n`)
    renameSync(temp, leasePath(runDir))
    return true
  } catch {
    try {
      unlinkSync(temp)
    } catch {
      // The temp file never existed; the failed claim is the answer.
    }
    return false
  }
}

/** Refresh the lease's timestamp when `token` still holds it, else re-claim. */
export function refreshLease(runDir: string, token: string, now: number): void {
  const lease = readLease(runDir)
  if (lease !== null && lease.pid === process.pid && lease.token === token) {
    writeLease(runDir, token, now)
    return
  }
  acquireLease(runDir, token, now)
}

/** Release the lease when `token` holds it. */
export function releaseLease(runDir: string, token: string): void {
  const lease = readLease(runDir)
  if (lease === null) return
  if (lease.pid !== process.pid || lease.token !== token) return
  try {
    unlinkSync(leasePath(runDir))
  } catch {
    // A lease already removed by a takeover leaves nothing to release.
  }
}

/**
 * The service's supervision state: the runs this instance re-adopted in
 * supervise-only mode, the instant each was claimed, the lease token that
 * distinguishes it from another instance in the same process, and the settle
 * rule that clears the mode once no step still holds a recorded child.
 */
export interface Supervision {
  readonly token: string
  /**
   * Whether `runDir` is supervised and the child named by `dispatchedAt` was
   * already dispatched when this instance claimed the run. The mode exists for
   * the child the host may have resumed, so a record dispatched after the claim
   * is this instance's own child and reads false: its lost return and its bound
   * reconcile normally. A dispatch at the claim instant itself belongs to the
   * run as it arrived, and an absent instant cannot be told apart from a
   * pre-claim child, so both keep the guard.
   */
  isSuperviseOnly(runDir: string, dispatchedAt?: number): boolean
  /** Claim and mark one run; false when a live holder already owns it. */
  adopt(runDir: string, now: number): boolean
  /** Clear the mode and release the lease. */
  leave(runDir: string): void
  /** Refresh a supervised run's lease on its tick. */
  refresh(runDir: string, now: number): void
  /**
   * After a tick, clear the mode once no step still holds a recorded child in
   * `dispatched`; a run whose child the host may still resume keeps the mode.
   */
  settle(runDir: string): void
  releaseAll(): void
}

/** Build the supervision state for one plugin instance. */
export function createSupervision(): Supervision {
  const token = randomBytes(8).toString("hex")
  const supervised = new Map<string, number>()
  return {
    token,
    isSuperviseOnly(runDir, dispatchedAt) {
      const adoptedAt = supervised.get(runDir)
      if (adoptedAt === undefined) return false
      if (dispatchedAt === undefined) return true
      return dispatchedAt <= adoptedAt
    },
    adopt(runDir, now) {
      if (!acquireLease(runDir, token, now)) return false
      supervised.set(runDir, now)
      return true
    },
    leave(runDir) {
      supervised.delete(runDir)
      releaseLease(runDir, token)
    },
    refresh(runDir, now) {
      if (supervised.has(runDir)) refreshLease(runDir, token, now)
    },
    settle(runDir) {
      if (!supervised.has(runDir)) return
      const state = readState(runDir)
      if (state === null) {
        supervised.delete(runDir)
        releaseLease(runDir, token)
        return
      }
      if (state.run.status !== "running") {
        // A stop, pause, or terminal status is not a stranded child's tick, so
        // the mode has nothing left to guard.
        if (state.run.status !== "paused") {
          supervised.delete(runDir)
          releaseLease(runDir, token)
        }
        return
      }
      const held = Object.values(state.steps).some((record) => record.status === "dispatched")
      if (!held) {
        supervised.delete(runDir)
        releaseLease(runDir, token)
      }
    },
    releaseAll() {
      for (const runDir of [...supervised.keys()]) releaseLease(runDir, token)
      supervised.clear()
    },
  }
}

/** Re-exported so a caller that reads a lease can name the stale window once. */
export { STALE_MS }

/** The lease file's raw text, for a test that inspects a claim. */
export function readLeaseText(runDir: string): string | null {
  try {
    return readFileSync(leasePath(runDir), "utf8")
  } catch {
    return null
  }
}
