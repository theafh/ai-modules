import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { writeJsonAtomic } from "../src/atomic.js"
import { executeCommand, type CommandContext } from "../src/command.js"
import { writeControl } from "../src/control.js"
import type { RuntimeDeps } from "../src/deps.js"
import type { MacroRoots } from "../src/macros.js"
import {
  createRegistry,
  defaultRegistryDir,
  formatRegistryReport,
  livenessOf,
  queryRegistry,
  RETENTION_MS,
  type RegistryEntry,
} from "../src/registry.js"
import { startRun } from "../src/run.js"
import { summaryFrom } from "../src/summary.js"
import { readState, runRootOf, statePath, type RunState } from "../src/state.js"
import { createTicker } from "../src/ticker.js"
import { tick } from "../src/tick.js"
import { macroTools, type MacroToolContext } from "../src/tool.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"

// These tests launch the CLI as a subprocess, and its startup alone can pass
// Bun's five-second default while the machine is busy.
setDefaultTimeout(30_000)

const BIN = join(import.meta.dir, "..", "bin", "macro.ts")
const NOW = 1_700_000_000_000

const SINGLE = `macro one
step implement tasks/alpha.md
`
const TWO = `macro two
step implement tasks/alpha.md
step implement tasks/beta.md
`

function tempRegistry(): string {
  return mkdtempSync(join(tmpdir(), "macro-loop-registry-test-"))
}

/** Runtime deps over a fake clock and child, publishing into `dir`. */
function depsWith(clock: FakeClock, child: FakeChild, dir: string): RuntimeDeps {
  return { ...makeDeps(clock, child), registry: createRegistry(dir) }
}

/** A complete registry entry, so a test can control liveness directly. */
function fakeEntry(over: Partial<RegistryEntry> & { runId: string }): RegistryEntry {
  const { runId, currentWorkItem, ...rest } = over
  return {
    version: 1,
    runId,
    status: "running",
    repo: "/repo",
    repoRoot: "/repo",
    worktree: false,
    runDir: `/repo/.macro-loop/${over.runId}`,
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

async function boot(source: string, dir: string, runId?: string, repo = tempRepo()) {
  const clock = new FakeClock(NOW)
  const child = new FakeChild()
  const deps = depsWith(clock, child, dir)
  const specPath = writeSpec(repo, source)
  const started = await startRun({
    specPath,
    repo,
    agent: "build",
    originSessionID: "origin-1",
    deps,
    ...(runId !== undefined ? { runId } : {}),
  })
  return { repo, clock, child, deps, ...started }
}

function commandCtx(service: ReturnType<typeof makeService>, repo: string, text: string): CommandContext {
  return {
    text,
    sessionID: "session-1",
    service,
    roots: { user: "", repo: "", shipped: "" },
    baseDir: repo,
    repo,
    repoIsGit: false,
    by: "tester",
  }
}

function toolCtx(service: ReturnType<typeof makeService>, repo: string): MacroToolContext {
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

function cli(args: string[], cwd: string, env: Record<string, string>) {
  const result = Bun.spawnSync(["bun", BIN, ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  })
  return {
    code: result.exitCode ?? 1,
    stdout: result.stdout.toString().trim(),
    stderr: result.stderr.toString(),
  }
}

describe("registry store", () => {
  test("publishes two run ids and reads both, skipping corrupt and .tmp files", () => {
    const dir = tempRegistry()
    const registry = createRegistry(dir)
    registry.publish(fakeEntry({ runId: "run-a" }))
    registry.publish(fakeEntry({ runId: "run-b" }))
    expect(registry.read().map((entry) => entry.runId).sort()).toEqual(["run-a", "run-b"])

    writeFileSync(join(dir, "corrupt.json"), "{ not json")
    writeFileSync(join(dir, "stray.json.tmp"), "{}")
    writeFileSync(join(dir, "unknown-version.json"), JSON.stringify({ version: 99, runId: "x" }))
    expect(registry.read().map((entry) => entry.runId).sort()).toEqual(["run-a", "run-b"])

    expect(createRegistry(join(dir, "missing")).read()).toEqual([])
  })

  test("defaultRegistryDir resolves under the process temp root", () => {
    expect(defaultRegistryDir().startsWith(tmpdir())).toBe(true)
  })
})

describe("prune", () => {
  /** An existing run directory a prune can still address. */
  function existingRunDir(): string {
    return mkdtempSync(join(tmpdir(), "macro-loop-run-"))
  }

  /** A path no run directory occupies, so an entry naming it is unreachable. */
  function missingRunDir(runId: string): string {
    return join(tmpdir(), `macro-loop-gone-${runId}-${Date.now()}`)
  }

  test("a legacy stopped entry reads terminal and the retention prune removes it", () => {
    const dir = tempRegistry()
    const registry = createRegistry(dir)
    const runDir = existingRunDir()
    registry.publish(
      fakeEntry({
        runId: "run-legacy-stopped",
        status: "stopped",
        active: true,
        runDir,
        heartbeatAt: new Date(NOW - RETENTION_MS - 60_000).toISOString(),
      }),
    )

    const entry = registry.read().find((candidate) => candidate.runId === "run-legacy-stopped")
    expect(entry).toBeDefined()
    expect(entry?.active).toBe(true)
    expect(livenessOf(entry as RegistryEntry, NOW)).toBe("terminal")

    registry.prune(NOW)
    expect(registry.read().map((candidate) => candidate.runId)).not.toContain("run-legacy-stopped")
  })

  test("a gone run directory is pruned while a live entry beside it survives", () => {
    const dir = tempRegistry()
    const registry = createRegistry(dir)
    const liveDir = existingRunDir()
    registry.publish(
      fakeEntry({ runId: "run-gone", runDir: missingRunDir("run-gone") }),
    )
    registry.publish(
      fakeEntry({ runId: "run-live-survivor", status: "running", active: true, runDir: liveDir }),
    )

    registry.prune(NOW)

    const ids = registry.read().map((candidate) => candidate.runId)
    expect(ids).not.toContain("run-gone")
    expect(ids).toContain("run-live-survivor")
  })

  test("a stopped entry with an existing run dir inside the retention window stays", () => {
    const dir = tempRegistry()
    const registry = createRegistry(dir)
    const runDir = existingRunDir()
    registry.publish(
      fakeEntry({
        runId: "run-stopped-fresh",
        status: "stopped",
        active: true,
        runDir,
        heartbeatAt: new Date(NOW).toISOString(),
      }),
    )

    registry.prune(NOW)

    expect(registry.read().map((candidate) => candidate.runId)).toContain("run-stopped-fresh")
  })

  test("summaryFrom counts a legacy stopped entry as neither running nor stalled", () => {
    const dir = tempRegistry()
    const registry = createRegistry(dir)
    registry.publish(
      fakeEntry({
        runId: "run-legacy-summary",
        status: "stopped",
        active: true,
        runDir: existingRunDir(),
        heartbeatAt: new Date(NOW - 5 * 60_000).toISOString(),
      }),
    )

    const report = queryRegistry(registry.read(), {}, NOW)
    expect(report.entries[0]?.liveness).toBe("terminal")
    expect(summaryFrom(report)).toEqual({
      health: "green",
      running: 0,
      stalled: 0,
      runs: [],
      text: "0 running · 0 stalled",
    })
  })
})

describe("tick publishing", () => {
  test("a tick publishes position and heartbeat, advances it, then publishes done", async () => {
    const dir = tempRegistry()
    const { repo, clock, deps, runId } = await boot(TWO, dir)
    const runDir = join(runRootOf(repo), runId)

    await tick(runDir, deps)
    let entry = createRegistry(dir).read().find((candidate) => candidate.runId === runId)
    expect(entry).toBeDefined()
    expect(entry?.status).toBe("running")
    expect(entry?.stepIndex).toBe(0)
    expect(entry?.currentStep?.id).toBe("s1")
    expect(entry?.currentStep?.verb).toBe("implement")
    expect(entry?.heartbeatAt).toBe(new Date(clock.now()).toISOString())
    const firstHeartbeat = entry?.heartbeatAt

    clock.advance(30_000)
    await tick(runDir, deps)
    entry = createRegistry(dir).read().find((candidate) => candidate.runId === runId)
    expect(entry?.heartbeatAt).not.toBe(firstHeartbeat)
    expect(entry?.heartbeatAt).toBe(new Date(clock.now()).toISOString())
    expect(entry?.stepIndex).toBe(1)

    await tick(runDir, deps)
    entry = createRegistry(dir).read().find((candidate) => candidate.runId === runId)
    expect(entry?.status).toBe("done")
    expect(entry?.active).toBe(false)

    // A completed run's overview line clamps to `step M/M`.
    const service = makeService(deps, repo)
    const report = service.registry({})
    const line = formatRegistryReport(report)
      .split("\n")
      .find((candidate) => candidate.startsWith(runId))
    expect(line).toContain("step 2/2")
  })

  test("a publish that throws leaves the tick and the run unchanged", async () => {
    const repo = tempRepo()
    const clock = new FakeClock(NOW)
    const child = new FakeChild()
    const base = makeDeps(clock, child)
    const deps: RuntimeDeps = {
      ...base,
      registry: {
        publish() {
          throw new Error("read-only registry")
        },
        read() {
          return []
        },
        prune() {},
      },
    }
    const specPath = writeSpec(repo, SINGLE)
    const { runId } = await startRun({ specPath, repo, agent: "build", originSessionID: null, deps })
    const runDir = join(runRootOf(repo), runId)

    await tick(runDir, deps)
    await tick(runDir, deps)
    expect(readState(runDir)?.run.status).toBe("done")
  })

  test("a prune that throws leaves the ticker cycle unbroken", async () => {
    const repo = tempRepo()
    const clock = new FakeClock(NOW)
    const child = new FakeChild()
    const base = makeDeps(clock, child)
    const deps: RuntimeDeps = {
      ...base,
      registry: {
        publish() {},
        read() {
          return []
        },
        prune() {
          throw new Error("store gone")
        },
      },
    }
    const specPath = writeSpec(repo, SINGLE)
    const { runId } = await startRun({ specPath, repo, agent: "build", originSessionID: null, deps })
    const runDir = join(runRootOf(repo), runId)
    await tick(runDir, deps)
    await tick(runDir, deps)
    const before = readFileSync(statePath(runDir), "utf8")

    const ticker = createTicker(() => [runDir], deps)
    await expect(ticker.tick()).resolves.toBe(true)
    expect(readFileSync(statePath(runDir), "utf8")).toBe(before)
  })
})

describe("worktree identity", () => {
  test("startRun in a worktree publishes the main root and a null dispatch time", async () => {
    const main = tempRepo()
    const worktree = mkdtempSync(join(tmpdir(), "macro-loop-wt-"))
    execFileSync("git", ["worktree", "add", "-q", "-b", "registry-lane", worktree], { cwd: main })
    const dir = tempRegistry()
    const clock = new FakeClock(NOW)
    const child = new FakeChild()
    const deps = depsWith(clock, child, dir)
    const specPath = writeSpec(worktree, SINGLE)
    const { runId } = await startRun({
      specPath,
      repo: worktree,
      agent: "build",
      originSessionID: null,
      deps,
    })

    const entry = createRegistry(dir).read().find((candidate) => candidate.runId === runId)
    expect(entry?.worktree).toBe(true)
    expect(realpathSync(entry?.repoRoot as string)).toBe(realpathSync(main))
    expect(entry?.currentStep?.dispatchedAt).toBeNull()

    const service = makeService(deps, main)
    const report = service.registry({ repo: main })
    expect(report.mode).toBe("detail")
    expect(report.entries.some((candidate) => candidate.runId === runId)).toBe(true)
  })

  test("a main checkout under a symlinked $TMPDIR prefix is not published as a worktree", async () => {
    const main = tempRepo()
    const link = join(mkdtempSync(join(tmpdir(), "macro-loop-wt-link-")), "repo")
    symlinkSync(main, link)
    const dir = tempRegistry()
    const { runId } = await boot(SINGLE, dir, "run-main-linked", link)

    const entry = createRegistry(dir).read().find((candidate) => candidate.runId === runId)
    expect(entry?.repo).toBe(link)
    expect(entry?.worktree).toBe(false)
  })
})

describe("overview and filters", () => {
  test("the overview lists every liveness live first, and status active narrows", () => {
    const dir = tempRegistry()
    const registry = createRegistry(dir)
    registry.publish(fakeEntry({ runId: "run-live" }))
    registry.publish(
      fakeEntry({ runId: "run-stalled", heartbeatAt: new Date(NOW - 5 * 60_000).toISOString() }),
    )
    registry.publish(fakeEntry({ runId: "run-unreg", source: "disk", heartbeatAt: null }))
    registry.publish(
      fakeEntry({
        runId: "run-term",
        status: "done",
        active: false,
        stepIndex: 2,
        totalSteps: 2,
        heartbeatAt: new Date(NOW - 10 * 60_000).toISOString(),
      }),
    )

    const repo = tempRepo()
    const service = makeService(
      { ...makeDeps(new FakeClock(NOW), new FakeChild()), registry },
      repo,
    )
    const report = service.registry({})
    expect(report.mode).toBe("overview")
    expect(report.entries.map((entry) => entry.runId)).toEqual([
      "run-live",
      "run-stalled",
      "run-unreg",
      "run-term",
    ])
    expect(report.total).toBe(4)
    expect(report.active).toBe(3)
    expect(report.stalled).toBe(1)

    const lines = formatRegistryReport(report).split("\n")
    expect(lines).toHaveLength(4)
    expect(lines[0]).toContain("run-live live")
    expect(lines[1]).toContain("run-stalled stalled")
    expect(lines[2]).toContain("run-unreg unregistered")
    expect(lines[3]).toContain("run-term terminal")
    expect(lines[3]).toContain("step 2/2")

    expect(service.registry({ status: "active" }).entries.map((entry) => entry.runId)).toEqual([
      "run-live",
      "run-stalled",
      "run-unreg",
    ])
    expect(service.registry({ status: "all" }).total).toBe(4)
  })

  test("a repo filter keeps the main checkout and its worktrees and excludes another repo", async () => {
    const dir = tempRegistry()
    const main = tempRepo()
    const worktree = mkdtempSync(join(tmpdir(), "macro-loop-wt-"))
    execFileSync("git", ["worktree", "add", "-q", "-b", "registry-repo-lane", worktree], { cwd: main })
    const other = tempRepo()

    const mainRun = await boot("macro alpha-main\nstep implement tasks/alpha.md\n", dir, "run-main", main)
    const worktreeRun = await boot(
      "macro alpha-worktree\nstep implement tasks/alpha.md\n",
      dir,
      "run-worktree",
      worktree,
    )
    const otherRun = await boot("macro beta-other\nstep implement tasks/alpha.md\n", dir, "run-other", other)

    const service = makeService(mainRun.deps, main)
    const report = service.registry({ repo: main })
    expect(report.mode).toBe("detail")
    const ids = report.entries.map((entry) => entry.runId)
    expect(ids).toContain(mainRun.runId)
    expect(ids).toContain(worktreeRun.runId)
    expect(ids).not.toContain(otherRun.runId)

    const text = formatRegistryReport(report)
    expect(text).toContain("alpha-main")
    expect(text).toContain("alpha-worktree")
    expect(text).not.toContain("beta-other")

    expect(service.registry({ search: "alpha" }).entries.map((entry) => entry.runId).sort()).toEqual(
      [mainRun.runId, worktreeRun.runId].sort(),
    )
    expect(service.registry({ search: "run-other" }).entries.map((entry) => entry.runId)).toEqual([
      otherRun.runId,
    ])
  })
})

describe("run form", () => {
  test("exact and unique prefix select one block; ambiguous and unmatched carry resolveRun's text", async () => {
    const dir = tempRegistry()
    const repo = tempRepo()
    const first = await boot(SINGLE, dir, "run-alpha-111", repo)
    const second = await boot(SINGLE, dir, "run-alpha-222", repo)
    const third = await boot(SINGLE, dir, "run-beta-333", repo)
    const service = makeService(first.deps, repo)

    const exact = service.registry({ run: "run-alpha-111" })
    expect(exact.mode).toBe("detail")
    expect(exact.entries.map((entry) => entry.runId)).toEqual(["run-alpha-111"])
    const exactText = formatRegistryReport(exact)
    expect(exactText).toContain("run run-alpha-111")
    expect(exactText).not.toContain("state unreadable")

    const prefix = service.registry({ run: "run-beta" })
    expect(prefix.entries.map((entry) => entry.runId)).toEqual([third.runId])
    const exactBeta = service.registry({ run: "run-beta-333" })
    expect(formatRegistryReport(prefix)).toBe(formatRegistryReport(exactBeta))

    const ambiguous = service.registry({ run: "run-alpha" })
    expect(ambiguous.entries).toEqual([])
    expect(ambiguous.notice).toBe("'run-alpha' is ambiguous")
    expect([...(ambiguous.candidates ?? [])].sort()).toEqual([first.runId, second.runId].sort())
    expect(formatRegistryReport(ambiguous)).toBe("'run-alpha' is ambiguous")

    const missing = service.registry({ run: "run-nope" })
    expect(missing.entries).toEqual([])
    expect(missing.notice).toBe("no run matches 'run-nope'")
  })

  test("a stale non-terminal entry is marked stalled and a deleted run dir is unreadable", async () => {
    const dir = tempRegistry()
    const repo = tempRepo()
    const { deps, runId } = await boot(SINGLE, dir, "run-stale-1", repo)
    const registry = createRegistry(dir)
    const published = registry.read().find((entry) => entry.runId === runId) as RegistryEntry
    registry.publish({
      ...published,
      heartbeatAt: new Date(NOW - 5 * 60_000).toISOString(),
    })
    const service = makeService(deps, repo)

    const stalled = service.registry({ run: runId })
    expect(stalled.entries[0]?.liveness).toBe("stalled")
    expect(formatRegistryReport(stalled)).toContain("stalled")

    rmSync(published.runDir, { recursive: true, force: true })
    const gone = service.registry({ run: runId })
    expect(gone.entries.map((entry) => entry.runId)).toEqual([runId])
    expect(formatRegistryReport(gone)).toContain("state unreadable")
  })
})

describe("disk fallback", () => {
  test("finds a non-terminal run under a worktree with no registry entry as unregistered", async () => {
    const main = tempRepo()
    const worktree = mkdtempSync(join(tmpdir(), "macro-loop-wt-"))
    execFileSync("git", ["worktree", "add", "-q", "-b", "registry-fallback-lane", worktree], {
      cwd: main,
    })
    const clock = new FakeClock(NOW)
    const child = new FakeChild()
    // No registry on the run's deps, so nothing is published.
    const runDeps: RuntimeDeps = { clock, spawner: child, runRoot: (repo) => runRootOf(repo) }
    const specPath = writeSpec(worktree, SINGLE)
    const { runId } = await startRun({
      specPath,
      repo: worktree,
      agent: "build",
      originSessionID: null,
      deps: runDeps,
    })

    const emptyRegistry = createRegistry(tempRegistry())
    const service = makeService({ ...runDeps, registry: emptyRegistry }, main)
    const report = service.registry({})
    const entry = report.entries.find((candidate) => candidate.runId === runId)
    expect(entry).toBeDefined()
    expect(entry?.liveness).toBe("unregistered")
    expect(formatRegistryReport(report)).toContain("unregistered")
  })
})

describe("surfaces agree", () => {
  async function mixedRun() {
    const dir = tempRegistry()
    const repo = tempRepo({
      "alpha.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
      "beta.md": "---\nstatus: open\ndescription: b\n---\n\n# B\n",
    })
    const clock = new FakeClock(Date.now())
    const child = new FakeChild()
    const deps = depsWith(clock, child, dir)
    const source = `macro mixed
foreach tasks(name=alpha) as task parallel 2
  step implement $task
end
foreach tasks(name=beta) as task parallel 2
  ask "SECRET_ASK_TEXT"
end
`
    const specPath = writeSpec(repo, source)
    const { runId } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: null,
      deps,
      runId: "run-mixed-1",
    })
    const runDir = join(runRootOf(repo), runId)
    await tick(runDir, deps)
    const service = makeService(deps, repo)
    return { dir, repo, runId, runDir, service }
  }

  test("command, tool, and CLI print the same overview and detail text", async () => {
    const { dir, repo, service } = await mixedRun()
    const env = { MACRO_LOOP_REGISTRY_DIR: dir }
    // The CLI runs a second or so later, so every clock-derived duration differs
    // by design; the formatter itself is the same.
    const normalize = (text: string) =>
      text
        .replace(/heartbeat \S+/g, "heartbeat <age>")
        .replace(/\b\d+h \d+m\b/g, "<dur>")
        .replace(/\b\d+m \d+s\b/g, "<dur>")
        .replace(/\b\d+(?:\.\d+)?m\b/g, "<dur>")
        .replace(/\b\d+s\b/g, "<dur>")

    const commandOverview = await executeCommand(commandCtx(service, repo, "registry"))
    const toolOverview = await macroTools(toolCtx(service, repo))
      .find((tool) => tool.name === "macro_registry")
      ?.execute({})
    const cliOverview = cli(["registry"], repo, env)
    expect(cliOverview.code).toBe(0)
    expect(toolOverview).toBe(commandOverview.text)
    expect(normalize(cliOverview.stdout)).toBe(normalize(commandOverview.text))

    const commandDetail = await executeCommand(
      commandCtx(service, repo, `registry --repo-filter ${repo}`),
    )
    const toolDetail = await macroTools(toolCtx(service, repo))
      .find((tool) => tool.name === "macro_registry")
      ?.execute({ repo })
    const cliDetail = cli(["registry", "--repo-filter", repo], repo, env)
    expect(cliDetail.code).toBe(0)
    expect(toolDetail).toBe(commandDetail.text)
    expect(normalize(cliDetail.stdout)).toBe(normalize(commandDetail.text))

    // The detail block carries no ask text from the parked step's state.
    expect(commandDetail.text).not.toContain("SECRET_ASK_TEXT")
  })

  test("the CLI --json emits the structured report with its mode and no state text", async () => {
    const { dir, repo, runId, service } = await mixedRun()
    const env = { MACRO_LOOP_REGISTRY_DIR: dir }

    const overview = cli(["registry", "--json"], repo, env)
    expect(overview.code).toBe(0)
    const overviewReport = JSON.parse(overview.stdout) as { mode: string; entries: unknown[] }
    expect(overviewReport.mode).toBe("overview")

    const detail = cli(["registry", "--repo-filter", repo, "--json"], repo, env)
    expect(detail.code).toBe(0)
    const detailReport = JSON.parse(detail.stdout) as {
      mode: string
      entries: Array<{
        runId: string
        specName: string
        agent: string
        currentStep: { id: string; verb: string; session?: string } | null
        budgets: Record<string, { used: number; total: number | null }>
        openQuestions: string[]
      }>
    }
    expect(detailReport.mode).toBe("detail")
    const entry = detailReport.entries.find((candidate) => candidate.runId === runId)
    expect(entry).toBeDefined()
    expect(entry?.specName).toBe("mixed")
    expect(entry?.agent).toBe("build")
    expect(entry?.currentStep?.verb).toBe("implement")
    expect(entry?.currentStep?.session).toBeDefined()
    for (const key of ["iterations", "wallclock", "tokens", "consecutiveErrors"]) {
      expect(entry?.budgets[key]?.used).toBeDefined()
      expect(entry?.budgets[key]).toHaveProperty("total")
    }
    expect(entry?.openQuestions.length).toBeGreaterThan(0)

    expect(detail.stdout).not.toContain("SECRET_ASK_TEXT")
    // No raw state field leaks through the structured entry.
    expect(detail.stdout).not.toContain("pendingAnswer")
    expect(detail.stdout).not.toContain("askText")

    // The service report and the CLI read the same store.
    const report = service.registry({ repo })
    expect(report.entries.find((candidate) => candidate.runId === runId)?.currentStep?.session).toBe(
      entry?.currentStep?.session,
    )
  })

  test("the query helper keeps a run's budgets and open-question id on the detail entry", async () => {
    const { repo, runId, service } = await mixedRun()
    const report = service.registry({ run: runId })
    expect(report.mode).toBe("detail")
    const entry = report.entries[0]
    expect(entry.runId).toBe(runId)
    expect(entry.specName).toBe("mixed")
    expect(entry.agent).toBe("build")
    expect(entry.currentStep?.verb).toBe("implement")
    expect(entry.currentStep?.session).toBeDefined()
    expect(entry.openQuestions.length).toBeGreaterThan(0)
    const text = formatRegistryReport(report)
    for (const label of ["iterations", "wallclock", "tokens", "consecutive_errors"]) {
      expect(text).toContain(label)
    }
    expect(text).toContain(`question ${entry.openQuestions[0]}`)
  })
})

describe("README", () => {
  test("documents macro_registry and the Run registry section", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8")
    expect(readme).toContain("`macro_registry`")
    expect(readme).toContain("## Run registry")
    for (const term of [
      "overview",
      "detail",
      "store",
      "heartbeat",
      "stale",
      "worktree",
      "disk fallback",
      "seven-day",
    ]) {
      expect(readme.toLowerCase()).toContain(term)
    }
  })

  test("the tool table lists no macro_runs row", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8")
    const rows = readme.split("\n").filter((line) => line.startsWith("| `macro_"))
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.some((row) => row.startsWith("| `macro_runs`"))).toBe(false)
  })
})

// Keep the direct query helper covered even though the service is the normal path.
describe("queryRegistry", () => {
  test("status active selects the non-terminal set computed at read time", () => {
    const report = queryRegistry(
      [
        fakeEntry({ runId: "run-a" }),
        fakeEntry({ runId: "run-b", active: false, status: "done" }),
      ],
      { status: "active" },
      NOW,
    )
    expect(report.entries.map((entry) => entry.runId)).toEqual(["run-a"])
    expect(report.active).toBe(1)
  })

  test("the detail block renders the wallclock budget as durations, not milliseconds", () => {
    const bounded = fakeEntry({
      runId: "run-wallclock",
      budgets: {
        iterations: { used: 1, total: 10 },
        wallclock: { used: 90 * 60_000, total: 30 * 60_000 },
        tokens: { used: 100, total: null },
        consecutiveErrors: { used: 0, total: 3 },
      },
    })
    const text = formatRegistryReport(queryRegistry([bounded], { run: "run-wallclock" }, NOW))
    expect(text).toContain("wallclock 1h 30m/30m")
    expect(text).not.toContain("5400000")

    const unbounded = fakeEntry({
      runId: "run-wallclock-open",
      budgets: {
        iterations: { used: 0, total: 10 },
        wallclock: { used: 5_000, total: null },
        tokens: { used: 0, total: null },
        consecutiveErrors: { used: 0, total: 3 },
      },
    })
    expect(
      formatRegistryReport(queryRegistry([unbounded], { run: "run-wallclock-open" }, NOW)),
    ).toContain("wallclock 5s/unbounded")
  })

  test("detail renders the current step's status", () => {
    const entry = fakeEntry({
      runId: "run-step-status",
      currentStep: {
        id: "s1",
        verb: "implement",
        attempts: 1,
        dispatchedAt: new Date(NOW).toISOString(),
        elapsedMs: 1_000,
        boundMs: 60_000,
        status: "dispatched",
      },
    })
    const detail = formatRegistryReport(queryRegistry([entry], { run: "run-step-status" }, NOW))
    expect(detail).toContain("s1 implement status dispatched")
  })

  test("search matches an entry by status and by stopReason", () => {
    const paused = fakeEntry({ runId: "run-alpha", status: "paused", stopReason: "budget" })
    const done = fakeEntry({ runId: "run-beta", status: "done", active: false })
    const entries = [paused, done]
    expect(queryRegistry(entries, { search: "paused" }, NOW).entries.map((e) => e.runId)).toEqual([
      "run-alpha",
    ])
    expect(queryRegistry(entries, { search: "budget" }, NOW).entries.map((e) => e.runId)).toEqual([
      "run-alpha",
    ])
    expect(queryRegistry(entries, { search: "done" }, NOW).entries.map((e) => e.runId)).toEqual([
      "run-beta",
    ])
  })

  test("a current step past its bound is marked over bound in both forms", () => {
    const entry = fakeEntry({
      runId: "run-over",
      currentStep: {
        id: "s1",
        verb: "implement",
        attempts: 1,
        dispatchedAt: new Date(NOW - 60_000).toISOString(),
        elapsedMs: 120_000,
        boundMs: 60_000,
      },
    })
    expect(formatRegistryReport(queryRegistry([entry], {}, NOW))).toContain("over bound")
    expect(formatRegistryReport(queryRegistry([entry], { run: "run-over" }, NOW))).toContain(
      "over bound",
    )
  })

  test("a paused run with a pending retry shows none and never prints over bound", async () => {
    const dir = tempRegistry()
    const { clock, child, deps, runId, runDir } = await boot(
      `macro retrying
step implement tasks/alpha.md on_error retry(1)
`,
      dir,
    )
    child.reply = () => ({ status: "failed", summary: "tool aborted" })
    await tick(runDir, deps)
    await tick(runDir, deps)
    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    clock.advance(9 * 60 * 60_000)

    const entries = createRegistry(dir).read()
    const entry = entries.find((candidate) => candidate.runId === runId)
    expect(entry?.status).toBe("paused")
    expect(entry?.currentStep).toBeNull()
    const detail = formatRegistryReport(queryRegistry(entries, { run: runId }, clock.now()))
    expect(detail).toContain(" none")
    expect(detail).not.toContain("over bound")
    const overview = formatRegistryReport({
      ...queryRegistry(entries, {}, clock.now()),
      mode: "overview",
    })
    expect(overview).toContain(" none")
    expect(overview).not.toContain("over bound")
  })

  test("a stopped run's never-dispatched pending step is not its registry current step", async () => {
    const dir = tempRegistry()
    const { clock, child, deps, runId, runDir } = await boot(TWO, dir)
    child.reply = () => null
    await tick(runDir, deps)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)

    const entry = createRegistry(dir).read().find((candidate) => candidate.runId === runId)
    expect(entry?.status).toBe("stopped")
    expect(entry?.currentStep).toBeNull()
    const detail = formatRegistryReport(
      queryRegistry(createRegistry(dir).read(), { run: runId }, clock.now()),
    )
    expect(detail).toContain(" none")
  })

  test("a budget pause on consecutive_errors keeps naming it after a late verified return resets the counter", async () => {
    const dir = tempRegistry()
    const repo = tempRepo({
      "a.md": "---\nstatus: open\ndescription: a\n---\n\n# a\n",
      "b.md": "---\nstatus: open\ndescription: b\n---\n\n# b\n",
      "c.md": "---\nstatus: open\ndescription: c\n---\n\n# c\n",
    })
    const { runId, runDir, child, clock, deps } = await boot(
      `macro capped
budget consecutive_errors=1
foreach tasks(status=open) as task parallel 2
  step implement $task on_error retry(1) stop
end
`,
      dir,
      undefined,
      repo,
    )
    child.reply = () => null
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(2)
    const first = child.dispatches[0]
    const second = child.dispatches[1]
    writeJsonAtomic(first.mailboxPath, {
      step: first.stepId,
      session: first.sessionID,
      status: "failed",
      summary: "boom",
      artifacts: [],
    })
    await tick(runDir, deps)
    writeJsonAtomic(second.mailboxPath, {
      step: second.stepId,
      session: second.sessionID,
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.consumed.consecutive_errors).toBe(0)
    const entries = createRegistry(dir).read()
    const entry = entries.find((candidate) => candidate.runId === runId)
    expect(entry?.stopReason).toBe("budget")
    expect(entry?.stopDimension).toBe("consecutive_errors")
    const text = formatRegistryReport(queryRegistry(entries, { run: runId }, clock.now()))
    expect(text).toContain("status paused (budget: consecutive_errors)")
    expect(text).toContain("consecutive_errors 0/1")
  })

  test("an older budget-paused entry without a persisted dimension keeps the plain detail line", () => {
    const legacy = fakeEntry({
      runId: "run-legacy-budget",
      status: "paused",
      stopReason: "budget",
    })
    const text = formatRegistryReport(queryRegistry([legacy], { run: legacy.runId }, NOW))
    expect(text.split("\n")[0]).toBe("run run-legacy-budget status paused live")
    expect(text).not.toContain("budget:")
  })

  test("a repository-filtered empty answer names the filter that emptied it", () => {
    const repo = "/repo"
    const held = [fakeEntry({ runId: "run-live-1" })]
    const hint = `in ${repo}; macro_registry lists runs across every repository`

    expect(formatRegistryReport(queryRegistry(held, { repo, status: "terminal" }, NOW))).toBe(
      `no runs have status 'terminal' ${hint}`,
    )
    expect(formatRegistryReport(queryRegistry(held, { repo, search: "zzz" }, NOW))).toBe(
      `no runs match 'zzz' ${hint}`,
    )
    expect(
      formatRegistryReport(queryRegistry(held, { repo, search: "zzz", status: "terminal" }, NOW)),
    ).toBe(`no runs match 'zzz' with status 'terminal' ${hint}`)
  })

  test("a run-filter miss names the status and search that narrowed the selection", () => {
    const repo = "/repo"
    const held = [fakeEntry({ runId: "run-live-1" })]
    const hint = `in ${repo}; macro_registry lists runs across every repository`

    expect(
      formatRegistryReport(queryRegistry(held, { repo, run: "run-nope", status: "terminal" }, NOW)),
    ).toBe(`no run matches 'run-nope' with status 'terminal' ${hint}`)
    expect(
      formatRegistryReport(queryRegistry(held, { repo, run: "run-nope", search: "zzz" }, NOW)),
    ).toBe(`no run matches 'run-nope' matching 'zzz' ${hint}`)
    expect(
      formatRegistryReport(
        queryRegistry(held, { repo, run: "run-nope", search: "zzz", status: "terminal" }, NOW),
      ),
    ).toBe(`no run matches 'run-nope' with status 'terminal' matching 'zzz' ${hint}`)
    expect(formatRegistryReport(queryRegistry(held, { repo, run: "run-nope" }, NOW))).toBe(
      `no run matches 'run-nope' ${hint}`,
    )
    // The notice echoes the term the user supplied, exactly as the
    // repository-filtered notice does; only the search filter lowercases it.
    expect(
      formatRegistryReport(queryRegistry(held, { repo, run: "run-nope", search: "ZZZ" }, NOW)),
    ).toBe(`no run matches 'run-nope' matching 'ZZZ' ${hint}`)
    expect(
      formatRegistryReport(
        queryRegistry(held, { repo, run: "run-nope", search: "ZZZ", status: "terminal" }, NOW),
      ),
    ).toBe(`no run matches 'run-nope' with status 'terminal' matching 'ZZZ' ${hint}`)
  })
})

describe("terminal elapsed", () => {
  test("a detail report overlays completion-time elapsed and wallclock from state at a later query clock", async () => {
    const dir = tempRegistry()
    const { clock, deps, runId, runDir, repo } = await boot(SINGLE, dir)
    const startedAt = clock.now()
    clock.advance(10_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    if (state.run.status !== "done") {
      clock.advance(20_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
    }
    expect(state.run.status).toBe("done")
    const expectedElapsed = clock.now() - startedAt
    const expectedWallclock = clock.now() - state.budgetOrigin

    const registry = createRegistry(dir)
    const stored = registry.read().find((candidate) => candidate.runId === runId) as RegistryEntry
    expect(stored.elapsedMs).toBe(expectedElapsed)
    expect(stored.budgets.wallclock.used).toBe(expectedWallclock)
    // Corrupt the stored last-tick entry so only a fresh state overlay can
    // produce the completion-time values.
    registry.publish({
      ...stored,
      elapsedMs: -1,
      budgets: { ...stored.budgets, wallclock: { ...stored.budgets.wallclock, used: -1 } },
    })

    clock.advance(9 * 60 * 60_000)
    const report = makeService(deps, repo).registry({ run: runId })
    expect(report.mode).toBe("detail")
    const entry = report.entries.find((candidate) => candidate.runId === runId)
    expect(entry?.elapsedMs).toBe(expectedElapsed)
    expect(entry?.budgets.wallclock.used).toBe(expectedWallclock)
    expect(entry?.elapsedMs).not.toBe(clock.now() - startedAt)
  })
})
