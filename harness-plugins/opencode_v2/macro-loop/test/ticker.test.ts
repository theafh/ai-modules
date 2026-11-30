import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { statSync, utimesSync } from "node:fs"
import { join } from "node:path"
import { writeJsonAtomic } from "../src/atomic.js"
import { writeControl } from "../src/control.js"
import plugin, { activeRuns, tickableRuns } from "../src/index.js"
import { startRun } from "../src/run.js"
import { createService } from "../src/service.js"
import { readState, runRootOf, statePath, type RunState } from "../src/state.js"
import { createTicker } from "../src/ticker.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"

const SINGLE = `macro one
step implement tasks/alpha.md
`

async function boot(source = SINGLE) {
  const repo = tempRepo()
  const clock = new FakeClock()
  const child = new FakeChild()
  const deps = makeDeps(clock, child)
  const specPath = writeSpec(repo, source)
  const started = await startRun({
    specPath,
    repo,
    agent: "build",
    originSessionID: "origin-1",
    deps,
  })
  return { repo, clock, child, deps, ...started }
}

describe("single-flight ticker", () => {
  test("a tick that starts while the prior one runs dispatches nothing", async () => {
    const { runDir, deps, child } = await boot()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const original = child.create.bind(child)
    child.create = async (input) => {
      await gate
      return original(input)
    }

    const ticker = createTicker(() => [runDir], deps)
    const first = ticker()
    const second = await ticker()
    expect(second).toBe(false)

    release()
    expect(await first).toBe(true)
    expect(child.dispatches).toHaveLength(1)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
  })

  test("a sequential tick after the first completes runs again", async () => {
    const { runDir, deps, child } = await boot()
    const ticker = createTicker(() => [runDir], deps)
    expect(await ticker()).toBe(true)
    expect(await ticker()).toBe(true)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(child.dispatches).toHaveLength(1)
  })

  test("a run created with a repo other than the service default is still listed for ticking", async () => {
    const serverRepo = tempRepo()
    const otherRepo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const service = createService(deps, serverRepo)
    const specPath = writeSpec(otherRepo, SINGLE)
    const { runId } = await service.run({ spec: specPath, agent: "build", repo: otherRepo })
    const runDir = join(runRootOf(otherRepo), runId)

    expect(activeRuns(serverRepo)).toEqual([])
    expect(tickableRuns(serverRepo, service)).toContain(runDir)

    const before = readState(runDir) as RunState
    expect(before.steps.s1.status).toBe("dispatched")
    await createTicker(() => tickableRuns(serverRepo, service), deps)()
    const after = readState(runDir) as RunState
    expect(after.steps.s1.status).toBe("done")
  })

  test("a finished run leaves the tickable set while a paused run still consumes a stop", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const service = createService(deps, repo)
    const specPath = writeSpec(repo, SINGLE)
    const ticker = createTicker(() => tickableRuns(repo, service), deps)

    // A run that reaches `done` leaves the set, so no later tick rewrites it.
    const finished = await service.run({ spec: specPath, agent: "build" })
    const finishedDir = join(runRootOf(repo), finished.runId)
    await ticker()
    expect((readState(finishedDir) as RunState).run.status).toBe("done")
    expect(tickableRuns(repo, service)).not.toContain(finishedDir)

    const fixed = 1_000_000_000
    utimesSync(statePath(finishedDir), fixed, fixed)
    await ticker()
    expect(statSync(statePath(finishedDir)).mtimeMs).toBe(fixed * 1000)

    // A paused run stays in the set so its control file is still consumed.
    const pausedSpec = writeSpec(repo, SINGLE, "paused.macro")
    const paused = await service.run({ spec: pausedSpec, agent: "build" })
    const pausedDir = join(runRootOf(repo), paused.runId)
    writeControl(pausedDir, "pause", clock.now())
    await tick(pausedDir, deps)
    expect((readState(pausedDir) as RunState).run.status).toBe("paused")
    expect(tickableRuns(repo, service)).toContain(pausedDir)

    writeControl(pausedDir, "stop", clock.now())
    await ticker()
    expect((readState(pausedDir) as RunState).run.status).toBe("stopped")
  })

  test("finding 6: a budget-paused run is in activeRuns so a stop written to it is consumed", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, `macro budgeted
budget iterations=1
step implement tasks/alpha.md
step implement tasks/beta.md
`)
    const { runId } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    const runDir = join(runRootOf(repo), runId)
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    expect(state.run.stopReason).toBe("budget")
    expect(activeRuns(repo)).toContain(runDir)

    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
  })
})

describe("plugin setup and cleanup", () => {
  afterEach(() => {
    // Bun restores spies automatically, but a failed test should not leak timers.
  })

  test("a setup/cleanup/setup cycle leaves one ticker and one RPC surface", async () => {
    const repo = tempRepo()
    let intervals = 0
    let registrations = 0
    const setSpy = spyOn(globalThis, "setInterval").mockImplementation((() => {
      intervals += 1
      return intervals
    }) as unknown as typeof setInterval)
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((() => {
      intervals -= 1
    }) as unknown as typeof clearInterval)

    const ctx = {
      location: { directory: repo },
      session: {
        create: async () => ({ id: "session-1" }),
        prompt: async () => {},
        interrupt: async () => {},
      },
      agent: { get: async () => ({ data: { id: "build" } }) },
      rpc: {
        register: async () => {
          registrations += 1
          return {
            dispose: async () => {
              registrations -= 1
            },
          }
        },
      },
    }

    const cleanupFirst = await plugin.setup(ctx as never)
    expect(intervals).toBe(1)
    expect(registrations).toBe(1)
    if (typeof cleanupFirst === "function") await cleanupFirst()
    expect(intervals).toBe(0)
    expect(registrations).toBe(0)

    const cleanupSecond = await plugin.setup(ctx as never)
    expect(intervals).toBe(1)
    expect(registrations).toBe(1)
    if (typeof cleanupSecond === "function") await cleanupSecond()

    setSpy.mockRestore()
    clearSpy.mockRestore()
  })

  test("the tick loop ignores a run that throws", async () => {
    const { runDir, deps } = await boot()
    writeJsonAtomic(`${runDir}/state.json`, { broken: true })
    const ticker = createTicker(() => [runDir, runDir], deps)
    expect(await ticker()).toBe(true)
  })
})
