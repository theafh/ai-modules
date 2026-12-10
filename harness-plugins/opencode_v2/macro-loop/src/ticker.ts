/**
 * The single-flight tick loop. Two kinds of tick share one per-run gate: the
 * interval ticker that visits every run directory, and the per-run `tickOne`
 * the service calls for `run` and `resume`. The gate tracks in-flight run
 * directories rather than one global flag, so an overlap on the same run is
 * skipped while a newly started run's first dispatch still happens.
 */

import type { RuntimeDeps } from "./deps.js"
import { pruneSafely } from "./registry.js"
import { tick } from "./tick.js"

/** A tick loop that reports whether it ran or was skipped as already in flight. */
export type Ticker = () => Promise<boolean>

/** The interval ticker and the per-run gated tick, sharing one in-flight set. */
export interface GatedTicker {
  tick: Ticker
  tickOne: (runDir: string) => Promise<boolean>
}

/** Per-run work the supervision state runs around each gated tick. */
export interface TickHooks {
  beforeTick?(runDir: string): void
  afterTick?(runDir: string): void
}

/** Build a single-flight ticker over a run-directory source. */
export function createTicker(
  listRuns: () => string[],
  deps: RuntimeDeps,
  hooks?: TickHooks,
): GatedTicker {
  const inFlight = new Set<string>()

  const tickOne = async (runDir: string): Promise<boolean> => {
    if (inFlight.has(runDir)) return false
    inFlight.add(runDir)
    try {
      hooks?.beforeTick?.(runDir)
      await tick(runDir, deps)
      hooks?.afterTick?.(runDir)
      return true
    } catch {
      // One failing run must not wedge the ticker or the other runs.
      return true
    } finally {
      inFlight.delete(runDir)
    }
  }

  const tickAll = async (): Promise<boolean> => {
    let ran = false
    for (const runDir of listRuns()) {
      if (await tickOne(runDir)) ran = true
    }
    // One prune per ticker cycle, wrapped so a failing store never rejects the
    // `void gated.tick()` promise the plugin starts from `setInterval`.
    pruneSafely(deps.registry, deps.clock.now())
    return ran
  }

  return { tick: tickAll, tickOne }
}
