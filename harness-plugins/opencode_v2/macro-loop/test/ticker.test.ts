import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, realpathSync, statSync, utimesSync } from "node:fs"
import { dirname, join } from "node:path"
import { writeJsonAtomic } from "../src/atomic.js"
import { backgroundMarkerPath, writeBackgroundMarker } from "../src/background.js"
import { writeControl } from "../src/control.js"
import plugin, { activeRuns, backgroundForSession, findReturnTarget, tickableRuns } from "../src/index.js"
import { laneWorktreePath } from "../src/lanes.js"
import { defaultRegistryDir } from "../src/registry.js"
import { startRun } from "../src/run.js"
import { createService } from "../src/service.js"
import { readState, runRootOf, statePath, type RunState } from "../src/state.js"
import { createTicker } from "../src/ticker.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"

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

    const { tick: ticker } = createTicker(() => [runDir], deps)
    const first = ticker()
    const second = await ticker()
    expect(second).toBe(false)

    release()
    expect(await first).toBe(true)
    expect(child.dispatches).toHaveLength(1)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
  })

  test("a tick publishes the run's entry under the process temp registry", async () => {
    const { runId, runDir, deps } = await boot()
    await tick(runDir, deps)
    expect(existsSync(join(defaultRegistryDir(), `${runId}.json`))).toBe(true)
  })

  test("a sequential tick after the first completes runs again", async () => {
    const { runDir, deps, child } = await boot()
    const { tick: ticker } = createTicker(() => [runDir], deps)
    expect(await ticker()).toBe(true)
    expect(await ticker()).toBe(true)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(child.dispatches).toHaveLength(1)
  })

  test("a run left running by a previous process is not ticked until this process resumes it", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, `macro two
step implement tasks/alpha.md
step implement tasks/beta.md
`)

    // The previous server started the run and dispatched its first step, then
    // died. The child's return is on disk but no process has settled it.
    const previous = makeService(deps, repo)
    const { runId } = await previous.run({ spec: specPath, agent: "build" })
    const runDir = join(runRootOf(repo), runId)
    expect(child.dispatches).toHaveLength(1)
    expect((readState(runDir) as RunState).run.status).toBe("running")

    // A fresh server owns nothing. It must not adopt the run and dispatch its
    // second step; the operator resumes it explicitly.
    const current = makeService(deps, repo)
    expect(activeRuns(repo)).toContain(runDir)
    expect(tickableRuns(current)).not.toContain(runDir)

    await createTicker(() => tickableRuns(current), deps).tick()
    expect(child.dispatches).toHaveLength(1)
    const afterRestart = readState(runDir) as RunState
    expect(afterRestart.steps.s2.status).toBe("pending")

    // An explicit resume takes ownership, and the run keeps ticking.
    expect(await current.resume({ run: runId })).toEqual({ ok: true })
    expect(tickableRuns(current)).toContain(runDir)
    await createTicker(() => tickableRuns(current), deps).tick()
    expect((readState(runDir) as RunState).steps.s1.status).toBe("done")
    expect(child.dispatches).toHaveLength(2)
  })

  test("a run created with a repo other than the service default is still listed for ticking", async () => {
    const serverRepo = tempRepo()
    const otherRepo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const service = makeService(deps, serverRepo)
    const specPath = writeSpec(otherRepo, SINGLE)
    const { runId } = await service.run({ spec: specPath, agent: "build", repo: otherRepo })
    const runDir = join(runRootOf(otherRepo), runId)

    expect(activeRuns(serverRepo)).toEqual([])
    expect(tickableRuns(service)).toContain(runDir)

    const before = readState(runDir) as RunState
    expect(before.steps.s1.status).toBe("dispatched")
    await createTicker(() => tickableRuns(service), deps).tick()
    const after = readState(runDir) as RunState
    expect(after.steps.s1.status).toBe("done")
  })

  test("a finished run leaves the tickable set while a paused run still consumes a stop", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const service = makeService(deps, repo)
    const specPath = writeSpec(repo, SINGLE)
    const { tick: ticker } = createTicker(() => tickableRuns(service), deps)

    // A run that reaches `done` leaves the set, so no later tick rewrites it.
    const finished = await service.run({ spec: specPath, agent: "build" })
    const finishedDir = join(runRootOf(repo), finished.runId)
    await ticker()
    expect((readState(finishedDir) as RunState).run.status).toBe("done")
    expect(tickableRuns(service)).not.toContain(finishedDir)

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
    expect(tickableRuns(service)).toContain(pausedDir)

    writeControl(pausedDir, "stop", clock.now())
    await ticker()
    expect((readState(pausedDir) as RunState).run.status).toBe("stopped")
  })

  test("a stopped run leaves the tickable set and a later tick does not rewrite it", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const service = makeService(deps, repo)
    const specPath = writeSpec(repo, `macro two
step implement tasks/alpha.md
step implement tasks/beta.md
`)
    const { tick: ticker } = createTicker(() => tickableRuns(service), deps)

    // The start tick dispatches step one; the stop abandons it and leaves step
    // two pending, the shape a stopped run keeps forever.
    const { runId } = await service.run({ spec: specPath, agent: "build" })
    const runDir = join(runRootOf(repo), runId)
    writeControl(runDir, "stop", clock.now())
    await ticker()
    expect((readState(runDir) as RunState).run.status).toBe("stopped")
    expect(tickableRuns(service)).not.toContain(runDir)

    // No later tick rewrites the stopped run's state.
    const fixed = 1_000_000_000
    utimesSync(statePath(runDir), fixed, fixed)
    await ticker()
    expect(statSync(statePath(runDir)).mtimeMs).toBe(fixed * 1000)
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
        hook: async () => ({ dispose: async () => {} }),
      },
      agent: { get: async () => ({ data: { id: "build" } }) },
      command: {
        list: async () => ({ location: {}, data: [] }),
        transform: async () => ({ dispose: async () => {} }),
      },
      tool: {
        transform: async () => ({ dispose: async () => {} }),
      },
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
    const { tick: ticker } = createTicker(() => [runDir, runDir], deps)
    expect(await ticker()).toBe(true)
  })
})

describe("macro command registration", () => {
  function fakeContext(repo: string, existing: string[] = []) {
    const state = {
      commands: [] as Array<{ name: string; execute: (input: unknown) => Promise<void> }>,
      tools: [] as Array<{ name: string }>,
      disposals: 0,
      toolDisposals: 0,
      synthetic: [] as Array<{ sessionID: string; text: string; resume?: boolean }>,
      prompt: [] as Array<{ sessionID: string; text: string; delivery?: string }>,
    }
    const ctx = {
      location: { directory: repo },
      session: {
        create: async () => ({ id: "session-1" }),
        prompt: async (input: { sessionID: string; text: string; delivery?: string }) => {
          state.prompt.push(input)
        },
        interrupt: async () => {},
        hook: async () => ({ dispose: async () => {} }),
        synthetic: async (input: { sessionID: string; text: string; resume?: boolean }) => {
          state.synthetic.push(input)
          return { data: {} }
        },
      },
      agent: { get: async () => ({ data: { id: "build" } }) },
      command: {
        list: async () => ({ location: {}, data: existing.map((name) => ({ name })) }),
        transform: async (callback: (editor: { add: (def: never) => void }) => void) => {
          callback({ add: (def) => state.commands.push(def as never) })
          return {
            dispose: async () => {
              state.disposals += 1
            },
          }
        },
      },
      tool: {
        transform: async (callback: (editor: { add: (def: never) => void }) => void) => {
          callback({ add: (def) => state.tools.push(def as never) })
          return {
            dispose: async () => {
              state.toolDisposals += 1
            },
          }
        },
      },
      rpc: { register: async () => ({ dispose: async () => {} }) },
    }
    return { ctx, state }
  }

  test("the command is registered once, disposed, and registered again", async () => {
    const repo = tempRepo()
    const setSpy = spyOn(globalThis, "setInterval").mockImplementation((() => 1) as never)
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((() => {}) as never)
    const { ctx, state } = fakeContext(repo)

    const expectedTools = [
      "macro_specs",
      "macro_show",
      "macro_create",
      "macro_run",
      "macro_status",
      "macro_runs",
      "macro_registry",
      "macro_logs",
      "macro_stats",
      "macro_stop",
      "macro_answer",
      "macro_return",
    ]

    const cleanup = await plugin.setup(ctx as never)
    expect(state.commands.map((command) => command.name)).toEqual(["macro"])
    expect(state.tools.map((tool) => tool.name)).toEqual(expectedTools)
    if (typeof cleanup === "function") await cleanup()
    expect(state.disposals).toBe(1)
    expect(state.toolDisposals).toBe(1)

    const cleanupAgain = await plugin.setup(ctx as never)
    expect(state.commands).toHaveLength(2)
    expect(state.tools).toHaveLength(expectedTools.length * 2)
    if (typeof cleanupAgain === "function") await cleanupAgain()
    expect(state.disposals).toBe(2)
    expect(state.toolDisposals).toBe(2)

    setSpy.mockRestore()
    clearSpy.mockRestore()
  })

  test("an existing macro command skips registration with one warning", async () => {
    const repo = tempRepo()
    const setSpy = spyOn(globalThis, "setInterval").mockImplementation((() => 1) as never)
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((() => {}) as never)
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {})
    const { ctx, state } = fakeContext(repo, ["macro"])

    const cleanup = await plugin.setup(ctx as never)
    expect(state.commands).toHaveLength(0)
    expect(warnSpy).toHaveBeenCalledTimes(1)
    if (typeof cleanup === "function") await cleanup()

    warnSpy.mockRestore()
    setSpy.mockRestore()
    clearSpy.mockRestore()
  })

  test("a deterministic verb reaches session.synthetic and update reaches session.prompt", async () => {
    const repo = tempRepo()
    const setSpy = spyOn(globalThis, "setInterval").mockImplementation((() => 1) as never)
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((() => {}) as never)
    const { ctx, state } = fakeContext(repo)

    const cleanup = await plugin.setup(ctx as never)
    const command = state.commands[0]

    // Write the macro into the temporary repo store first, so the resolve below
    // finds it in the repo tier and never reads the developer's home directory.
    const { mkdirSync, writeFileSync } = await import("node:fs")
    const macros = join(repo, ".opencode", "macros")
    mkdirSync(macros, { recursive: true })
    writeFileSync(join(macros, "local-one.macro"), "macro local-one\nstep implement tasks/alpha.md\n")

    await command.execute({ sessionID: "sess-1", prompt: { text: "validate local-one" }, delivery: "steer" })
    expect(state.synthetic).toHaveLength(1)
    expect(state.synthetic[0]).toMatchObject({ sessionID: "sess-1", text: "valid", resume: false })
    expect(state.prompt).toHaveLength(0)

    await command.execute({
      sessionID: "sess-2",
      prompt: { text: "update local-one tighten the budget" },
      delivery: "queue",
    })
    expect(state.prompt).toHaveLength(1)
    expect(state.prompt[0]).toMatchObject({
      sessionID: "sess-2",
      delivery: "queue",
    })
    expect(state.prompt[0].text).toContain(join(macros, "local-one.macro"))
    expect(state.prompt[0].text).toContain("tighten the budget")
    expect(state.synthetic).toHaveLength(1)

    if (typeof cleanup === "function") await cleanup()
    setSpy.mockRestore()
    clearSpy.mockRestore()
  })
})

describe("return target resolution", () => {
  test("findReturnTarget resolves the dispatched step and returns null for an unknown session", async () => {
    const { repo, runDir, deps, child } = await boot()
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)
    const state = readState(runDir) as RunState
    const record = state.steps.s1
    const sessionID = record.sessionID as string
    expect(record.status).toBe("dispatched")

    const service = makeService(deps, repo)
    const target = findReturnTarget(repo, service, sessionID)

    expect(target).not.toBeNull()
    expect(target?.runDir).toBe(runDir)
    expect(target?.step).toBe("s1")
    expect(target?.returnPath).toBe(record.returnPath)
    expect(findReturnTarget(repo, service, "unknown-session")).toBeNull()
  })

  test("findReturnTarget resolves a step dispatched into a lane worktree", async () => {
    const { repo, runDir, deps, child } = await boot()
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)
    const state = readState(runDir) as RunState
    const sessionID = state.steps.s1.sessionID as string
    expect(state.steps.s1.status).toBe("dispatched")

    // A lane child is spawned with its lane worktree as the directory
    // (`repoOf`), so the plugin instance serving it sees `<lane>/.macro-loop`.
    // The run root lives in the main checkout, reachable from the worktree's
    // shared git common directory and the `.macro-loop` ancestor of the lane.
    const lane = laneWorktreePath(runDir, "s1/t1")
    mkdirSync(dirname(lane), { recursive: true })
    execFileSync("git", ["worktree", "add", "-q", "-b", "macro-lane/test/s1-t1", lane], { cwd: repo })

    const service = makeService(deps, lane)
    const target = findReturnTarget(lane, service, sessionID)

    expect(target).not.toBeNull()
    expect(realpathSync(target?.runDir as string)).toBe(realpathSync(runDir))
    expect(target?.step).toBe("s1")
  })

  test("a lane idle hook writes the marker the main checkout's decision reads", async () => {
    const { repo, runDir, deps, child } = await boot()
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")

    // The lane child works in its own worktree, so its plugin instance sees a
    // directory whose `.macro-loop` never exists.
    const lane = laneWorktreePath(runDir, "s1/t1")
    mkdirSync(dirname(lane), { recursive: true })
    execFileSync("git", ["worktree", "add", "-q", "-b", "macro-lane/background/s1-t1", lane], {
      cwd: repo,
    })

    const setSpy = spyOn(globalThis, "setInterval").mockImplementation((() => 1) as never)
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((() => {}) as never)

    type IdleEvent = { sessionID: string; background: unknown[] }
    let idle: ((event: IdleEvent) => void) | undefined
    const laneCtx = {
      location: { directory: lane },
      session: {
        create: async () => ({ id: "unused" }),
        prompt: async () => {},
        interrupt: async () => {},
        hook: async (_name: string, handler: (event: IdleEvent) => void) => {
          idle = handler
          return { dispose: async () => {} }
        },
        get: async () => {
          throw new Error("the lane instance never reads a session here")
        },
        list: async () => ({ data: [] }),
      },
      agent: { get: async () => ({ data: { id: "build" } }) },
      command: {
        list: async () => ({ location: {}, data: [] }),
        transform: async () => ({ dispose: async () => {} }),
      },
      tool: { transform: async () => ({ dispose: async () => {} }) },
      rpc: { register: async () => ({ dispose: async () => {} }) },
    }

    const cleanup = await plugin.setup(laneCtx as never)
    try {
      if (!idle) throw new Error("no idle hook")
      idle({ sessionID, background: [{ type: "shell" }] })

      // The marker lands under the main checkout's run directory, not the lane.
      expect(existsSync(backgroundMarkerPath(runDir, sessionID))).toBe(true)
      expect(existsSync(join(lane, ".macro-loop"))).toBe(false)

      // The ticking instance's own decision reads that marker with an empty
      // hook set and no live descendant.
      const decision = backgroundForSession(runDir, sessionID, {
        hookBackground: false,
        hookObserved: false,
        live: false,
      })
      expect(decision).toEqual({ background: true, backgroundObserved: true })
    } finally {
      if (typeof cleanup === "function") await cleanup()
      setSpy.mockRestore()
      clearSpy.mockRestore()
    }
  })

  test("the marker is resolved from the run being ticked, not the instance's own repo", async () => {
    const { runDir, deps, child } = await boot()
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")
    writeBackgroundMarker(runDir, sessionID)

    // The instance that ticks a run may sit in a repo that holds no such run.
    // The seam hands the run directory, so the marker is read from the run being
    // ticked and the decision is definite rather than unknown.
    const decision = backgroundForSession(runDir, sessionID, {
      hookBackground: false,
      hookObserved: false,
      live: false,
    })
    expect(decision).toEqual({ background: true, backgroundObserved: true })
  })
})
