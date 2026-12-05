import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { readState, type RunState } from "../src/state.js"
import { startRun } from "../src/run.js"
import { tick } from "../src/tick.js"
import { usageTokens } from "../src/deps.js"
import { tempRepo, writeSpec } from "./fake.js"

/**
 * The gated live eval. `bun test` discovers and skips it with no flag set;
 * `MACRO_LOOP_LIVE=1 bun test test/live.test.ts` runs it against a real
 * OpenCode server and a real child agent.
 */
const live = process.env.MACRO_LOOP_LIVE === "1"

describe("live eval", () => {
  test.skipIf(!live)("drives one macro step through a real subagent", async () => {
    const repo = tempRepo()
    const source = readFileSync(join(import.meta.dir, "..", "specs", "single-task-implement-audit.macro"), "utf8")
    const specPath = writeSpec(repo, source)
    writeSpec(repo, "# Live task\n", "tasks/live.md")

    // The real wiring is built from the OpenCode client, the one place this
    // suite may construct it; every deterministic suite injects the fakes.
    const { OpenCode } = await import("@opencode/client")
    const { Service, headers } = await import("@opencode/client/service")
    const endpoint = await Service.discover()
    if (!endpoint) throw new Error("no running OpenCode server")
    const client = OpenCode.make({ baseUrl: endpoint.url, headers: headers(endpoint) })
    const deps = {
      clock: { now: () => Date.now() },
      spawner: {
        create: async (input: { agent: string; directory: string }) => {
          const session = await client.session.create({
            agent: input.agent,
            location: { directory: input.directory },
          })
          return String(session.id)
        },
        prompt: async (input: { sessionID: string; text: string }) => {
          await client.session.prompt({ sessionID: input.sessionID, text: input.text })
        },
        interrupt: async (input: { sessionID: string }) => {
          await client.session.interrupt({ sessionID: input.sessionID })
        },
        usage: async (input: { sessionID: string }) => {
          try {
            const session = await client.session.get({ sessionID: input.sessionID })
            return { tokens: usageTokens(session.tokens) }
          } catch {
            return null
          }
        },
        state: async () => null,
      },
      runRoot: (repo: string) => join(repo, ".macro-loop"),
    }

    const started = await startRun({
      specPath,
      repo,
      agent: process.env.MACRO_LOOP_AGENT ?? "build",
      originSessionID: null,
      deps,
      params: { task_file: "live" },
    })
    const deadline = Date.now() + 10 * 60_000
    while (Date.now() < deadline) {
      await tick(started.runDir, deps)
      const state = readState(started.runDir) as RunState | null
      if (state && state.run.status !== "running") break
      await Bun.sleep(2_000)
    }
    const state = readState(started.runDir) as RunState | null
    expect(state).not.toBeNull()
    const advanced = Object.values(state?.steps ?? {}).some(
      (record) => record.status === "done" || record.status === "failed",
    )
    expect(advanced).toBe(true)
  })
})
