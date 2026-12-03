/**
 * The one implementation behind both the `macro` RPC surface and the `macro`
 * CLI. The CLI renders this service's snapshots; the RPC returns them, so a
 * client and the terminal cannot drift.
 */

import { join } from "node:path"
import type { RuntimeDeps } from "./deps.js"
import { writeAnswer } from "./inbox.js"
import type { ParamValues } from "./language/ast.js"
import { startRun } from "./run.js"
import { readLog, readState, runRootOf } from "./state.js"
import { latestRun, listRuns, resolveRun, snapshotOf, type RunSnapshot } from "./snapshot.js"
import { aggregateStats, formatStats } from "./stats.js"
import { writeControl, type ControlVerb } from "./control.js"
import { tick } from "./tick.js"

export interface ServiceResult {
  readonly ok: boolean
  readonly error?: string
  readonly candidates?: string[]
}

export interface MacroService {
  run(input: {
    spec: string
    agent: string
    repo?: string
    originSessionID?: string | null
    /** The resolved `--param key=value` values supplied at invocation. */
    params?: ParamValues
  }): Promise<{ runId: string }>
  status(input: { run?: string; repo?: string }): RunSnapshot | { error: string }
  list(input?: { repo?: string }): RunSnapshot[]
  pause(input: { run: string; repo?: string }): ServiceResult
  stop(input: { run: string; repo?: string }): ServiceResult
  resume(input: { run: string; repo?: string }): Promise<ServiceResult>
  answer(input: { run: string; step: string; text: string; repo?: string; by?: string }): ServiceResult
  logs(input: { run: string; repo?: string; tail?: number }): string[]
  /** Per-verb step-duration statistics for one run, or an error for an unknown run. */
  stats(input: { run: string; repo?: string }): string | { error: string }
  /** Every run directory this service has started or resumed, for the ticker. */
  runDirs(): string[]
}

function resolve(
  repo: string,
  query: string,
  now: number,
): { ok: true; runDir: string; runId: string } | { ok: false; error: string; candidates?: string[] } {
  return resolveRun(repo, query, now)
}

/** A run status that no longer advances, so the ticker can forget its directory. */
function isTerminal(status: string): boolean {
  return status === "done" || status === "stopped" || status === "failed"
}

/** Build the service over a default repository and the runtime dependencies. */
export function createService(deps: RuntimeDeps, defaultRepo: string): MacroService {
  const repoOf = (repo?: string) => repo ?? defaultRepo
  const trackedRunDirs = new Set<string>()

  return {
    async run(input) {
      const repo = repoOf(input.repo)
      const started = await startRun({
        specPath: input.spec,
        repo,
        agent: input.agent,
        originSessionID: input.originSessionID ?? null,
        deps,
        ...(input.params !== undefined ? { params: input.params } : {}),
      })
      trackedRunDirs.add(started.runDir)
      await tick(started.runDir, deps)
      return { runId: started.runId }
    },

    status(input) {
      const repo = repoOf(input.repo)
      const now = deps.clock.now()
      if (input.run === undefined) {
        const latest = latestRun(repo, now)
        return latest ?? { error: "no runs found" }
      }
      const found = resolve(repo, input.run, now)
      if (!found.ok) return { error: found.error }
      const state = readState(found.runDir)
      return state ? snapshotOf(state, found.runDir, now) : { error: "run state is unreadable" }
    },

    list(input) {
      return listRuns(repoOf(input?.repo), deps.clock.now())
    },

    pause(input) {
      const found = resolve(repoOf(input.repo), input.run, deps.clock.now())
      if (!found.ok) return { ok: false, error: found.error }
      writeControl(found.runDir, "pause", deps.clock.now())
      return { ok: true }
    },

    stop(input) {
      const found = resolve(repoOf(input.repo), input.run, deps.clock.now())
      if (!found.ok) return { ok: false, error: found.error }
      writeControl(found.runDir, "stop", deps.clock.now())
      return { ok: true }
    },

    async resume(input) {
      const found = resolve(repoOf(input.repo), input.run, deps.clock.now())
      if (!found.ok) return { ok: false, error: found.error }
      const state = readState(found.runDir)
      if (!state) return { ok: false, error: "run state is unreadable" }
      if (state.run.status === "awaiting_operator") {
        const open = Object.values(state.steps).find((step) => step.status === "parked")
        return {
          ok: false,
          error: `run is awaiting an operator answer${
            open ? ` (open question ${open.id})` : ""
          }; use 'macro answer'`,
        }
      }
      if (state.run.status !== "paused" && state.run.status !== "stopped") {
        return { ok: false, error: `run is ${state.run.status}, not paused or stopped` }
      }
      writeControl(found.runDir, "resume", deps.clock.now())
      trackedRunDirs.add(found.runDir)
      await tick(found.runDir, deps)
      return { ok: true }
    },

    answer(input) {
      const found = resolve(repoOf(input.repo), input.run, deps.clock.now())
      if (!found.ok) return { ok: false, error: found.error }
      const state = readState(found.runDir)
      if (!state) return { ok: false, error: "run state is unreadable" }
      const parked = Object.values(state.steps).find((step) => step.status === "parked")
      if (!parked || parked.id !== input.step) {
        return { ok: false, error: `no open question '${input.step}'` }
      }
      writeAnswer(found.runDir, {
        id: input.step,
        answer: input.text,
        by: input.by ?? "operator",
        at: new Date(deps.clock.now()).toISOString(),
      })
      return { ok: true }
    },

    logs(input) {
      const found = resolve(repoOf(input.repo), input.run, deps.clock.now())
      if (!found.ok) return []
      return readLog(found.runDir, input.tail ?? 50)
    },

    stats(input) {
      const found = resolve(repoOf(input.repo), input.run, deps.clock.now())
      if (!found.ok) return { error: found.error }
      // The whole log, not the 50-line tail: a percentile over a long run must
      // read every completed step.
      return formatStats(found.runId, aggregateStats(readLog(found.runDir, 0)))
    },

    runDirs() {
      const live: string[] = []
      for (const runDir of trackedRunDirs) {
        const state = readState(runDir)
        if (!state || isTerminal(state.run.status)) {
          trackedRunDirs.delete(runDir)
          continue
        }
        live.push(runDir)
      }
      return live
    },
  }
}

/** The `.macro-loop` root a repo owns. */
export function rootOf(repo: string): string {
  return runRootOf(repo)
}

/** Join a repo and a run id into its directory. */
export function runDirFor(repo: string, runId: string): string {
  return join(runRootOf(repo), runId)
}

export type { ControlVerb }
