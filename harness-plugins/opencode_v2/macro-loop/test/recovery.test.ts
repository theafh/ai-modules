import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { MacroRoots } from "../src/macros.js"
import {
  createRegistry,
  entryOf,
  formatRegistryDetail,
  formatRegistryReport,
  livenessOf,
  overlaySnapshot,
  queryRegistry,
  recoveryHintOf,
  type RegistryEntry,
} from "../src/registry.js"
import { startRun } from "../src/run.js"
import { createService, type MacroService } from "../src/service.js"
import { formatSnapshot, type RunSnapshot } from "../src/snapshot.js"
import {
  controlPath,
  readState,
  runRootOf,
  writeState,
  type RunState,
  type StepStatus,
} from "../src/state.js"
import { tick } from "../src/tick.js"
import { createTicker } from "../src/ticker.js"
import { macroTools, type MacroToolContext } from "../src/tool.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"

// These tests launch the CLI as a subprocess, and its startup alone can pass
// Bun's five-second default while the machine is busy.
setDefaultTimeout(30_000)

const BIN = join(import.meta.dir, "..", "bin", "macro.ts")
const NOW = 1_700_000_000_000
const STALE = 10 * 60_000

const TWO = `macro two
step implement tasks/alpha.md
step implement tasks/beta.md
`

/** A registry entry a test controls completely, so liveness is explicit. */
function fakeEntry(over: Partial<RegistryEntry> & { runId: string }): RegistryEntry {
  const { runId, currentWorkItem, ...rest } = over
  return {
    version: 1,
    runId,
    status: "running",
    repo: "/repo",
    repoRoot: "/repo",
    worktree: false,
    runDir: `/repo/.macro-loop/${runId}`,
    specPath: "/repo/run.macro",
    specName: "run",
    agent: "build",
    startedAt: new Date(NOW).toISOString(),
    elapsedMs: 0,
    heartbeatAt: new Date(NOW).toISOString(),
    pid: 1234,
    originSessionID: null,
    active: true,
    stepIndex: 0,
    totalSteps: 2,
    currentStep: null,
    currentWorkItem: currentWorkItem ?? null,
    openQuestions: [],
    budgets: {
      iterations: { used: 0, total: 10 },
      wallclock: { used: 0, total: null },
      tokens: { used: 0, total: null },
      consecutiveErrors: { used: 0, total: 3 },
    },
    spentTokens: 0,
    source: "registry",
    ...rest,
  }
}

/** A real run started by a "previous process" and published into the test registry. */
async function makeRun(repo = tempRepo()) {
  const clock = new FakeClock(NOW)
  const child = new FakeChild()
  const deps = makeDeps(clock, child)
  const specPath = writeSpec(repo, TWO)
  const started = await startRun({
    specPath,
    repo,
    agent: "build",
    originSessionID: "origin-1",
    deps,
  })
  return { repo, clock, child, deps, ...started, runDir: `${runRootOf(repo)}/${started.runId}` }
}

function tempRegistry(): string {
  return mkdtempSync(join(tmpdir(), "macro-loop-recovery-"))
}

/** A service reading one registry directory. */
function serviceOver(repo: string, dir: string, clock = new FakeClock(NOW)): MacroService {
  const deps = { ...makeDeps(clock, new FakeChild()), registry: createRegistry(dir) }
  return createService(deps, repo, createTicker(() => [], deps).tickOne)
}

function cli(args: string[], cwd: string, env: Record<string, string>) {
  const result = Bun.spawnSync(["bun", BIN, ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  })
  return {
    code: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }
}

function toolContext(service: MacroService, repo: string): MacroToolContext {
  const roots: MacroRoots = { user: "", repo: "", shipped: "" }
  return {
    service,
    roots,
    baseDir: repo,
    repo,
    repoIsGit: false,
    by: "tester",
    findReturnTarget: () => null,
    now: () => NOW,
  }
}

describe("resume names the right recovery", () => {
  test("a tracked running run that is not supervise-only names the reload-then-resume path", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const service = makeService(deps, repo)
    const specPath = writeSpec(repo, TWO)
    const { runId } = await service.run({ spec: specPath, agent: "build" })

    const result = await service.resume({ run: runId })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("run is running")
    expect(result.error).toContain("reload the plugin")
    expect(result.error).toContain("then resume")
  })

  test("an untracked running run is still adopted", async () => {
    const { repo, runId } = await makeRun()
    const service = makeService(makeDeps(new FakeClock(NOW), new FakeChild()), repo)
    const result = await service.resume({ run: runId })
    expect(result).toEqual({ ok: true })
  })

  test("a tracked supervise-only run takes the takeover path, not the reload diagnostic", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const base = makeDeps(clock, child)
    const supervision = { token: "t", adopted: new Set<string>() }
    // A minimal supervision fake: the service only reads the mode and clears it.
    const mode = {
      isSuperviseOnly: (runDir: string) => supervision.adopted.has(runDir),
      leave: (runDir: string) => supervision.adopted.delete(runDir),
    }
    const deps = { ...base, superviseOnly: (runDir: string) => mode.isSuperviseOnly(runDir) }
    const service = createService(deps, repo, createTicker(() => [], deps).tickOne, {
      supervision: mode as never,
    })
    const specPath = writeSpec(repo, TWO)
    const { runId } = await service.run({ spec: specPath, agent: "build" })
    const runDir = `${runRootOf(repo)}/${runId}`
    supervision.adopted.add(runDir)

    const result = await service.resume({ run: runId })
    expect(result).toEqual({ ok: true })
    expect(mode.isSuperviseOnly(runDir)).toBe(false)
    // The takeover tick ran normally: the recorded return settled and the next
    // step dispatched.
    const state = readState(runDir)
    expect(state?.steps.s1.status).toBe("done")
    expect(state?.steps.s2.status).toBe("dispatched")
  })
})

describe("recovery hints", () => {
  test("a live pid gets the resume-first recipe and names the run's own checkout", () => {
    const entry = fakeEntry({
      runId: "run-live",
      pid: process.pid,
      heartbeatAt: new Date(NOW - STALE).toISOString(),
    })
    const hint = recoveryHintOf(entry, NOW)
    expect(hint).toContain("macro resume run-live --repo /repo")
    expect(hint).toContain('if it refuses with "run is running"')
    expect(hint).toContain("reload the plugin, then resume")
    expect(hint).not.toContain("stop that process first")
    expect(hint?.startsWith("run 'macro resume")).toBe(true)
  })

  test("a dead or absent pid gets the adopt recipe", () => {
    const dead = recoveryHintOf(
      fakeEntry({ runId: "run-dead", pid: 999_999_999, heartbeatAt: new Date(NOW - STALE).toISOString() }),
      NOW,
    )
    expect(dead).toBe("no live owner; run 'macro resume run-dead --repo /repo' to adopt")
    const absent = recoveryHintOf(
      fakeEntry({ runId: "run-none", pid: null, heartbeatAt: new Date(NOW - STALE).toISOString() }),
      NOW,
    )
    expect(absent).toBe("no live owner; run 'macro resume run-none --repo /repo' to adopt")
  })

  test("a worktree entry names its own checkout, not its main worktree", () => {
    const entry = fakeEntry({
      runId: "run-wt",
      repo: "/repo/wt",
      repoRoot: "/repo",
      worktree: true,
      pid: process.pid,
      heartbeatAt: new Date(NOW - STALE).toISOString(),
    })
    const hint = recoveryHintOf(entry, NOW)
    expect(hint).toContain("macro resume run-wt --repo /repo/wt")
    expect(hint).not.toContain("--repo /repo ")
  })

  test("a live entry carries no hint", () => {
    const live = fakeEntry({ runId: "run-fresh", pid: process.pid, heartbeatAt: new Date(NOW).toISOString() })
    expect(recoveryHintOf(live, NOW)).toBeNull()
  })

  test("a stalled awaiting-operator entry carries the answer-then-resume recipe", () => {
    const parked = fakeEntry({
      runId: "run-parked",
      status: "awaiting_operator",
      pid: process.pid,
      heartbeatAt: new Date(NOW - STALE).toISOString(),
      openQuestions: ["s2"],
    })
    const hint =
      `run is awaiting an operator answer; run 'macro answer run-parked s2 "<answer>" --repo /repo', then 'macro resume run-parked --repo /repo' to adopt`
    expect(recoveryHintOf(parked, NOW)).toBe(hint)
    const report = queryRegistry([parked], {}, NOW)
    const overview = formatRegistryReport(report)
    expect(overview).toContain("run-parked stalled")
    expect(overview).toContain(hint)
    const detail = formatRegistryDetail(report.entries[0], NOW)
    expect(detail.split("\n")[0]).toBe(`run run-parked status awaiting_operator stalled; ${hint}`)
    const snapshot: RunSnapshot = {
      id: "run-parked",
      status: "awaiting_operator",
      startedAt: new Date(NOW).toISOString(),
      elapsedMs: 0,
      stepIndex: 0,
      totalSteps: 2,
      iterations: { used: 0, total: 10 },
      wallclock: { used: 0, total: null },
      tokens: { used: 0, total: null },
      consecutiveErrors: { used: 0, total: 3 },
      currentStep: null,
      currentWorkItem: null,
      progress: {
        completed: 0,
        skipped: 0,
        failed: 0,
        currentVerb: null,
        elapsedMs: null,
        boundMs: null,
        lastFailure: null,
      },
      openQuestions: ["s2"],
      liveness: "stalled",
      recoveryHint: hint,
    }
    expect(formatSnapshot(snapshot)).toContain(hint)
  })

  test("the parked recipe names no step when no open question is readable", () => {
    const entry = fakeEntry({
      runId: "run-wt",
      status: "awaiting_operator",
      repo: "/repo/wt",
      repoRoot: "/repo",
      worktree: true,
      pid: process.pid,
      heartbeatAt: new Date(NOW - STALE).toISOString(),
      openQuestions: [],
      currentStep: {
        id: "s3",
        verb: "implement",
        attempts: 1,
        dispatchedAt: null,
        elapsedMs: 0,
        boundMs: 0,
      },
    })
    const hint = recoveryHintOf(entry, NOW)
    // `macro answer` refuses any step that is not parked, so the dispatched
    // sibling `currentStep` names must never reach the printed command.
    expect(hint).not.toContain("macro answer")
    expect(hint).not.toContain("s3")
    expect(hint).toContain(`macro resume run-wt --repo /repo/wt`)
  })

  test("a live awaiting-operator entry carries no hint", () => {
    const live = fakeEntry({
      runId: "run-live-parked",
      status: "awaiting_operator",
      pid: process.pid,
      heartbeatAt: new Date(NOW).toISOString(),
      openQuestions: ["s2"],
    })
    expect(recoveryHintOf(live, NOW)).toBeNull()
  })

  test("a paused stalled entry carries a hint", () => {
    const paused = fakeEntry({
      runId: "run-paused",
      status: "paused",
      pid: process.pid,
      heartbeatAt: new Date(NOW - STALE).toISOString(),
    })
    expect(recoveryHintOf(paused, NOW)).toContain("macro resume run-paused --repo /repo")
  })

  test("overview and detail carry the hint on the stalled entry's own line", () => {
    const entry = fakeEntry({
      runId: "run-stalled",
      pid: process.pid,
      heartbeatAt: new Date(NOW - STALE).toISOString(),
    })
    const report = queryRegistry([entry], {}, NOW)
    const overview = formatRegistryReport(report)
    expect(overview.split("\n")).toHaveLength(1)
    expect(overview).toContain("macro resume run-stalled --repo /repo")
    const detail = formatRegistryDetail(report.entries[0], NOW)
    expect(detail.split("\n")[0]).toContain("run run-stalled status running stalled;")
    expect(detail).toContain("macro resume run-stalled --repo /repo")
  })

  test("a live entry prints its live label and no hint in overview, detail, and snapshot", () => {
    const entry = fakeEntry({ runId: "run-fresh", pid: process.pid, heartbeatAt: new Date(NOW).toISOString() })
    const report = queryRegistry([entry], {}, NOW)
    expect(formatRegistryReport(report)).toContain("run-fresh live")
    expect(formatRegistryReport(report)).not.toContain("macro resume")
    const detail = formatRegistryDetail(report.entries[0], NOW)
    expect(detail.split("\n")[0]).toBe("run run-fresh status running live")
    const snapshot: RunSnapshot = {
      id: "run-fresh",
      status: "running",
      startedAt: new Date(NOW).toISOString(),
      elapsedMs: 0,
      stepIndex: 0,
      totalSteps: 2,
      iterations: { used: 0, total: 10 },
      wallclock: { used: 0, total: null },
      tokens: { used: 0, total: null },
      consecutiveErrors: { used: 0, total: 3 },
      currentStep: null,
      currentWorkItem: null,
      progress: {
        completed: 0,
        skipped: 0,
        failed: 0,
        currentVerb: null,
        elapsedMs: null,
        boundMs: null,
        lastFailure: null,
      },
      openQuestions: [],
      liveness: "live",
    }
    const text = formatSnapshot(snapshot)
    expect(text.split("\n")[0]).toBe("run run-fresh status running live")
    expect(text).not.toContain("macro resume")
  })
})

describe("status carries the label and hint", () => {
  test("a stalled run's status carries its liveness and hint by id and from latestRun", async () => {
    const { repo, runId, runDir } = await makeRun()
    const state = readState(runDir)
    if (state === null) throw new Error("no state")
    const dir = tempRegistry()
    createRegistry(dir).publish(
      entryOf({
        runDir,
        state,
        now: NOW - STALE,
        source: "registry",
        heartbeatAt: new Date(NOW - STALE).toISOString(),
        pid: process.pid,
      }),
    )
    const service = serviceOver(repo, dir)

    const byId = service.status({ run: runId, repo }) as RunSnapshot
    expect(byId.liveness).toBe("stalled")
    expect(byId.recoveryHint).toContain(`macro resume ${runId} --repo ${repo}`)
    expect(formatSnapshot(byId)).toContain("stalled;")

    const latest = service.status({ repo }) as RunSnapshot
    expect(latest.id).toBe(runId)
    expect(latest.liveness).toBe("stalled")
    expect(latest.recoveryHint).toContain(`macro resume ${runId} --repo ${repo}`)
  })

  test("the macro_status tool prints the same label and hint", async () => {
    const { repo, runId, runDir } = await makeRun()
    const state = readState(runDir)
    if (state === null) throw new Error("no state")
    const dir = tempRegistry()
    createRegistry(dir).publish(
      entryOf({
        runDir,
        state,
        now: NOW - STALE,
        source: "registry",
        heartbeatAt: new Date(NOW - STALE).toISOString(),
        pid: process.pid,
      }),
    )
    const service = serviceOver(repo, dir)
    const tool = macroTools(toolContext(service, repo)).find((candidate) => candidate.name === "macro_status")
    if (tool === undefined) throw new Error("no macro_status tool")
    const byId = await tool.execute({ run: runId, repo }, "session-1")
    expect(byId).toContain("stalled;")
    expect(byId).toContain(`macro resume ${runId} --repo ${repo}`)
    const latest = await tool.execute({ repo }, "session-1")
    expect(latest).toContain("stalled;")
  })

  test("a run with no registry entry, and a service with no registry, render exactly as today", async () => {
    const { repo, runId } = await makeRun()
    const empty = serviceOver(repo, tempRegistry())
    const snapshot = empty.status({ run: runId, repo }) as RunSnapshot
    expect("liveness" in snapshot).toBe(false)
    expect("recoveryHint" in snapshot).toBe(false)
    expect(formatSnapshot(snapshot).split("\n")[0]).toBe(`run ${runId} status running`)

    const base = makeDeps(new FakeClock(NOW), new FakeChild())
    const noRegistry = createService(
      { clock: base.clock, spawner: base.spawner, runRoot: base.runRoot },
      repo,
      createTicker(() => [], base).tickOne,
    )
    const plain = noRegistry.status({ run: runId, repo }) as RunSnapshot
    expect("liveness" in plain).toBe(false)
    expect(formatSnapshot(plain).split("\n")[0]).toBe(`run ${runId} status running`)
  })

  test("a live entry attaches its label with no hint", async () => {
    const { repo, runId, runDir } = await makeRun()
    const state = readState(runDir)
    if (state === null) throw new Error("no state")
    const dir = tempRegistry()
    createRegistry(dir).publish(
      entryOf({
        runDir,
        state,
        now: NOW,
        source: "registry",
        heartbeatAt: new Date(NOW).toISOString(),
        pid: process.pid,
      }),
    )
    const snapshot = serviceOver(repo, dir).status({ run: runId, repo }) as RunSnapshot
    expect(snapshot.liveness).toBe("live")
    expect("recoveryHint" in snapshot).toBe(false)
    expect(formatSnapshot(snapshot).split("\n")[0]).toBe(`run ${runId} status running live`)
  })
})

describe("the shell and the server render one entry the same way", () => {
  test("the test process prints the resume-first hint for a spawned live child's pid", async () => {
    const { repo, runId, runDir } = await makeRun()
    const state = readState(runDir)
    if (state === null) throw new Error("no state")
    const dir = tempRegistry()
    const spawned = Bun.spawn(["sleep", "30"])
    try {
      createRegistry(dir).publish(
        entryOf({
          runDir,
          state,
          now: NOW - STALE,
          source: "registry",
          heartbeatAt: new Date(NOW - STALE).toISOString(),
          pid: spawned.pid,
        }),
      )
      const service = serviceOver(repo, dir)
      const snapshot = service.status({ run: runId, repo }) as RunSnapshot
      const snapshotText = formatSnapshot(snapshot)
      const report = queryRegistry(createRegistry(dir).read(), {}, NOW)
      const overview = formatRegistryReport(report)
      expect(snapshotText).toContain("reload the plugin, then resume")
      expect(overview).toContain("reload the plugin, then resume")
      expect(snapshotText).toContain(`macro resume ${runId} --repo ${repo}`)
      expect(overview).toContain(`macro resume ${runId} --repo ${repo}`)
      expect(overview).not.toContain("stop that process first")
    } finally {
      spawned.kill()
    }
  })

  test("the CLI status and an in-process service render one stalled entry identically", async () => {
    const { repo, runId, runDir } = await makeRun()
    const state = readState(runDir)
    if (state === null) throw new Error("no state")
    const dir = tempRegistry()
    createRegistry(dir).publish(
      entryOf({
        runDir,
        state,
        now: NOW - STALE,
        source: "registry",
        heartbeatAt: new Date(NOW - STALE).toISOString(),
        pid: process.pid,
      }),
    )
    const env = { MACRO_LOOP_REGISTRY_DIR: dir }
    const plain = cli(["status", runId, "--repo", repo], repo, env)
    expect(plain.code).toBe(0)
    const parsed = cli(["status", runId, "--repo", repo, "--json"], repo, env)
    const cliSnapshot = JSON.parse(parsed.stdout) as RunSnapshot
    const serviceSnapshot = serviceOver(repo, dir).status({ run: runId, repo }) as RunSnapshot
    expect(cliSnapshot.liveness).toBe(serviceSnapshot.liveness)
    expect(cliSnapshot.recoveryHint).toBe(serviceSnapshot.recoveryHint)
    expect(plain.stdout).toContain("stalled;")
    expect(plain.stdout).toContain(`macro resume ${runId} --repo ${repo}`)
  })
})

describe("step-scoped requeue recovery", () => {
  const PARALLEL = `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`

  async function parallelRun() {
    const repo = tempRepo({
      "a.md": "---\nstatus: open\ndescription: a\n---\n\n# a\n",
      "b.md": "---\nstatus: open\ndescription: b\n---\n\n# b\n",
    })
    const clock = new FakeClock(NOW)
    const child = new FakeChild()
    child.reply = () => null
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, PARALLEL)
    const started = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    const runDir = `${runRootOf(repo)}/${started.runId}`
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    const dispatched = Object.values(state.steps).filter(
      (record) => record.status === "dispatched",
    )
    return { repo, clock, child, deps, runId: started.runId, runDir, state, dispatched }
  }

  test("requeue resets only the named dispatched record and interrupts only its child", async () => {
    const { repo, child, deps, runId, runDir, dispatched } = await parallelRun()
    expect(dispatched).toHaveLength(2)
    const [target, sibling] = dispatched
    const targetSession = target.sessionID as string
    const siblingSession = sibling.sessionID as string
    const seeded = readState(runDir) as RunState
    seeded.steps[target.id].retries = 3
    writeState(runDir, seeded)

    const service = makeService(deps, repo)
    expect(service.requeue({ run: runId, step: target.id, repo })).toEqual({ ok: true })
    expect(existsSync(controlPath(runDir))).toBe(true)
    await tick(runDir, deps)

    const after = readState(runDir) as RunState
    expect(after.steps[target.id].status).toBe("pending")
    expect(after.steps[target.id].retries).toBe(0)
    expect(after.steps[target.id].dispatchedAt).toBeUndefined()
    expect(after.steps[sibling.id].status).toBe("dispatched")
    expect(child.interrupted).toEqual([targetSession])
    expect(child.archived).toContainEqual({ sessionID: targetSession, archived: true })
    expect(child.archived.some((entry) => entry.sessionID === siblingSession)).toBe(false)
    expect(after.abandonedSessions).toContainEqual({
      sessionID: targetSession,
      step: target.id,
    })
    // The requeue tick ends before `schedule`, so no fresh attempt dispatches yet.
    expect(child.dispatches).toHaveLength(2)
    expect(existsSync(controlPath(runDir))).toBe(false)
  })

  test("requeue accepts only a dispatched record and refuses every other status", async () => {
    const { repo, deps, runId, runDir } = await makeRun()
    const service = makeService(deps, repo)
    const others: StepStatus[] = [
      "pending",
      "returned",
      "verified",
      "done",
      "failed",
      "skipped",
      "abandoned",
      "parked",
    ]
    for (const status of others) {
      const state = readState(runDir) as RunState
      state.steps.s1.status = status
      writeState(runDir, state)
      const result = service.requeue({ run: runId, step: "s1", repo })
      expect({ status, result }).toEqual({
        status,
        result: { ok: false, error: `step 's1' is ${status}, not dispatched` },
      })
      expect(existsSync(controlPath(runDir))).toBe(false)
    }
    const state = readState(runDir) as RunState
    state.steps.s1.status = "dispatched"
    writeState(runDir, state)
    expect(service.requeue({ run: runId, step: "s1", repo })).toEqual({ ok: true })
    expect(existsSync(controlPath(runDir))).toBe(true)
  })

  test("the hint names the stuck dispatched record's own step id when currentStep is a sibling", async () => {
    const { repo, clock, deps, runId, runDir, dispatched } = await parallelRun()
    const [display, stuck] = dispatched
    const state = readState(runDir) as RunState
    state.steps[display.id].dispatchedAt = clock.now()
    state.steps[stuck.id].dispatchedAt = clock.now() - 40 * 60_000
    writeState(runDir, state)
    const fresh = readState(runDir) as RunState
    const entry = entryOf({
      runDir,
      state: fresh,
      now: clock.now(),
      source: "registry",
      heartbeatAt: new Date(clock.now()).toISOString(),
      pid: process.pid,
    })
    expect(entry.currentStep?.id).toBe(display.id)
    expect(entry.dispatchedSteps?.map((step) => step.id)).toEqual([display.id, stuck.id])

    const hint = recoveryHintOf(entry, clock.now())
    expect(hint).toContain(`macro requeue ${runId} ${stuck.id} --repo ${repo}`)
    expect(hint).not.toContain(` ${display.id} `)
    expect(recoveryHintOf(entry, clock.now(), "tool")).toContain(
      `macro_requeue ${runId} ${stuck.id} --repo ${repo}`,
    )

    // The id the hint names is the one the step-scoped control accepts.
    const service = makeService(deps, repo)
    expect(service.requeue({ run: runId, step: stuck.id, repo })).toEqual({ ok: true })

    // Both builders publish the dispatched-step list, and the detail formatter lists each entry.
    const overlay = overlaySnapshot(
      { ...entry, dispatchedSteps: undefined },
      fresh,
      clock.now(),
    )
    expect(overlay.dispatchedSteps?.map((step) => step.id)).toEqual([display.id, stuck.id])
    expect(recoveryHintOf(overlay, clock.now())).toContain(stuck.id)
    const detail = formatRegistryDetail(
      { ...entry, liveness: livenessOf(entry, clock.now()) },
      clock.now(),
    )
    expect(detail).toContain(`dispatched ${display.id}`)
    expect(detail).toContain(`dispatched ${stuck.id}`)
    expect(detail).toContain("session")
  })

  test("a fresh dispatch within its bound carries no hint, and a null dispatchedAt is never stale", () => {
    const fresh = fakeEntry({
      runId: "run-fresh-dispatch",
      pid: process.pid,
      heartbeatAt: new Date(NOW).toISOString(),
      dispatchedSteps: [
        {
          id: "s1",
          verb: "implement",
          dispatchedAt: new Date(NOW - 60_000).toISOString(),
          elapsedMs: 60_000,
          boundMs: 30 * 60_000,
          session: "child-1",
        },
      ],
    })
    expect(recoveryHintOf(fresh, NOW)).toBeNull()

    const undispatched = fakeEntry({
      runId: "run-no-dispatch-time",
      pid: process.pid,
      heartbeatAt: new Date(NOW).toISOString(),
      dispatchedSteps: [
        {
          id: "s1",
          verb: "implement",
          dispatchedAt: null,
          elapsedMs: 60 * 60_000,
          boundMs: 30 * 60_000,
        },
      ],
    })
    expect(recoveryHintOf(undispatched, NOW)).toBeNull()
  })

  test("a status-less legacy entry with no dispatched-step list falls back to run-level wording with no step id", () => {
    const legacy = fakeEntry({
      runId: "run-legacy-stale",
      pid: process.pid,
      heartbeatAt: new Date(NOW).toISOString(),
      currentStep: {
        id: "s1",
        verb: "implement",
        attempts: 1,
        dispatchedAt: new Date(NOW - 40 * 60_000).toISOString(),
        elapsedMs: 40 * 60_000,
        boundMs: 30 * 60_000,
      },
    })
    expect(legacy.currentStep?.status).toBeUndefined()
    const hint = recoveryHintOf(legacy, NOW)
    expect(hint).toContain(`macro requeue run-legacy-stale <step> --repo /repo`)
    expect(hint).not.toContain(" s1 ")
  })

  test("a parked or returned current step past its bound emits no requeue recipe", () => {
    for (const status of ["parked", "returned"] as const) {
      const entry = fakeEntry({
        runId: `run-${status}-past-bound`,
        status: status === "parked" ? "awaiting_operator" : "running",
        currentStep: {
          id: "s1",
          verb: "implement",
          attempts: 1,
          dispatchedAt: new Date(NOW - 40 * 60_000).toISOString(),
          elapsedMs: 40 * 60_000,
          boundMs: 30 * 60_000,
          status,
        },
      })
      expect(recoveryHintOf(entry, NOW)).toBeNull()
    }
  })
})
