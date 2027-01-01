import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { findAbandonedSession } from "../src/abandoned.js"
import { writeJsonAtomic } from "../src/atomic.js"
import {
  backgroundDecision,
  backgroundMarkerPath,
  readBackgroundMarker,
  sessionShellRunning,
  writeBackgroundMarker,
} from "../src/background.js"
import type { ChildState } from "../src/deps.js"
import { writeControl } from "../src/control.js"
import plugin, { activeRuns, backgroundForSession, findReturnTarget, tickableRuns } from "../src/index.js"
import { laneWorktreePath } from "../src/lanes.js"
import { defaultRegistryDir } from "../src/registry.js"
import { startRun } from "../src/run.js"
import { createService } from "../src/service.js"
import { readState, mailboxPath, readLog, runRootOf, statePath, type RunState } from "../src/state.js"
import { rpcHandlers } from "../src/rpc.js"
import { createSupervision, acquireLease, leaseHeldByOther } from "../src/supervision.js"
import { createTicker, WAKE_DEBOUNCE_MS } from "../src/ticker.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"

const SINGLE = `macro one
step implement tasks/alpha.md
`

async function boot(source = SINGLE, repo = tempRepo()) {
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

/** The log's `post_stop_resume` events. */
function postStopResume(runDir: string): Array<Record<string, unknown>> {
  return readLog(runDir, 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry.event === "post_stop_resume")
}

type PromptHandler = (event: { sessionID: string }) => unknown | Promise<unknown>

/**
 * The setup fake for the abandoned-child guard. Its session reports busy or
 * idle by construction, `interrupt` and the archive calls are recorded, and the
 * `hook` fake keeps each handler by name so a test can deliver the resume the
 * host would deliver.
 */
function guardContext(repo: string, options: { busy?: boolean } = {}) {
  const busyAt = 2_000_000_000_000
  const state = {
    interrupts: [] as string[],
    updates: [] as Array<{ sessionID: string; archived?: boolean }>,
    removes: [] as string[],
    hooks: new Map<string, PromptHandler>(),
    livePrompt: 0,
    disposedPrompt: 0,
  }
  const ctx = {
    location: { directory: repo },
    session: {
      create: async () => ({ id: "unused" }),
      prompt: async () => {},
      interrupt: async ({ sessionID }: { sessionID: string }) => {
        state.interrupts.push(sessionID)
      },
      get: async () => ({
        outcome: null,
        tokens: { input: 12, output: 3 },
        time: options.busy === false ? { busy: null, idle: busyAt } : { busy: busyAt, idle: null },
      }),
      list: async () => ({ data: [] }),
      update: async (input: { sessionID: string; archived?: boolean }) => {
        state.updates.push(input)
      },
      remove: async (input: { sessionID: string }) => {
        state.removes.push(input.sessionID)
      },
      hook: async (name: string, handler: PromptHandler) => {
        state.hooks.set(name, handler)
        if (name === "prompt") state.livePrompt += 1
        return {
          dispose: async () => {
            if (name !== "prompt") return
            state.livePrompt -= 1
            state.disposedPrompt += 1
            if (state.hooks.get(name) === handler) state.hooks.delete(name)
          },
        }
      },
    },
    agent: { get: async () => ({ data: { id: "build" } }) },
    command: {
      list: async () => ({ location: {}, data: [] }),
      transform: async () => ({ dispose: async () => {} }),
    },
    tool: { transform: async () => ({ dispose: async () => {} }) },
    rpc: {
      register: async () => ({ events: { emit: async () => {} }, dispose: async () => {} }),
    },
  }
  return { ctx, state }
}

/** Register the plugin over a guard setup fake and expose the resume delivery. */
async function guardPlugin(repo: string, options: { busy?: boolean } = {}) {
  const setSpy = spyOn(globalThis, "setInterval").mockImplementation((() => 1) as never)
  const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((() => {}) as never)
  const { ctx, state } = guardContext(repo, options)
  const cleanup = await plugin.setup(ctx as never)
  return {
    state,
    async deliver(sessionID: string) {
      const handler = state.hooks.get("prompt")
      if (!handler) throw new Error("no prompt hook")
      await handler({ sessionID })
    },
    async close() {
      if (typeof cleanup === "function") await cleanup()
      setSpy.mockRestore()
      clearSpy.mockRestore()
    },
  }
}

/** A task file the selector can pick. */
function taskFile(name: string): string {
  return `---\nstatus: open\ndescription: ${name}\n---\n\n# ${name}\n`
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

    // The start tick dispatches step one; the stop adopts its written return and
    // leaves step two pending, the shape a stopped run keeps forever.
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
            events: { emit: async () => {} },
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
      rpc: {
      register: async () => ({ events: { emit: async () => {} }, dispose: async () => {} }),
    },
    }
    return { ctx, state }
  }

  test("the command is registered once, disposed, and registered again", async () => {
    const repo = tempRepo()
    const setSpy = spyOn(globalThis, "setInterval").mockImplementation((() => 1) as never)
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((() => {}) as never)
    const { ctx, state } = fakeContext(repo)

    const expectedTools = [
      "macro_help",
      "macro_specs",
      "macro_show",
      "macro_describe",
      "macro_search",
      "macro_create",
      "macro_validate",
      "macro_delete",
      "macro_rename",
      "macro_run",
      "macro_status",
      "macro_steps",
      "macro_registry",
      "macro_logs",
      "macro_stats",
      "macro_stop",
      "macro_pause",
      "macro_resume",
      "macro_requeue",
      "macro_budget",
      "macro_message",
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

  test("a lane idle hook writes the marker and a later empty idle removes it", async () => {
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
          if (_name === "experimental.idle") idle = handler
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
      rpc: {
      register: async () => ({ events: { emit: async () => {} }, dispose: async () => {} }),
    },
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

      // A later empty idle observation removes the marker, so the decision
      // reports no background work even before the next tick.
      idle({ sessionID, background: [] })
      expect(existsSync(backgroundMarkerPath(runDir, sessionID))).toBe(false)
      const cleared = backgroundForSession(runDir, sessionID, {
        hookBackground: false,
        hookObserved: true,
        live: false,
      })
      expect(cleared).toEqual({ background: false, backgroundObserved: true })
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

describe("background marker lifecycle", () => {
  test("a still-dispatched step with an active marker is bounded by its step bound", async () => {
    const { runDir, clock, deps, child } = await boot(`macro one
step implement tasks/alpha.md bound=90s
`)
    child.reply = () => null
    await tick(runDir, deps)
    const session = child.last()?.sessionID
    if (!session) throw new Error("no dispatch")
    writeBackgroundMarker(runDir, session)
    const idleAt = clock.now()
    child.stateOf = (sessionID: string) => ({
      outcome: "succeeded",
      idleAt,
      busyAt: null,
      background: readBackgroundMarker(runDir, sessionID) === "active",
      backgroundObserved: true,
      liveDescendant: false,
      idleError: null,
    })

    // Before the bound the active marker still holds the step, even though the
    // session tree reports no live descendant.
    clock.advance(61_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.attempts).toBe(1)
    expect(state.steps.s1.background).toBe(true)

    // Past the bound the bound branch fires and re-dispatches in the same tick.
    clock.advance(30_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    const overruns = readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === "bound_overrun")
    expect(overruns).toHaveLength(1)
    expect(overruns[0]).toMatchObject({ step: "s1", retries: 1 })
    expect(state.steps.s1.retries).toBe(1)
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.attempts).toBe(2)
    expect(child.dispatches).toHaveLength(2)
    expect(state.steps.s1.sessionID).not.toBe(session)
    expect(readBackgroundMarker(runDir, session)).toBe("clear")

    // With retries spent, a second bound overrun on an active marker fails the
    // step rather than holding it past its bound.
    const second = state.steps.s1.sessionID
    if (!second) throw new Error("no re-dispatch")
    writeBackgroundMarker(runDir, second)
    clock.advance(90_001)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(state.steps.s1.summary).toBe("child produced no return past its bound")
  })

  test("a fresh dispatch removes a marker for the new session", async () => {
    const { runDir, clock, deps, child } = await boot(`macro one
step implement tasks/alpha.md bound=1s
`)
    child.reply = () => null
    await tick(runDir, deps)
    const first = child.last()?.sessionID
    if (!first) throw new Error("no dispatch")
    writeBackgroundMarker(runDir, first)
    writeBackgroundMarker(runDir, "child-2")

    clock.advance(1_001)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.attempts).toBe(2)
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.last()?.sessionID).toBe("child-2")
    expect(existsSync(backgroundMarkerPath(runDir, first))).toBe(false)
    expect(existsSync(backgroundMarkerPath(runDir, "child-2"))).toBe(false)
    expect(readBackgroundMarker(runDir, "child-2")).toBe("clear")
  })

  test("a terminal transition clears the abandoned child's marker before any re-dispatch", async () => {
    const { runDir, clock, deps, child } = await boot()
    child.reply = () => null
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")
    writeBackgroundMarker(runDir, sessionID)
    expect(existsSync(backgroundMarkerPath(runDir, sessionID))).toBe(true)

    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(child.archived).toContainEqual({ sessionID, archived: true })
    expect(child.dispatches).toHaveLength(1)
    expect(existsSync(backgroundMarkerPath(runDir, sessionID))).toBe(false)
    expect(readBackgroundMarker(runDir, sessionID)).toBe("clear")
  })
})

describe("shell job liveness", () => {
  const SESSION_FIXTURES = join(import.meta.dir, "fixtures", "sessions")

  function sessionFixture(name: string): unknown {
    return JSON.parse(readFileSync(join(SESSION_FIXTURES, name), "utf8"))
  }

  /** Build the child state the plugin's production shell mapping produces. */
  function shellChildState(history: unknown, idleAt: number): ChildState {
    const shellRunning = sessionShellRunning(history)
    const decision = backgroundDecision({
      hookBackground: shellRunning === true,
      hookObserved: shellRunning !== null,
      live: false,
      marker: "clear",
    })
    return {
      outcome: "succeeded",
      idleAt,
      busyAt: null,
      background: decision.background,
      backgroundObserved: decision.backgroundObserved,
      liveDescendant: false,
      idleError: null,
    }
  }

  function logEvents(runDir: string, name: string): Array<Record<string, unknown>> {
    return readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === name)
  }

  test("a running shell tool part holds the step, then a completed shell logs the lost return", async () => {
    const { runDir, clock, deps, child } = await boot(`macro shell hold
step implement tasks/alpha.md on_error retry(1)
`)
    child.reply = () => null
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")
    const idleAt = clock.now()
    child.stateOf = () =>
      shellChildState(sessionFixture("running-shell-tool-part.json"), idleAt)

    clock.advance(61_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.attempts).toBe(1)
    expect(state.steps.s1.background).toBe(true)
    expect(child.dispatches).toHaveLength(1)
    expect(logEvents(runDir, "return_nudged")).toHaveLength(0)
    expect(logEvents(runDir, "return_missing")).toHaveLength(0)

    // The shell part completes and the session stays idle with no live
    // descendant, so the next tick takes the lost-return path.
    child.stateOf = () => shellChildState(sessionFixture("completed-shell.json"), idleAt)
    await tick(runDir, deps)
    expect(logEvents(runDir, "return_nudged")).toHaveLength(1)
    clock.advance(61_000)
    await tick(runDir, deps)
    expect(logEvents(runDir, "return_missing")).toHaveLength(1)
    expect(logEvents(runDir, "return_missing")[0].step).toBe("s1")
  })

  test("a backgrounded shell tool part holds the step, then a terminal shell message logs the nudge", async () => {
    const { runDir, clock, deps, child } = await boot(`macro shell background
step implement tasks/alpha.md on_error retry(1)
`)
    child.reply = () => null
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")
    const idleAt = clock.now()
    const backgrounded = sessionFixture("backgrounded-shell-tool-part.json") as unknown[]
    child.stateOf = () => shellChildState(backgrounded, idleAt)

    clock.advance(61_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.attempts).toBe(1)
    expect(state.steps.s1.background).toBe(true)
    expect(child.dispatches).toHaveLength(1)
    expect(logEvents(runDir, "return_nudged")).toHaveLength(0)
    expect(logEvents(runDir, "return_missing")).toHaveLength(0)

    // The shell message mutates to its terminal status; the next tick takes the
    // lost-return path.
    const completed = [
      ...backgrounded,
      {
        id: "msg-bg-done",
        type: "shell",
        shellID: "shell-bg-1",
        command: "npm test > /tmp/out.log 2>&1 &",
        status: "exited",
        time: { created: 4000000000000, completed: 4000000001000 },
      },
    ]
    child.stateOf = () => shellChildState(completed, idleAt)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(logEvents(runDir, "return_nudged")).toHaveLength(1)
  })

  test("a counted session's synthetic shell completion releases the hold and lets the run reach done", async () => {
    const { runDir, clock, deps, child } = await boot(`macro shell counted
step implement tasks/alpha.md
`)
    const idleAt = clock.now()
    const part = sessionFixture("backgrounded-shell-tool-part.json") as unknown[]
    const completion = sessionFixture("synthetic-shell-completion.json") as unknown[]
    child.stateOf = () => shellChildState(part, idleAt)
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.run.status).toBe("running")

    // Without the synthetic completion the counted session still holds the run.
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")

    child.stateOf = () => shellChildState([...part, ...completion], idleAt)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
  })

  test("a genuinely idle child still receives its single return nudge", async () => {
    const { runDir, clock, deps, child } = await boot(`macro shell idle
step implement tasks/alpha.md on_error skip
`)
    child.reply = () => null
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")
    const idleAt = clock.now()
    child.stateOf = () => shellChildState([], idleAt)

    clock.advance(61_000)
    await tick(runDir, deps)
    expect(logEvents(runDir, "return_nudged")).toHaveLength(1)
    // A second tick inside the post-nudge grace window does not re-nudge.
    clock.advance(1_000)
    await tick(runDir, deps)
    expect(logEvents(runDir, "return_nudged")).toHaveLength(1)
  })

  test("a shell-held step is still killed at its pause-excluded bound", async () => {
    const { runDir, clock, deps, child } = await boot(`macro shell bound
step implement tasks/alpha.md bound=90s
`)
    child.reply = () => null
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")
    const idleAt = clock.now()
    child.stateOf = () =>
      shellChildState(sessionFixture("running-shell-tool-part.json"), idleAt)

    clock.advance(61_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.background).toBe(true)

    // A pending question excludes 30s from the bound clock, so 91s of wall
    // time still leaves the step inside its bound.
    child.pendingQuestion = true
    clock.advance(30_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(logEvents(runDir, "bound_overrun")).toHaveLength(0)
    child.pendingQuestion = false
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.boundPausedMs).toBe(30_000)

    // Once the pause-excluded elapsed passes the bound, the held step is killed.
    clock.advance(30_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(logEvents(runDir, "bound_overrun")).toHaveLength(1)
    expect(state.steps.s1.retries).toBe(1)
    expect(state.steps.s1.attempts).toBe(2)
  })
})

describe("abandoned child post-stop guard", () => {
  test("a resumed abandoned child is re-interrupted once and logged against its step", async () => {
    const { repo, runDir, clock, deps, child } = await boot()
    child.reply = () => null
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")

    // The stop path interrupts and abandons the child in one transition.
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    expect(child.interrupted).toContain(sessionID)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.abandonedSessions).toContainEqual({ sessionID, step: "s1" })

    // The host brings the session back busy; the prompt hook re-interrupts it.
    const host = await guardPlugin(repo, { busy: true })
    try {
      await host.deliver(sessionID)
    } finally {
      await host.close()
    }

    expect(host.state.interrupts).toEqual([sessionID])
    const lines = postStopResume(runDir)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ session: sessionID, step: "s1", tokens: 15 })
    // The guard leaves the run stopped and records only the measured tokens on
    // the step record.
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.steps.s1.tokens).toBe(lines[0].tokens as number)
  })

  test("post_stop_resume stores the logged tokens and spentTokens counts the session once", async () => {
    const { repo, runDir, clock, deps, child } = await boot()
    child.reply = () => null
    // Match the guard host's measured usage (input 12 + output 3).
    child.usageOf = () => 15
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")

    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    const stopped = readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((entry) => entry.event === "stop" && entry.step === "s1")
    expect(stopped?.tokens).toBe(15)
    expect((readState(runDir) as RunState).spentTokens).toBe(15)

    const host = await guardPlugin(repo, { busy: true })
    try {
      await host.deliver(sessionID)
    } finally {
      await host.close()
    }

    const lines = postStopResume(runDir)
    expect(lines).toHaveLength(1)
    expect(lines[0].tokens).toBe(15)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.tokens).toBe(lines[0].tokens as number)
    expect(state.spentTokens).toBe(15)
  })

  test("an idle abandoned session draws no interrupt and no log line", async () => {
    const { repo, runDir, clock, deps, child } = await boot()
    child.reply = () => null
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    const stoppedInterrupts = child.interrupted.length

    const host = await guardPlugin(repo, { busy: false })
    try {
      await host.deliver(sessionID)
    } finally {
      await host.close()
    }

    expect(host.state.interrupts).toEqual([])
    expect(postStopResume(runDir)).toHaveLength(0)
    // The stop path's own interrupt stands alone; the guard added none.
    expect(child.interrupted).toHaveLength(stoppedInterrupts)
  })

  test("a bound-overrun retry archives the attempt's session and clears its guard", async () => {
    const { runDir, clock, deps, child } = await boot(`macro one
step implement tasks/alpha.md bound=1s
`)
    child.reply = () => null
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")

    clock.advance(1_001)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(child.archived).toContainEqual({ sessionID, archived: true })
    // The branch recorded, archived, then cleared, so the retry is not guarded.
    expect((state.abandonedSessions ?? []).some((entry) => entry.sessionID === sessionID)).toBe(false)
    expect(state.steps.s1.sessionID).not.toBe(sessionID)
  })

  test("a bound-overrun retry keeps the guard when the host refuses both archive and remove", async () => {
    const { runDir, clock, deps, child } = await boot(`macro one
step implement tasks/alpha.md bound=1s
`)
    child.reply = () => null
    child.archiveFails = true
    child.removeSession = async () => {
      throw new Error("remove rejected")
    }
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")

    clock.advance(1_001)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    // Both host calls refused, so the record stays and still guards the session.
    expect(state.abandonedSessions).toContainEqual({ sessionID, step: "s1" })
  })

  test("a bound-overrun failure records its session, interrupts it, then the guard interrupts a resumed session", async () => {
    const { repo, runDir, clock, deps, child } = await boot(`macro one
step implement tasks/alpha.md bound=1s
`)
    child.reply = () => null
    await tick(runDir, deps)
    const first = child.last()?.sessionID
    if (!first) throw new Error("no dispatch")

    // Attempt 1 overruns into the retry branch; attempt 2 overruns into the
    // terminal fail branch, which interrupts and verifies the child before
    // archiving it (tasks/archive/macro-loop_abandon-interrupt-turn.md).
    clock.advance(1_001)
    await tick(runDir, deps)
    const second = child.last()?.sessionID
    if (!second || second === first) throw new Error("no retry dispatch")
    clock.advance(1_001)
    await tick(runDir, deps)

    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    expect(state.abandonedSessions).toContainEqual({ sessionID: second, step: "s1" })
    expect(child.interrupted).toContain(second)

    const host = await guardPlugin(repo, { busy: true })
    try {
      await host.deliver(second)
    } finally {
      await host.close()
    }
    expect(host.state.interrupts).toEqual([second])
    const lines = postStopResume(runDir)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ session: second, step: "s1" })
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
  })

  test("a stop archives the abandoned session, and a rejected archive falls back to removal", async () => {
    // The stop path archives the session it abandoned.
    const first = await boot()
    first.child.reply = () => null
    await tick(first.runDir, first.deps)
    const stopped = first.child.last()?.sessionID
    if (!stopped) throw new Error("no dispatch")
    writeControl(first.runDir, "stop", first.clock.now())
    await tick(first.runDir, first.deps)
    expect(first.child.archived).toContainEqual({ sessionID: stopped, archived: true })

    // A host whose archive rejects gets the removal fallback instead.
    const second = await boot()
    second.child.reply = () => null
    second.child.archiveFails = true
    await tick(second.runDir, second.deps)
    const rejected = second.child.last()?.sessionID
    if (!rejected) throw new Error("no dispatch")
    writeControl(second.runDir, "stop", second.clock.now())
    await tick(second.runDir, second.deps)
    expect(second.child.removed).toContain(rejected)
    expect(second.child.archived).toEqual([])

    // The terminal reconcile fail branch interrupts and archives its session too.
    const third = await boot(`macro one
step implement tasks/alpha.md bound=1s
`)
    third.child.reply = () => null
    await tick(third.runDir, third.deps)
    third.clock.advance(1_001)
    await tick(third.runDir, third.deps)
    const failed = third.child.last()?.sessionID
    if (!failed) throw new Error("no retry dispatch")
    third.clock.advance(1_001)
    await tick(third.runDir, third.deps)
    expect((readState(third.runDir) as RunState).steps.s1.status).toBe("failed")
    expect(third.child.archived).toContainEqual({ sessionID: failed, archived: true })
  })

  test("the guard fires on the abandoned set while a resumed run reads running", async () => {
    const { repo, runDir, clock, deps, child } = await boot()
    child.reply = () => null
    await tick(runDir, deps)
    const oldSession = child.last()?.sessionID
    if (!oldSession) throw new Error("no dispatch")
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)

    // The host's resume re-dispatches the step with a new session, while the
    // abandoned id stays guarded because only the retry site clears it.
    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    const newSession = state.steps.s1.sessionID
    expect(newSession).not.toBe(oldSession)
    expect(state.abandonedSessions).toContainEqual({ sessionID: oldSession, step: "s1" })

    const host = await guardPlugin(repo, { busy: true })
    try {
      await host.deliver(oldSession)
    } finally {
      await host.close()
    }

    expect(host.state.interrupts).toEqual([oldSession])
    expect(host.state.interrupts).not.toContain(newSession)
    const lines = postStopResume(runDir)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ session: oldSession })
    // The guard leaves the resumed run's status and guard set untouched.
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.abandonedSessions).toContainEqual({ sessionID: oldSession, step: "s1" })
  })

  test("a policy stop records and archives the still-dispatched sibling", async () => {
    const repo = tempRepo({ "a-1.md": taskFile("a1"), "b-1.md": taskFile("b1") })
    const { runDir, deps, child } = await boot(
      `macro overlap
foreach tasks(path=tasks/a-*.md) as a parallel 2
  step implement $a
  step commit $a
end
foreach tasks(path=tasks/b-*.md) as b parallel 2
  step implement $b on_error stop
end
`,
      repo,
    )
    child.reply = () => null
    await tick(runDir, deps)
    const sibling = child.dispatches.find((dispatch) => dispatch.stepId === "s2@t1")
    const stopper = child.dispatches.find((dispatch) => dispatch.stepId === "s5@t1")
    if (!sibling || !stopper) throw new Error("no pooled dispatch")

    writeJsonAtomic(mailboxPath(runDir, "s5@t1"), {
      step: "s5@t1",
      session: stopper.sessionID,
      status: "failed",
      summary: "boom",
      artifacts: [],
    })
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    expect(state.steps["s2@t1"].status).toBe("abandoned")
    expect(state.abandonedSessions).toContainEqual({ sessionID: sibling.sessionID, step: "s2@t1" })
    expect(child.archived).toContainEqual({ sessionID: sibling.sessionID, archived: true })
  })

  test("a lost return records and archives its session without interrupting it", async () => {
    const { runDir, clock, deps, child } = await boot(`macro one
step implement tasks/alpha.md on_error skip
`)
    child.reply = () => null
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")
    const idleAt = clock.now()
    child.stateOf = () => ({
      outcome: "succeeded",
      idleAt,
      busyAt: null,
      background: false,
      backgroundObserved: true,
      liveDescendant: false,
      idleError: null,
    })

    clock.advance(61_000)
    await tick(runDir, deps)
    clock.advance(61_000)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("skipped")
    expect(state.abandonedSessions).toContainEqual({ sessionID, step: "s1" })
    expect(child.archived).toContainEqual({ sessionID, archived: true })
    // The lost-return site interrupts nothing, so the guard owns the first one.
    expect(child.interrupted).not.toContain(sessionID)
  })

  test("the abandoned entry is on disk before the archive runs on an operator stop", async () => {
    const { runDir, clock, deps, child } = await boot()
    child.reply = () => null
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")

    const seen: Array<{ status: string; abandoned: RunState["abandonedSessions"] }> = []
    child.archiveSession = async (input) => {
      child.archived.push(input)
      const persisted = JSON.parse(readFileSync(statePath(runDir), "utf8")) as RunState
      seen.push({ status: persisted.steps.s1.status, abandoned: persisted.abandonedSessions })
    }
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)

    expect(seen).toHaveLength(1)
    expect(seen[0].abandoned).toContainEqual({ sessionID, step: "s1" })
    expect(seen[0].status).toBe("abandoned")
  })

  test("the abandoned entry is on disk before the archive runs on a policy stop", async () => {
    const repo = tempRepo({ "a-1.md": taskFile("a1"), "b-1.md": taskFile("b1") })
    const { runDir, deps, child } = await boot(
      `macro overlap
foreach tasks(path=tasks/a-*.md) as a parallel 2
  step implement $a
  step commit $a
end
foreach tasks(path=tasks/b-*.md) as b parallel 2
  step implement $b on_error stop
end
`,
      repo,
    )
    child.reply = () => null
    await tick(runDir, deps)
    const sibling = child.dispatches.find((dispatch) => dispatch.stepId === "s2@t1")
    const stopper = child.dispatches.find((dispatch) => dispatch.stepId === "s5@t1")
    if (!sibling || !stopper) throw new Error("no pooled dispatch")

    const seen: Array<{ status: string; abandoned: RunState["abandonedSessions"] }> = []
    child.archiveSession = async (input) => {
      child.archived.push(input)
      const persisted = JSON.parse(readFileSync(statePath(runDir), "utf8")) as RunState
      seen.push({
        status: persisted.steps["s2@t1"].status,
        abandoned: persisted.abandonedSessions,
      })
    }
    writeJsonAtomic(mailboxPath(runDir, "s5@t1"), {
      step: "s5@t1",
      session: stopper.sessionID,
      status: "failed",
      summary: "boom",
      artifacts: [],
    })
    await tick(runDir, deps)

    expect(seen).toHaveLength(1)
    expect(seen[0].abandoned).toContainEqual({ sessionID: sibling.sessionID, step: "s2@t1" })
    expect(seen[0].status).toBe("abandoned")
  })

  test("the archived state alone resolves the abandoned owner before the tick's final write", async () => {
    const { repo, runDir, clock, deps, child } = await boot()
    child.reply = () => null
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")

    let captured: string | null = null
    child.archiveSession = async (input) => {
      child.archived.push(input)
      captured = readFileSync(statePath(runDir), "utf8")
    }
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    if (captured === null) throw new Error("archive did not run")

    const scratchRoot = mkdtempSync(join(tmpdir(), "macro-loop-abandoned-"))
    try {
      const scratchRun = join(scratchRoot, basename(runDir))
      mkdirSync(scratchRun, { recursive: true })
      writeFileSync(join(scratchRun, "state.json"), captured)
      const capturedOwner = findAbandonedSession([scratchRoot], sessionID)
      expect(capturedOwner?.step).toBe("s1")

      // The tick's final write already carried the entry to disk; the check
      // itself performs no write.
      const before = readFileSync(statePath(runDir), "utf8")
      const beforeMtime = statSync(statePath(runDir)).mtimeMs
      const owner = findAbandonedSession([runRootOf(repo)], sessionID)
      expect(owner?.runDir).toBe(runDir)
      expect(owner?.step).toBe(capturedOwner?.step)
      expect(owner?.state.abandonedSessions).toContainEqual({ sessionID, step: "s1" })
      expect(readFileSync(statePath(runDir), "utf8")).toBe(before)
      expect(statSync(statePath(runDir)).mtimeMs).toBe(beforeMtime)
    } finally {
      rmSync(scratchRoot, { recursive: true, force: true })
    }
  })

  test("a failed early state write is logged once and the stop still archives and reaches stopped", async () => {
    const { runDir, clock, deps, child } = await boot()
    child.reply = () => null
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")

    // The operator stop interrupts before the guard's early write, so replacing
    // state.json with a directory there makes that write throw. The archive call
    // restores the path so the tick's final write succeeds.
    const stateFile = statePath(runDir)
    child.onInterrupt = () => {
      rmSync(stateFile)
      mkdirSync(stateFile)
    }
    child.archiveSession = async (input) => {
      child.archived.push(input)
      rmSync(stateFile, { recursive: true, force: true })
    }
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)

    expect(child.archived).toContainEqual({ sessionID, archived: true })
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.abandonedSessions).toContainEqual({ sessionID, step: "s1" })
    const failedWrites = readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === "state_write_failed")
    expect(failedWrites).toHaveLength(1)
    expect(failedWrites[0]).toMatchObject({ step: "s1" })
  })

  test("a setup/cleanup/setup cycle leaves one live prompt handler", async () => {
    const { repo, runDir, clock, deps, child } = await boot()
    child.reply = () => null
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)

    const setSpy = spyOn(globalThis, "setInterval").mockImplementation((() => 1) as never)
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((() => {}) as never)
    try {
      const first = guardContext(repo, { busy: true })
      const cleanupFirst = await plugin.setup(first.ctx as never)
      expect(first.state.livePrompt).toBe(1)
      if (typeof cleanupFirst === "function") await cleanupFirst()
      expect(first.state.disposedPrompt).toBe(1)
      expect(first.state.livePrompt).toBe(0)

      const second = guardContext(repo, { busy: true })
      const cleanupSecond = await plugin.setup(second.ctx as never)
      expect(second.state.livePrompt).toBe(1)
      const handler = second.state.hooks.get("prompt")
      if (!handler) throw new Error("no prompt hook")
      await handler({ sessionID })
      expect(second.state.interrupts).toEqual([sessionID])
      expect(postStopResume(runDir)).toHaveLength(1)
      if (typeof cleanupSecond === "function") await cleanupSecond()
    } finally {
      setSpy.mockRestore()
      clearSpy.mockRestore()
    }
  })
})

/** Wait past the debounce window so a scheduled wake has fired and ticked. */
function afterWake(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, WAKE_DEBOUNCE_MS + 60))
}

/**
 * A plugin setup fake whose session methods let a real run dispatch and whose
 * hooks expose the idle handler, registered commands, and registered tools.
 */
function wakePluginContext(repo: string) {
  type IdleEvent = { sessionID: string; background: unknown[] }
  const state = {
    idle: undefined as ((event: IdleEvent) => void) | undefined,
    created: [] as Array<{ agent?: string; location?: { directory?: string } }>,
    commands: [] as Array<{ name: string; execute: (input: unknown) => Promise<void> }>,
    tools: [] as Array<{
      name: string
      execute: (
        input: unknown,
        context: { sessionID: string },
      ) => Promise<{ content: string }>
    }>,
    intervals: [] as Array<{ ms: number }>,
  }
  let next = 0
  const ctx = {
    location: { directory: repo },
    session: {
      create: async (input: { agent?: string; location?: { directory?: string } }) => {
        state.created.push(input)
        next += 1
        return { id: `child-${next}` }
      },
      prompt: async () => {},
      synthetic: async () => ({ data: {} }),
      interrupt: async () => {},
      get: async () => ({
        outcome: null,
        tokens: { input: 0, output: 0 },
        time: { busy: null, idle: null },
      }),
      list: async () => ({ data: [] }),
      context: async () => [],
      update: async () => {},
      remove: async () => {},
      hook: async (name: string, handler: (event: IdleEvent) => void) => {
        if (name === "experimental.idle") state.idle = handler
        return { dispose: async () => {} }
      },
    },
    agent: { get: async () => ({ data: { id: "build" } }) },
    command: {
      list: async () => ({ location: {}, data: [] }),
      transform: async (callback: (editor: { add: (def: never) => void }) => void) => {
        callback({ add: (def) => state.commands.push(def as never) })
        return { dispose: async () => {} }
      },
    },
    tool: {
      transform: async (callback: (editor: { add: (def: never) => void }) => void) => {
        callback({ add: (def) => state.tools.push(def as never) })
        return { dispose: async () => {} }
      },
    },
    rpc: {
      register: async () => ({ events: { emit: async () => {} }, dispose: async () => {} }),
    },
  }
  return { ctx, state }
}

describe("debounced per-run wake", () => {
  test("a wake ticks only its tracked run and leaves a sibling run alone", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, SINGLE)
    const service = makeService(deps, repo)
    const first = await service.run({ spec: specPath, agent: "build" })
    const second = await service.run({ spec: specPath, agent: "build" })
    const firstDir = join(runRootOf(repo), first.runId)
    const secondDir = join(runRootOf(repo), second.runId)
    const gated = createTicker(() => tickableRuns(service), deps)

    gated.wake(firstDir)
    await afterWake()
    gated.dispose()

    expect((readState(firstDir) as RunState).steps.s1.status).toBe("done")
    expect((readState(secondDir) as RunState).steps.s1.status).toBe("dispatched")
  })

  test("a wake for a run outside the tracked set is refused", async () => {
    const { runDir, deps } = await boot()
    const gated = createTicker(() => [], deps)
    gated.wake(runDir)
    await afterWake()
    gated.dispose()
    expect((readState(runDir) as RunState).steps.s1.status).toBe("pending")
  })

  test("a wake during an in-flight tick coalesces into one follow-up tick without overlap", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(
      repo,
      `macro two
step implement tasks/alpha.md
step implement tasks/beta.md
`,
    )
    const service = makeService(deps, repo)
    const { runId } = await service.run({ spec: specPath, agent: "build" })
    const runDir = join(runRootOf(repo), runId)

    // Hold step two's dispatch open so the first wake's tick is in flight while
    // a second wake arrives.
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const originalCreate = child.create.bind(child)
    let blocked = false
    child.create = async (input) => {
      if (!blocked) {
        blocked = true
        await gate
      }
      return originalCreate(input)
    }
    let active = 0
    let maxActive = 0
    let ticks = 0
    const gated = createTicker(() => tickableRuns(service), deps, {
      beforeTick: () => {
        active += 1
        ticks += 1
        maxActive = Math.max(maxActive, active)
      },
      afterTick: () => {
        active -= 1
      },
    })

    gated.wake(runDir)
    await afterWake()
    expect(active).toBe(1)
    gated.wake(runDir)
    await afterWake()
    expect(active).toBe(1)
    release()
    await afterWake()
    gated.dispose()

    expect(maxActive).toBe(1)
    expect(ticks).toBe(2)
  })

  test("a run whose lease another live holder owns is not ticked by a wake", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, SINGLE)
    const service = makeService(deps, repo)
    const { runId } = await service.run({ spec: specPath, agent: "build" })
    const runDir = join(runRootOf(repo), runId)
    const supervision = createSupervision()
    expect(acquireLease(runDir, "foreign-token", clock.now())).toBe(true)
    const gated = createTicker(() => tickableRuns(service), deps, {
      canWake: (dir) => !leaseHeldByOther(dir, supervision.token, clock.now()),
    })

    gated.wake(runDir)
    await afterWake()
    gated.dispose()

    expect((readState(runDir) as RunState).steps.s1.status).toBe("dispatched")
  })
})

describe("in-process wake callers", () => {
  test("an idle observation in the owning instance wakes its run while the interval stays registered", async () => {
    const repo = tempRepo({ "alpha.md": taskFile("alpha") })
    const { ctx, state } = wakePluginContext(realpathSync(repo))
    const setSpy = spyOn(globalThis, "setInterval").mockImplementation(((fn: unknown, ms: number) => {
      state.intervals.push({ ms })
      return 1
    }) as never)
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((() => {}) as never)
    const cleanup = await plugin.setup(ctx as never)
    try {
      const macros = join(repo, ".opencode", "macros")
      mkdirSync(macros, { recursive: true })
      writeFileSync(join(macros, "one.macro"), "macro one\nstep implement tasks/alpha.md\n")
      const command = state.commands[0]
      await command.execute({
        sessionID: "origin",
        prompt: { text: "run one --agent build" },
        delivery: "steer",
      })
      const runRoot = runRootOf(realpathSync(repo))
      const entries = readdirSync(runRoot).filter((entry) =>
        existsSync(join(runRoot, entry, "state.json")),
      )
      expect(entries).toHaveLength(1)
      const runDir = join(runRoot, entries[0])
      const record = (readState(runDir) as RunState).steps.s1
      expect(record.status).toBe("dispatched")
      const sessionID = record.sessionID as string
      writeJsonAtomic(record.returnPath, {
        step: "s1",
        session: sessionID,
        status: "ok",
        summary: "done",
        artifacts: [],
      })

      if (!state.idle) throw new Error("no idle hook")
      state.idle({ sessionID, background: [] })
      await afterWake()

      expect((readState(runDir) as RunState).steps.s1.status).toBe("done")
      expect(state.intervals).toEqual([{ ms: 30_000 }])
    } finally {
      if (typeof cleanup === "function") await cleanup()
      setSpy.mockRestore()
      clearSpy.mockRestore()
    }
  })

  test("a lane instance's idle and macro_return wake is refused and the owning tick consumes the return", async () => {
    const repo = tempRepo()
    // Stamp the owning tick's heartbeat at real now so the lane instance's
    // setup sees a fresh live owner and does not adopt the stranded run.
    const clock = new FakeClock(Date.now())
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, SINGLE)
    const started = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    const runDir = started.runDir
    await tick(runDir, deps)
    const record = (readState(runDir) as RunState).steps.s1
    const sessionID = record.sessionID as string
    const lane = laneWorktreePath(runDir, "s1/t1")
    mkdirSync(dirname(lane), { recursive: true })
    execFileSync("git", ["worktree", "add", "-q", "-b", "macro-lane/wake/s1-t1", lane], {
      cwd: repo,
    })
    const { ctx, state } = wakePluginContext(lane)
    const setSpy = spyOn(globalThis, "setInterval").mockImplementation((() => 1) as never)
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((() => {}) as never)
    const cleanup = await plugin.setup(ctx as never)
    try {
      if (!state.idle) throw new Error("no idle hook")
      // The lane instance sees the idle event, writes the marker under the
      // owning run directory, clears it on an empty event, and its wake is
      // refused because this instance tracks no run.
      state.idle({ sessionID, background: [{ type: "shell" }] })
      expect(existsSync(backgroundMarkerPath(runDir, sessionID))).toBe(true)
      state.idle({ sessionID, background: [] })
      expect(existsSync(backgroundMarkerPath(runDir, sessionID))).toBe(false)
      await afterWake()
      expect((readState(runDir) as RunState).steps.s1.status).toBe("dispatched")

      // The lane child's macro_return lands in the owning run's mailbox, and
      // its wake is refused, so only the owning instance's next tick advances it.
      const macroReturn = state.tools.find((tool) => tool.name === "macro_return")
      if (!macroReturn) throw new Error("no macro_return tool")
      const written = await macroReturn.execute(
        { status: "ok", summary: "done" },
        { sessionID },
      )
      expect(written.content).toContain("recorded")
      expect(existsSync(record.returnPath)).toBe(true)
      await afterWake()
      expect((readState(runDir) as RunState).steps.s1.status).toBe("dispatched")

      await tick(runDir, deps)
      expect((readState(runDir) as RunState).steps.s1.status).toBe("done")
    } finally {
      if (typeof cleanup === "function") await cleanup()
      setSpy.mockRestore()
      clearSpy.mockRestore()
    }
  })

  test("answer stays record-only, while the rpc answer handler adopts and wakes a tracked parked run", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    child.reply = () => ({
      status: "ok",
      summary: "need a decision",
      question: { text: "Pick one" },
    })
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, SINGLE)
    const wakeCalls: string[] = []
    let service: ReturnType<typeof createService>
    const gated = createTicker(() => tickableRuns(service), deps)
    service = createService(deps, repo, gated.tickOne, {
      wake: (dir) => {
        wakeCalls.push(dir)
        gated.wake(dir)
      },
    })
    const { runId } = await service.run({ spec: specPath, agent: "build" })
    const runDir = join(runRootOf(repo), runId)
    await gated.tickOne(runDir)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps.s1.status).toBe("parked")

    clock.advance(1_000)
    expect(service.answer({ run: runId, step: "s1", text: "path b", repo })).toEqual({ ok: true })
    expect(wakeCalls).toEqual([])
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")

    const handlers = rpcHandlers(service)
    expect(await handlers.answer({ run: runId, step: "s1", text: "path b", repo })).toEqual({
      ok: true,
    })
    expect(wakeCalls).toEqual([runDir])
    await afterWake()
    gated.dispose()
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).toContain("Operator answer to your earlier question: path b")
  })

  test("answerAndWake leaves an untracked run on the macro resume adoption recipe", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    child.reply = () => ({
      status: "ok",
      summary: "need a decision",
      question: { text: "Pick one" },
    })
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, SINGLE)
    const started = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    await tick(started.runDir, deps)
    await tick(started.runDir, deps)
    const wakeCalls: string[] = []
    const service = createService(deps, repo, createTicker(() => [], deps).tickOne, {
      wake: (dir) => wakeCalls.push(dir),
    })
    clock.advance(1_000)
    expect(
      await service.answerAndWake({ run: started.runId, step: "s1", text: "path b", repo }),
    ).toEqual({ ok: true })
    expect(wakeCalls).toEqual([])
    let state = readState(started.runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps.s1.status).toBe("parked")

    expect(await service.resume({ run: started.runId, repo })).toEqual({ ok: true })
    state = readState(started.runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)
  })
})
