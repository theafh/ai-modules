/**
 * The single-flight tick loop. Two kinds of tick share one per-run gate: the
 * interval ticker that visits every run directory, and the per-run `tickOne`
 * the service calls for `run`, `resume`, and the debounced in-process wake. The
 * gate tracks in-flight run directories rather than one global flag, so an
 * overlap on the same run is coalesced into one pending follow-up tick while a
 * newly started run's first dispatch still happens.
 */

import type { RuntimeDeps } from "./deps.js"
import { pruneSafely } from "./registry.js"
import { tick } from "./tick.js"

/** The debounce a per-run wake waits before ticking the run. */
export const WAKE_DEBOUNCE_MS = 100

/** A tick loop that reports whether it ran or was skipped as already in flight. */
export type Ticker = () => Promise<boolean>

/** The interval ticker, the per-run gated tick, and the debounced wake. */
export interface GatedTicker {
  tick: Ticker
  tickOne: (runDir: string) => Promise<boolean>
  /** Request one debounced per-run tick; refused for an untracked or foreign run. */
  wake: (runDir: string) => void
  /** Clear pending wake timers on plugin disposal. */
  dispose: () => void
}

/** Per-run work the supervision state runs around each gated tick. */
export interface TickHooks {
  beforeTick?(runDir: string): void
  afterTick?(runDir: string): void
  /**
   * Whether this instance may wake a tick for `runDir`. The tracked-set guard
   * lives here in `listRuns`; a caller adds its lease-ownership guard here so a
   * foreign wake leaves the run untouched.
   */
  canWake?(runDir: string): boolean
}

/** Build a single-flight ticker over a run-directory source. */
export function createTicker(
  listRuns: () => string[],
  deps: RuntimeDeps,
  hooks?: TickHooks,
): GatedTicker {
  const inFlight = new Set<string>()
  const pending = new Set<string>()
  const wakeTimers = new Map<string, ReturnType<typeof setTimeout>>()

  const wakeAllowed = (runDir: string): boolean =>
    listRuns().includes(runDir) && (hooks?.canWake?.(runDir) ?? true)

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
      if (pending.delete(runDir) && wakeAllowed(runDir)) {
        // A wake arrived while this tick was in flight: run one coalesced
        // follow-up tick as soon as the in-flight tick has finished.
        void tickOne(runDir)
      }
    }
  }

  const requestWake = (runDir: string): void => {
    if (!wakeAllowed(runDir)) return
    if (inFlight.has(runDir)) {
      pending.add(runDir)
      return
    }
    void tickOne(runDir)
  }

  const wake = (runDir: string): void => {
    if (!wakeAllowed(runDir)) return
    // One per-run timer, so repeated events inside the debounce window coalesce
    // into the single wake already scheduled.
    if (wakeTimers.has(runDir)) return
    const timer = setTimeout(() => {
      wakeTimers.delete(runDir)
      requestWake(runDir)
    }, WAKE_DEBOUNCE_MS)
    wakeTimers.set(runDir, timer)
  }

  const dispose = (): void => {
    for (const timer of wakeTimers.values()) clearTimeout(timer)
    wakeTimers.clear()
    pending.clear()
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

  return { tick: tickAll, tickOne, wake, dispose }
}
