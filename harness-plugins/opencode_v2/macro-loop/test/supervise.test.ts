import { describe, expect, spyOn, test } from "bun:test"
import { readFileSync } from "node:fs"
import { writeJsonAtomic } from "../src/atomic.js"
import { writeControl } from "../src/control.js"
import type { RuntimeDeps } from "../src/deps.js"
import plugin, { adoptStrandedRuns, runRootsFor } from "../src/index.js"
import { STALE_MS } from "../src/registry.js"
import { createService, type MacroService } from "../src/service.js"
import { readLog, readState, runRootOf, type RunState } from "../src/state.js"
import {
  createSupervision,
  leasePath,
  readLease,
  type Supervision,
} from "../src/supervision.js"
import { createTicker } from "../src/ticker.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"

const SINGLE = `macro one
step implement tasks/alpha.md
`
const TWO = `macro two
step implement tasks/alpha.md
step implement tasks/beta.md
`
const TWO_SKIP = `macro two
step implement tasks/alpha.md
step implement tasks/beta.md on_error skip
`
const WIDTH = `macro width
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`
const ASKER = `macro asker
ask "Which task first?"
step implement tasks/alpha.md
`

function task(name: string): string {
  return `---\nstatus: open\ndescription: ${name}\n---\n\n# ${name}\n`
}

/** A run started by a "previous process" and published into the test registry. */
async function stranded(
  source: string,
  repo = tempRepo({ "alpha.md": task("alpha"), "beta.md": task("beta") }),
  withhold = false,
) {
  const clock = new FakeClock()
  const child = new FakeChild()
  if (withhold) child.reply = () => null
  const deps = makeDeps(clock, child)
  const specPath = writeSpec(repo, source)
  const previous = makeService(deps, repo)
  const started = await previous.run({ spec: specPath, agent: "build" })
  const runDir = `${runRootOf(repo)}/${started.runId}`
  return { repo, clock, child, deps, previous, runDir, ...started }
}

/** Runtime deps whose supervise-only predicate reads one supervision state. */
function supervisedDeps(base: RuntimeDeps, supervision: Supervision): RuntimeDeps {
  return {
    ...base,
    superviseOnly: (runDir, dispatchedAt) => supervision.isSuperviseOnly(runDir, dispatchedAt),
  }
}

/** A service wired exactly as `setup` wires one: gate, hooks, and supervision. */
function supervisedService(deps: RuntimeDeps, repo: string, supervision: Supervision): MacroService {
  const { tickOne } = createTicker(() => [], deps, {
    beforeTick: (runDir) => supervision.refresh(runDir, deps.clock.now()),
    afterTick: (runDir) => supervision.settle(runDir),
  })
  return createService(deps, repo, tickOne, { supervision })
}

/** Adopt every stranded run under the repo, as `setup` does. */
function adopt(deps: RuntimeDeps, service: MacroService, repo: string, supervision: Supervision) {
  return adoptStrandedRuns({
    service,
    deps,
    roots: runRootsFor(repo),
    supervision,
    now: deps.clock.now(),
  })
}

/** The log's event names for one step. */
function eventsFor(runDir: string, step: string): string[] {
  return readLog(runDir, 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry.step === step)
    .map((entry) => String(entry.event))
}

function dispatchedIds(state: RunState): string[] {
  return Object.entries(state.steps)
    .filter(([, record]) => record.status === "dispatched")
    .map(([id]) => id)
}

/** Write the canonical return for one dispatched record. */
function writeReturn(state: RunState, runDir: string, stepId: string): void {
  const record = state.steps[stepId]
  if (!record?.sessionID) throw new Error(`step ${stepId} has no session`)
  writeJsonAtomic(record.returnPath, {
    step: stepId,
    session: record.sessionID,
    status: "ok",
    summary: "ok",
    artifacts: [],
  })
  void runDir
}

describe("supervise-only adoption on setup", () => {
  test("adopts a stranded running run with a recorded return and advances it without a second dispatch", async () => {
    const { repo, clock, deps, runDir } = await stranded(TWO)
    const before = readState(runDir) as RunState
    writeReturn(before, runDir, "s1")
    // A reload later than the stale window: the entry has no live owner.
    clock.advance(STALE_MS + 1)

    const supervision = createSupervision()
    const live = supervisedDeps(deps, supervision)
    const service = supervisedService(live, repo, supervision)
    expect(adopt(live, service, repo, supervision)).toContain(runDir)
    expect(supervision.isSuperviseOnly(runDir)).toBe(true)

    const ticker = createTicker(() => [runDir], live, {
      beforeTick: (dir) => supervision.refresh(dir, live.clock.now()),
      afterTick: (dir) => supervision.settle(dir),
    })
    await ticker.tick()

    const after = readState(runDir) as RunState
    expect(after.steps.s1.status).toBe("done")
    expect(after.steps.s2.status).toBe("dispatched")
    expect(eventsFor(runDir, "s1").filter((event) => event === "dispatch")).toHaveLength(1)
    expect(eventsFor(runDir, "s2").filter((event) => event === "dispatch")).toHaveLength(1)
  })

  test("a child this instance dispatches after adoption is reconciled when it dies without a return", async () => {
    const { repo, clock, child, deps, runDir } = await stranded(TWO_SKIP)
    const before = readState(runDir) as RunState
    writeReturn(before, runDir, "s1")
    // A reload later than the stale window: the entry has no live owner.
    clock.advance(STALE_MS + 1)

    const supervision = createSupervision()
    const live = supervisedDeps(deps, supervision)
    const service = supervisedService(live, repo, supervision)
    expect(adopt(live, service, repo, supervision)).toContain(runDir)
    // The tick that dispatches s2's child runs after the claim.
    clock.advance(1)

    const ticker = createTicker(() => [runDir], live, {
      beforeTick: (dir) => supervision.refresh(dir, live.clock.now()),
      afterTick: (dir) => supervision.settle(dir),
    })
    // The recorded return settles and this instance dispatches s2's own child.
    child.reply = () => null
    await ticker.tick()
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.steps.s2.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)
    expect(supervision.isSuperviseOnly(runDir)).toBe(true)

    // The child this instance dispatched dies without writing a return. The
    // guard covers only the children the run carried when the run was claimed,
    // so this one is nudged and failed like any normal dispatch.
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
    await ticker.tick()
    clock.advance(61_000)
    await ticker.tick()

    state = readState(runDir) as RunState
    expect(state.steps.s2.status).toBe("skipped")
    expect(eventsFor(runDir, "s2")).toContain("return_missing")
    expect(child.dispatches).toHaveLength(2)
  })

  test("a dispatched step with no return is never failed or re-dispatched past its grace and bound", async () => {
    const { repo, clock, child, deps, runDir } = await stranded(SINGLE, undefined, true)
    const supervision = createSupervision()
    const live = supervisedDeps(deps, supervision)
    expect(supervision.adopt(runDir, clock.now())).toBe(true)
    const before = readState(runDir) as RunState
    const step = dispatchedIds(before)[0]
    const session = before.steps[step].sessionID
    if (session === undefined) throw new Error("no session")

    // Drive the ticks through the ticker's settle path, so the mode flag is
    // read after `settle` has had its chance to clear it.
    const ticker = createTicker(() => [runDir], live, {
      beforeTick: (dir) => supervision.refresh(dir, live.clock.now()),
      afterTick: (dir) => supervision.settle(dir),
    })

    // The host resumed the child: first busy, then idle with no return.
    child.stateOf = () => ({
      outcome: null,
      idleAt: null,
      busyAt: clock.now(),
      background: false,
      backgroundObserved: true,
      liveDescendant: false,
      idleError: null,
    })
    clock.advance(2 * 60_000)
    await ticker.tick()

    child.stateOf = () => ({
      outcome: null,
      idleAt: clock.now(),
      busyAt: clock.now() - 1,
      background: false,
      backgroundObserved: true,
      liveDescendant: false,
      idleError: null,
    })
    // Past the child's idle grace, and past the step bound.
    clock.advance(60 * 60_000)
    await ticker.tick()
    await ticker.tick()

    // A terminal child with no return keeps the run supervise-only.
    expect(supervision.isSuperviseOnly(runDir)).toBe(true)
    const after = readState(runDir) as RunState
    expect(after.steps[step].status).toBe("dispatched")
    expect(after.steps[step].sessionID).toBe(session)
    expect(child.dispatches).toHaveLength(1)
    const events = eventsFor(runDir, step)
    for (const forbidden of ["bound_warning", "return_nudged", "return_missing", "bound_overrun"]) {
      expect(events).not.toContain(forbidden)
    }
  })

  test("supervision clears only once no step still holds a recorded child", async () => {
    const { repo, clock, child, deps, runDir } = await stranded(WIDTH, undefined, true)
    const supervision = createSupervision()
    const live = supervisedDeps(deps, supervision)
    expect(supervision.adopt(runDir, clock.now())).toBe(true)
    const ticker = createTicker(() => [runDir], live, {
      beforeTick: (dir) => supervision.refresh(dir, live.clock.now()),
      afterTick: (dir) => supervision.settle(dir),
    })

    let state = readState(runDir) as RunState
    const [first, second] = dispatchedIds(state)
    expect(second).toBeDefined()
    writeReturn(state, runDir, first)
    await ticker.tick()

    state = readState(runDir) as RunState
    expect(state.steps[first].status).toBe("done")
    expect(state.steps[second].status).toBe("dispatched")
    expect(supervision.isSuperviseOnly(runDir)).toBe(true)
    expect(child.dispatches).toHaveLength(2)

    writeReturn(state, runDir, second)
    await ticker.tick()
    state = readState(runDir) as RunState
    expect(state.steps[first].status).toBe("done")
    expect(state.steps[second].status).toBe("done")
    expect(dispatchedIds(state)).toEqual([])
    expect(supervision.isSuperviseOnly(runDir)).toBe(false)
  })

  test("a run started through run is never supervise-only and dispatches on its first tick", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const base = makeDeps(clock, child)
    const supervision = createSupervision()
    const live = supervisedDeps(base, supervision)
    const service = supervisedService(live, repo, supervision)
    const specPath = writeSpec(repo, SINGLE)
    const { runId } = await service.run({ spec: specPath, agent: "build" })
    const runDir = `${runRootOf(repo)}/${runId}`
    expect(supervision.isSuperviseOnly(runDir)).toBe(false)
    expect((readState(runDir) as RunState).steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(1)
  })

  test("a fresh heartbeat is not adopted, so two owners never tick one run", async () => {
    const { repo, clock, deps, runDir } = await stranded(SINGLE)
    const supervision = createSupervision()
    const live = supervisedDeps(deps, supervision)
    const service = supervisedService(live, repo, supervision)
    // The start publish is fresh: another instance owns the run.
    expect(adopt(live, service, repo, supervision)).not.toContain(runDir)
    expect(supervision.isSuperviseOnly(runDir)).toBe(false)
    clock.advance(STALE_MS + 1)
  })

  test("a paused or awaiting-operator run is not adopted on setup", async () => {
    const pausedRepo = tempRepo()
    const pausedClock = new FakeClock()
    const pausedChild = new FakeChild()
    const pausedDeps = makeDeps(pausedClock, pausedChild)
    const pausedService = makeService(pausedDeps, pausedRepo)
    const pausedSpec = writeSpec(pausedRepo, TWO)
    const paused = await pausedService.run({ spec: pausedSpec, agent: "build" })
    const pausedDir = `${runRootsFor(pausedRepo)[0]}/${paused.runId}`
    writeControl(pausedDir, "pause", pausedClock.now())
    await tick(pausedDir, pausedDeps)
    expect((readState(pausedDir) as RunState).run.status).toBe("paused")

    const askerRepo = tempRepo()
    const askerClock = new FakeClock()
    const askerChild = new FakeChild()
    const askerDeps = makeDeps(askerClock, askerChild)
    const askerService = makeService(askerDeps, askerRepo)
    const askerSpec = writeSpec(askerRepo, ASKER)
    const asker = await askerService.run({ spec: askerSpec, agent: "build" })
    const askerDir = `${runRootsFor(askerRepo)[0]}/${asker.runId}`
    expect((readState(askerDir) as RunState).run.status).toBe("awaiting_operator")

    pausedClock.advance(STALE_MS + 1)
    askerClock.advance(STALE_MS + 1)

    const pausedSupervision = createSupervision()
    const pausedLive = supervisedDeps(pausedDeps, pausedSupervision)
    const pausedSvc = supervisedService(pausedLive, pausedRepo, pausedSupervision)
    expect(adopt(pausedLive, pausedSvc, pausedRepo, pausedSupervision)).toEqual([])

    const askerSupervision = createSupervision()
    const askerLive = supervisedDeps(askerDeps, askerSupervision)
    const askerSvc = supervisedService(askerLive, askerRepo, askerSupervision)
    expect(adopt(askerLive, askerSvc, askerRepo, askerSupervision)).toEqual([])
  })

  test("a lease left by a crashed holder is taken over", async () => {
    const { repo, clock, deps, runDir } = await stranded(SINGLE)
    clock.advance(STALE_MS + 1)

    // A dead holder pid.
    writeJsonAtomic(leasePath(runDir), { pid: 999_999_999, token: "dead", at: clock.now() })
    const first = createSupervision()
    const firstLive = supervisedDeps(deps, first)
    const firstSvc = supervisedService(firstLive, repo, first)
    expect(adopt(firstLive, firstSvc, repo, first)).toContain(runDir)

    // A stale timestamp pins nothing even when the pid still runs.
    first.releaseAll()
    writeJsonAtomic(leasePath(runDir), { pid: process.pid, token: "stale", at: clock.now() - STALE_MS - 1 })
    const second = createSupervision()
    const secondLive = supervisedDeps(deps, second)
    const secondSvc = supervisedService(secondLive, repo, second)
    expect(adopt(secondLive, secondSvc, repo, second)).toContain(runDir)
  })
})

describe("supervision leases", () => {
  test("a second instance does not claim a live lease, and claims it after the first disposes", async () => {
    const { clock, runDir } = await stranded(SINGLE)
    const first = createSupervision()
    const second = createSupervision()
    expect(first.adopt(runDir, clock.now())).toBe(true)
    expect(second.adopt(runDir, clock.now())).toBe(false)
    expect(readLease(runDir)?.token).toBe(first.token)
    first.releaseAll()
    expect(readLease(runDir)).toBeNull()
    expect(second.adopt(runDir, clock.now())).toBe(true)
    second.releaseAll()
  })

  test("a setup cycle claims a stranded run and its dispose releases the lease", async () => {
    const { repo, clock, runDir } = await stranded(SINGLE)
    clock.advance(STALE_MS + 1)
    const setSpy = spyOn(globalThis, "setInterval").mockImplementation((() => 1) as never)
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((() => {}) as never)
    const ctx = setupContext(repo)
    const cleanup = await plugin.setup(ctx as never)
    expect(readLease(runDir)).not.toBeNull()
    expect(readFileSync(leasePath(runDir), "utf8")).toContain("token")
    if (typeof cleanup === "function") await cleanup()
    expect(readLease(runDir)).toBeNull()
    setSpy.mockRestore()
    clearSpy.mockRestore()
  })

  test("a second setup does not claim a held lease, and the next setup after a dispose does", async () => {
    const { repo, clock, runDir } = await stranded(SINGLE)
    clock.advance(STALE_MS + 1)
    const setSpy = spyOn(globalThis, "setInterval").mockImplementation((() => 1) as never)
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((() => {}) as never)

    const first = await plugin.setup(setupContext(repo) as never)
    const firstToken = readLease(runDir)?.token
    expect(firstToken).toBeDefined()

    const second = await plugin.setup(setupContext(repo) as never)
    expect(readLease(runDir)?.token).toBe(firstToken)

    if (typeof first === "function") await first()
    expect(readLease(runDir)).toBeNull()

    const third = await plugin.setup(setupContext(repo) as never)
    expect(readLease(runDir)?.token).not.toBe(firstToken)

    if (typeof third === "function") await third()
    if (typeof second === "function") await second()
    setSpy.mockRestore()
    clearSpy.mockRestore()
  })
})

/**
 * The minimal setup fake: enough of the host surface for `plugin.setup` to wire
 * its hooks, command, tool, and RPC registrations without a live server.
 */
describe("cross-repository adoption when a location is evicted", () => {
  test("a booted location adopts a stranded run from another repository only when adoption is global", async () => {
    const run = await stranded(TWO)
    const before = readState(run.runDir) as RunState
    writeReturn(before, run.runDir, "s1")
    // The owning location was evicted longer ago than the stale window.
    run.clock.advance(STALE_MS + 1)

    // A second location booted in an unrelated repository.
    const otherRepo = tempRepo({ "gamma.md": task("gamma") })
    const supervision = createSupervision()
    const live = supervisedDeps(run.deps, supervision)
    const service = supervisedService(live, otherRepo, supervision)

    // Scoped adoption never reaches a run outside this location's roots.
    expect(adopt(live, service, otherRepo, supervision)).not.toContain(run.runDir)

    // A global adoption takes it over in supervise-only mode.
    const adopted = adoptStrandedRuns({
      service,
      deps: live,
      roots: runRootsFor(otherRepo),
      supervision,
      now: live.clock.now(),
      allRepos: true,
    })
    expect(adopted).toContain(run.runDir)
    expect(supervision.isSuperviseOnly(run.runDir)).toBe(true)
  })
})

function setupContext(repo: string) {
  const noop = async () => {}
  return {
    location: { directory: repo },
    session: {
      create: async () => ({ id: "session-1" }),
      prompt: noop,
      interrupt: noop,
      get: async () => ({
        outcome: null,
        tokens: {},
        time: { busy: null, idle: null },
      }),
      list: async () => ({ data: [] }),
      update: noop,
      remove: noop,
      hook: async () => ({ dispose: noop }),
    },
    agent: { get: async () => ({ data: { id: "build" } }) },
    command: {
      list: async () => ({ data: [] }),
      transform: async () => ({ dispose: noop }),
    },
    tool: { transform: async () => ({ dispose: noop }) },
    rpc: { register: async () => ({ events: { emit: async () => {} }, dispose: noop }) },
  }
}
