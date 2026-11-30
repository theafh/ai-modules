/**
 * The macro-loop server part: it wires the real clock, the real child spawner,
 * and the real run-root access, registers the `macro` RPC surface, and hosts the
 * single-flight 30-second tick. `setup` runs at every server start, so a crashed
 * or restarted run resumes from `state.json`.
 */

import { readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { Plugin } from "@opencode/plugin"
import type { RuntimeDeps } from "./deps.js"
import { macroRpc, rpcHandlers } from "./rpc.js"
import { createService } from "./service.js"
import { readState, runRootOf } from "./state.js"
import { tick } from "./tick.js"

/** The tick interval; the run's own budgets bound its work. */
export const TICK_INTERVAL_MS = 30_000

/** Every run directory whose state says it should be ticked. */
export function activeRuns(repo: string): string[] {
  const root = runRootOf(repo)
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
      if (!statSync(runDir).isDirectory()) continue
    } catch {
      continue
    }
    const state = readState(runDir)
    if (!state) continue
    if (state.run.status === "running" || state.run.status === "awaiting_operator") {
      runs.push(runDir)
    }
  }
  return runs
}

export default Plugin.define({
  id: "macro-loop",
  async setup(ctx) {
    const repo = ctx.location.directory
    const deps: RuntimeDeps = {
      clock: { now: () => Date.now() },
      spawner: {
        create: async ({ agent, directory }) => {
          const session = await ctx.session.create({ agent, location: { directory } })
          return String(session.id)
        },
        prompt: async ({ sessionID, text }) => {
          await ctx.session.prompt({ sessionID, text })
        },
        interrupt: async ({ sessionID }) => {
          await ctx.session.interrupt({ sessionID })
        },
      },
      runRoot: (directory) => runRootOf(directory),
      agentExists: async (name) => {
        try {
          const found = await ctx.agent.get({ agentID: name })
          return found.data !== undefined
        } catch {
          return false
        }
      },
    }

    const service = createService(deps, repo)
    const registration = await ctx.rpc.register(macroRpc, rpcHandlers(service))

    let inFlight = false
    const runTick = async (): Promise<void> => {
      if (inFlight) return
      inFlight = true
      try {
        for (const runDir of activeRuns(repo)) {
          try {
            await tick(runDir, deps)
          } catch {
            // One failing run must not wedge the ticker or the other runs.
          }
        }
      } finally {
        inFlight = false
      }
    }

    const timer = setInterval(() => {
      void runTick()
    }, TICK_INTERVAL_MS)
    void runTick()

    return async () => {
      clearInterval(timer)
      await registration.dispose()
    }
  },
})
