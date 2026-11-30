/**
 * The single-flight tick loop: a tick that starts while the previous one is
 * still running returns immediately, so two ticks can never read the same state
 * and dispatch twice.
 */

import type { RuntimeDeps } from "./deps.js"
import { tick } from "./tick.js"

/** A tick loop that reports whether it ran or was skipped as already in flight. */
export type Ticker = () => Promise<boolean>

/** Build a single-flight ticker over a run-directory source. */
export function createTicker(listRuns: () => string[], deps: RuntimeDeps): Ticker {
  let inFlight = false
  return async () => {
    if (inFlight) return false
    inFlight = true
    try {
      for (const runDir of listRuns()) {
        try {
          await tick(runDir, deps)
        } catch {
          // One failing run must not wedge the ticker or the other runs.
        }
      }
      return true
    } finally {
      inFlight = false
    }
  }
}
