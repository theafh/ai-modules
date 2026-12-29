import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { writeJsonAtomic } from "../src/atomic.js"
import { executeCommand, AUTHORING, RUN_VERBS, type CommandContext } from "../src/command.js"
import type { MacroRoots } from "../src/macros.js"
import { startRun } from "../src/run.js"
import type { MacroService } from "../src/service.js"
import { formatSnapshot, type RunSnapshot } from "../src/snapshot.js"
import { findReturnTarget } from "../src/index.js"
import { controlPath, mailboxAsidePath, mailboxPath, readLog, readState, sessionMailboxPath, writeState, type RunState, type RunStatus } from "../src/state.js"
import { tick } from "../src/tick.js"
import { createRegistry, formatRegistryReport } from "../src/registry.js"
import { macroTools, type MacroTool, type MacroToolContext, type ReturnTarget } from "../src/tool.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"

const SHIPPED = join(import.meta.dir, "..", "specs")

const SNAPSHOT: RunSnapshot = {
  id: "run-abc",
  status: "running",
  startedAt: "2026-01-01T00:00:00.000Z",
  elapsedMs: 0,
  stepIndex: 0,
  totalSteps: 2,
  iterations: { used: 0, total: 200 },
  wallclock: { used: 0, total: null },
  tokens: { used: 0, total: null },
  consecutiveErrors: { used: 0, total: 5 },
  currentStep: { id: "s1", verb: "implement", attempts: 0, elapsedMs: 0, boundMs: 1_800_000 },
  currentWorkItem: null,
  progress: {
    completed: 0,
    skipped: 0,
    failed: 0,
    currentVerb: "implement",
    elapsedMs: 0,
    boundMs: 1_800_000,
    lastFailure: null,
  },
  openQuestions: [],
}

const MACRO = "macro alpha\nstep implement tasks/alpha.md\n"

interface Behaviour {
  run?: () => Promise<{ runId: string }>
  status?: () => RunSnapshot | { error: string }
  list?: () => RunSnapshot[]
  stop?: () => { ok: boolean; error?: string }
  requeue?: () => { ok: boolean; error?: string }
  budget?: () => { ok: boolean; error?: string }
  message?: () => { ok: boolean; error?: string }
  answer?: () => { ok: boolean; error?: string }
  logs?: () => string[]
  steps?: () => { text: string } | { error: string }
  stats?: () => { text: string; summary: string } | { error: string }
}

function fakeService(overrides: Behaviour = {}) {
  const calls: Record<string, unknown[]> = {
    run: [],
    status: [],
    list: [],
    pause: [],
    stop: [],
    resume: [],
    requeue: [],
    budget: [],
    message: [],
    answer: [],
    answerAndWake: [],
    logs: [],
    steps: [],
    stats: [],
    registry: [],
  }
  const service: MacroService = {
    async run(input) {
      calls.run.push(input)
      return overrides.run ? overrides.run() : { runId: "run-abc" }
    },
    status(input) {
      calls.status.push(input)
      return overrides.status ? overrides.status() : SNAPSHOT
    },
    list(input) {
      calls.list.push(input)
      return overrides.list ? overrides.list() : [SNAPSHOT]
    },
    pause(input) {
      calls.pause.push(input)
      return { ok: true }
    },
    stop(input) {
      calls.stop.push(input)
      return overrides.stop ? overrides.stop() : { ok: true }
    },
    async resume(input) {
      calls.resume.push(input)
      return { ok: true }
    },
    async requeue(input) {
      calls.requeue.push(input)
      return overrides.requeue ? overrides.requeue() : { ok: true }
    },
    async budget(input) {
      calls.budget.push(input)
      return overrides.budget ? overrides.budget() : { ok: true }
    },
    message(input) {
      calls.message.push(input)
      return overrides.message ? overrides.message() : { ok: true }
    },
    answer(input) {
      calls.answer.push(input)
      return overrides.answer ? overrides.answer() : { ok: true }
    },
    async answerAndWake(input) {
      calls.answerAndWake.push(input)
      calls.answer.push(input)
      return overrides.answer ? overrides.answer() : { ok: true }
    },
    logs(input) {
      calls.logs.push(input)
      return overrides.logs ? overrides.logs() : ["line one", "line two"]
    },
    steps(input) {
      calls.steps.push(input)
      return (
        overrides.steps?.() ?? {
          text: `run ${input.run}\nstep s1 implement pending attempts 0 retries 0`,
        }
      )
    },
    stats(input) {
      calls.stats.push(input)
      return (
        overrides.stats?.() ?? {
          text: "run run-abc\nimplement count 1 p50 1.0 p95 1.0 max 1.0 lost 0 lostDurations -",
          summary: "1 verb · implement count 1 p50 1",
        }
      )
    },
    registry(input) {
      calls.registry.push(input)
      return { now: 0, mode: "overview", total: 0, active: 0, stalled: 0, entries: [] }
    },
    runDirs() {
      return []
    },
  }
  return { service, calls }
}

interface Fixture {
  readonly repo: string
  readonly roots: MacroRoots
}

function fixture(options: { git?: boolean } = {}): Fixture {
  const repo = tempRepo({ "alpha.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n" })
  if (options.git) execFileSync("git", ["init", "-q"], { cwd: repo })
  const root = mkdtempSync(join(repo, "stores-"))
  const roots: MacroRoots = {
    user: join(root, "user"),
    repo: join(repo, ".opencode", "macros"),
    shipped: SHIPPED,
  }
  mkdirSync(roots.user, { recursive: true })
  mkdirSync(roots.repo, { recursive: true })
  return { repo, roots }
}

function toolContext(
  service: MacroService,
  value: Fixture,
  overrides: Partial<MacroToolContext> = {},
): MacroToolContext {
  return {
    service,
    roots: value.roots,
    baseDir: value.repo,
    repo: value.repo,
    repoIsGit: false,
    by: "tester",
    findReturnTarget: () => null,
    now: () => 1_700_000_000_000,
    ...overrides,
  }
}

function tools(service: MacroService, value: Fixture, overrides: Partial<MacroToolContext> = {}) {
  const list = macroTools(toolContext(service, value, overrides))
  return (name: string): MacroTool => {
    const found = list.find((tool) => tool.name === name)
    if (!found) throw new Error(`no tool ${name}`)
    return found
  }
}

function commandContext(text: string, service: MacroService, value: Fixture): CommandContext {
  return {
    text,
    sessionID: "sess-1",
    service,
    roots: value.roots,
    baseDir: value.repo,
    repo: value.repo,
    repoIsGit: false,
    by: "tester",
  }
}

function writeMacro(dir: string, name: string, source = MACRO): string {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${name}.macro`)
  writeFileSync(path, source)
  return path
}

describe("macro tools happy paths", () => {
  test("macro_specs lists a repo, a user, and a shipped macro with their origins", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "alpha")
    writeMacro(f.roots.user, "beta")
    const { service } = fakeService()
    const text = await tools(service, f)("macro_specs").execute({})
    const lines = text.split("\n")
    expect(lines[0]).toBe(`repo alpha ${join(f.roots.repo, "alpha.macro")}`)
    expect(lines[1]).toBe(`user beta ${join(f.roots.user, "beta.macro")}`)
    expect(lines.some((line) => line.startsWith("shipped "))).toBe(true)
  })

  test("macro_show returns the source", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "alpha")
    const { service } = fakeService()
    expect(await tools(service, f)("macro_show").execute({ macro: "alpha" })).toBe(MACRO)
  })

  test("macro_validate answers valid for a good macro and a line-numbered error for a broken one", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "alpha")
    writeMacro(f.roots.repo, "broken", "macro broken\nstep nope tasks/alpha.md\n")
    const { service } = fakeService()
    const tool = tools(service, f)("macro_validate")

    expect(await tool.execute({ macro: "alpha" })).toBe("valid")
    expect(await tool.execute({ macro: "broken" })).toMatch(/^line 2: /)
  })

  test("macro_validate validates a macro path containing a space", async () => {
    const f = fixture()
    const path = writeMacro(join(f.repo, "with space"), "alpha")
    const { service } = fakeService()
    expect(await tools(service, f)("macro_validate").execute({ macro: path })).toBe("valid")
  })

  test("macro_create writes the user store, the repo store for project scope, and refuses an existing path", async () => {
    const f = fixture({ git: true })
    const { service } = fakeService()
    const tool = tools(service, f, { repoIsGit: true })("macro_create")

    const user = await tool.execute({ name: "fresh" })
    expect(user).toBe(`created ${join(f.roots.user, "fresh.macro")}`)
    expect(existsSync(join(f.roots.user, "fresh.macro"))).toBe(true)

    const project = await tool.execute({ name: "local-one", scope: "project" })
    expect(project).toBe(`created ${join(f.roots.repo, "local-one.macro")}`)
    expect(existsSync(join(f.roots.repo, "local-one.macro"))).toBe(true)

    const again = await tool.execute({ name: "fresh" })
    expect(again).toContain("already exists")
  })

  test("macro_run returns the run id and passes the tool session as origin", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "alpha")
    const { service, calls } = fakeService()
    const text = await tools(service, f)("macro_run").execute({ macro: "alpha", agent: "build" }, "sess-tool")
    expect(text).toBe(`run-abc\ncontinue with macro_status: pass run run-abc and repo ${f.repo}`)
    expect(calls.run[0]).toMatchObject({ agent: "build", originSessionID: "sess-tool" })
  })

  test("macro_run refuses an unknown agent as one macro run line naming it", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "alpha")
    const deps = { ...makeDeps(new FakeClock(), new FakeChild()), agentExists: async () => false }
    const service = makeService(deps, f.repo)

    const text = await tools(service, f)("macro_run").execute(
      { macro: "alpha", agent: "bulid" },
      "sess-tool",
    )
    expect(text.split("\n")).toHaveLength(1)
    expect(text.startsWith("macro run:")).toBe(true)
    expect(text).toContain("bulid")
    expect(existsSync(join(f.repo, ".macro-loop"))).toBe(false)
  })

  test("macro_show and macro_run resolve a macro path containing a space", async () => {
    const f = fixture()
    const path = writeMacro(join(f.repo, "with space"), "alpha")
    const { service, calls } = fakeService()
    const tool = tools(service, f)

    expect(await tool("macro_show").execute({ macro: path })).toBe(MACRO)

    const text = await tool("macro_run").execute({ macro: path, agent: "build" }, "sess-tool")
    expect(text).toBe(`run-abc\ncontinue with macro_status: pass run run-abc and repo ${f.repo}`)
    expect(calls.run[0]).toMatchObject({ spec: path, agent: "build", originSessionID: "sess-tool" })
  })

  test("macro_status renders the shared snapshot text for a named run and the latest", async () => {
    const f = fixture()
    const { service } = fakeService()
    const tool = tools(service, f)("macro_status")
    expect(await tool.execute({ run: "run-abc" })).toBe(formatSnapshot(SNAPSHOT))
    expect(await tool.execute({})).toBe(formatSnapshot(SNAPSHOT))
  })

  test("macro_status returns the CLI --json report when json is true and the text otherwise", async () => {
    const f = fixture()
    const { service } = fakeService()
    const tool = tools(service, f)("macro_status")
    const properties = (tool.input as { properties: Record<string, unknown> }).properties
    expect(properties.json).toEqual({ type: "boolean" })
    expect(await tool.execute({ run: "run-abc", json: true })).toBe(
      JSON.stringify(SNAPSHOT, null, 2),
    )
    expect(await tool.execute({ json: true })).toBe(JSON.stringify(SNAPSHOT, null, 2))
    expect(await tool.execute({ run: "run-abc", json: false })).toBe(formatSnapshot(SNAPSHOT))
    expect(await tool.execute({ run: "run-abc" })).toBe(formatSnapshot(SNAPSHOT))
  })

  test("macro_registry returns the CLI --json report when json is true and the text otherwise", async () => {
    const f = fixture()
    const dir = mkdtempSync(join(tmpdir(), "macro-loop-tool-registry-json-"))
    const clock = new FakeClock(1_700_000_000_000)
    const deps = { ...makeDeps(clock, new FakeChild()), registry: createRegistry(dir) }
    const service = makeService(deps, f.repo)
    const specPath = writeSpec(f.repo, MACRO)
    const { runId } = await startRun({
      specPath,
      repo: f.repo,
      agent: "build",
      originSessionID: null,
      deps,
    })
    const tool = tools(service, f)("macro_registry")
    const properties = (tool.input as { properties: Record<string, unknown> }).properties
    expect(properties.json).toEqual({ type: "boolean" })
    const report = service.registry({})
    expect(await tool.execute({ json: true })).toBe(JSON.stringify(report, null, 2))
    const parsed = JSON.parse(await tool.execute({ json: true })) as {
      mode: string
      entries: Array<{ runId: string }>
    }
    expect(parsed.mode).toBe("overview")
    expect(parsed.entries.map((entry) => entry.runId)).toContain(runId)
    expect(await tool.execute({ json: false })).toBe(formatRegistryReport(report))
    expect(await tool.execute({})).toBe(formatRegistryReport(report))
  })

  test("macro_registry reads the cross-repository store", async () => {
    const f = fixture()
    const dir = mkdtempSync(join(tmpdir(), "macro-loop-tool-registry-"))
    const clock = new FakeClock(1_700_000_000_000)
    const deps = { ...makeDeps(clock, new FakeChild()), registry: createRegistry(dir) }
    const service = makeService(deps, f.repo)
    const specPath = writeSpec(f.repo, MACRO)
    const { runId } = await startRun({
      specPath,
      repo: f.repo,
      agent: "build",
      originSessionID: null,
      deps,
    })
    const text = await tools(service, f)("macro_registry").execute({})
    expect(text).toContain(runId)
    expect(text).toContain("live")
  })

  test("macro_logs returns the tail and passes step and event filters", async () => {
    const f = fixture()
    const { service, calls } = fakeService()
    const text = await tools(service, f)("macro_logs").execute({ run: "run-abc", tail: 2 })
    expect(text).toBe("line one\nline two")
    expect(calls.logs[0]).toMatchObject({ run: "run-abc", tail: 2 })

    await tools(service, f)("macro_logs").execute({
      run: "run-abc",
      step: "s1",
      event: "return",
    })
    expect(calls.logs[1]).toMatchObject({ run: "run-abc", step: "s1", event: "return" })
  })

  test("macro_stop writes the stop control", async () => {
    const f = fixture()
    const { service, calls } = fakeService()
    const text = await tools(service, f)("macro_stop").execute({ run: "run-abc" })
    expect(text).toBe("stop requested for run-abc; the next tick applies it")
    expect(calls.stop[0]).toMatchObject({ run: "run-abc" })
  })

  test("macro_pause writes the pause control and macro_resume resumes the paused run", async () => {
    const f = fixture()
    const child = new FakeChild()
    const deps = makeDeps(new FakeClock(), child)
    const service = makeService(deps, f.repo)
    const specPath = writeSpec(f.repo, "macro one\nstep implement tasks/alpha.md\n")
    const { runId, runDir } = await startRun({
      specPath,
      repo: f.repo,
      agent: "build",
      originSessionID: null,
      deps,
    })
    const tool = tools(service, f)

    expect(await tool("macro_pause").execute({ run: runId })).toBe(`paused ${runId}`)
    expect(existsSync(controlPath(runDir))).toBe(true)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("paused")
    expect(existsSync(controlPath(runDir))).toBe(false)
    const pauseLines = readLog(runDir, 0)
      .map((line) => JSON.parse(line) as { event?: string })
      .filter((entry) => entry.event === "pause")
    expect(pauseLines).toHaveLength(1)

    child.reply = () => null
    expect(await tool("macro_resume").execute({ run: runId })).toBe(`resumed ${runId}`)
    expect((readState(runDir) as RunState).run.status).toBe("running")
  })

  test("macro_pause refuses every non-running status, names it, and writes no control", async () => {
    const f = fixture()
    const child = new FakeChild()
    const deps = makeDeps(new FakeClock(), child)
    const service = makeService(deps, f.repo)
    const specPath = writeSpec(f.repo, "macro one\nstep implement tasks/alpha.md\n")
    const { runId, runDir } = await startRun({
      specPath,
      repo: f.repo,
      agent: "build",
      originSessionID: null,
      deps,
    })
    // The record keys every member of RunStatus other than `running`, so a new
    // status fails to compile here until this test covers it.
    const nonRunning: Record<Exclude<RunStatus, "running">, true> = {
      paused: true,
      awaiting_operator: true,
      stopped: true,
      failed: true,
      done: true,
    }
    for (const status of Object.keys(nonRunning) as Array<Exclude<RunStatus, "running">>) {
      const state = readState(runDir) as RunState
      state.run.status = status
      writeState(runDir, state)
      const result = service.pause({ run: runId })
      expect({ status, result }).toEqual({
        status,
        result: { ok: false, error: `run is ${status}, not running` },
      })
      expect(existsSync(controlPath(runDir))).toBe(false)
    }
  })

  test("macro_resume adopts a stopped run without leaving a step abandoned", async () => {
    const f = fixture()
    const child = new FakeChild()
    const deps = makeDeps(new FakeClock(), child)
    const service = makeService(deps, f.repo)
    const specPath = writeSpec(f.repo, "macro one\nstep implement tasks/alpha.md\n")
    const { runId, runDir } = await startRun({
      specPath,
      repo: f.repo,
      agent: "build",
      originSessionID: null,
      deps,
    })
    child.reply = () => null
    await tick(runDir, deps)
    const tool = tools(service, f)

    expect(await tool("macro_stop").execute({ run: runId })).toBe(
      `stop requested for ${runId}; the next tick applies it`,
    )
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(Object.values(state.steps).some((step) => step.status === "dispatched")).toBe(false)

    expect(await tool("macro_resume").execute({ run: runId })).toBe(`resumed ${runId}`)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(Object.values(state.steps).some((step) => step.status === "abandoned")).toBe(false)
  })

  test("macro_answer passes its text through", async () => {
    const f = fixture()
    const { service, calls } = fakeService()
    const text = await tools(service, f)("macro_answer").execute({
      run: "run-abc",
      step: "s1",
      text: "use the small plan",
    })
    expect(text).toBe("answered run-abc")
    expect(calls.answer[0]).toMatchObject({ run: "run-abc", step: "s1", text: "use the small plan" })
    expect(calls.answerAndWake).toHaveLength(1)
  })

  test("macro_message passes its text through verbatim", async () => {
    const f = fixture()
    const { service, calls } = fakeService()
    const text = await tools(service, f)("macro_message").execute({
      run: "run-abc",
      session: "sess-1",
      text: "-- fix the --repo flag and  keep spacing",
    })
    expect(text).toBe("message requested for run-abc sess-1; the next tick applies it")
    expect(calls.message[0]).toMatchObject({
      run: "run-abc",
      session: "sess-1",
      text: "-- fix the --repo flag and  keep spacing",
    })
  })
})

describe("the run-list tool surface", () => {
  test("macroTools declares no macro_runs entry", () => {
    const f = fixture()
    const names = macroTools(toolContext(fakeService().service, f)).map((tool) => tool.name)
    expect(names).not.toContain("macro_runs")
  })

  test("no tool description names macro_runs", () => {
    const f = fixture()
    const descriptions = macroTools(toolContext(fakeService().service, f)).map(
      (tool) => tool.description,
    )
    expect(descriptions.join("\n")).not.toContain("macro_runs")
  })

  test("macro_registry's description leads with the question it answers and documents repo", () => {
    const f = fixture()
    const description = tools(fakeService().service, f)("macro_registry").description
    expect(description.startsWith("Answer what macro runs exist")).toBe(true)
    expect(description).toContain("one repository and its worktrees")
  })

  test("macro_registry's description keeps the status filter and the overview-versus-detail split", () => {
    const f = fixture()
    const description = tools(fakeService().service, f)("macro_registry").description
    expect(description).toContain('status: "active"')
    expect(description).toContain("no filter it prints the all-runs overview")
    expect(description).toContain("detailed block for each match")
  })
})

describe("macro tools reach a run in another checkout", () => {
  /**
   * The in-scope set, enumerated from `macroTools` when the repo argument was
   * added: every repository-scoped tool that reads, starts, or acts on runs.
   * `macro_return` is out (its target comes from the calling session) and so is
   * `macro_registry` (it reads the cross-repository registry).
   */
  const REPO_SCOPED_RUN_TOOLS = [
    "macro_run",
    "macro_status",
    "macro_steps",
    "macro_logs",
    "macro_stats",
    "macro_stop",
    "macro_pause",
    "macro_resume",
    "macro_requeue",
    "macro_budget",
    "macro_message",
    "macro_answer",
  ] as const

  /** The subset that addresses a run by a caller-supplied id. */
  const RUN_BY_ID_TOOLS = [
    "macro_status",
    "macro_steps",
    "macro_logs",
    "macro_stats",
    "macro_stop",
    "macro_pause",
    "macro_resume",
    "macro_requeue",
    "macro_budget",
    "macro_message",
    "macro_answer",
  ] as const

  /** The id-addressing tools the one-run drive test covers; pause and resume drive their own fresh runs below. */
  const RUN_BY_ID_DRIVE_ROWS = [
    "macro_status",
    "macro_steps",
    "macro_logs",
    "macro_stats",
    "macro_stop",
    "macro_requeue",
    "macro_budget",
    "macro_answer",
  ] as const

  /** Start one real run in `repo`, returning its id. */
  async function startIn(repo: string): Promise<string> {
    const deps = makeDeps(new FakeClock(), new FakeChild())
    const specPath = writeSpec(repo, "macro one\nstep implement tasks/alpha.md\n")
    const { runId } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: null,
      deps,
    })
    return runId
  }

  /** A service over `repo`, so a lookup names the repository it searched. */
  function serviceOver(repo: string): MacroService {
    return makeService(makeDeps(new FakeClock(), new FakeChild()), repo)
  }

  test("every repository-scoped run tool declares repo as an optional string", () => {
    const f = fixture()
    const list = macroTools(toolContext(fakeService().service, f))
    const propertiesOf = (tool: { input: Record<string, unknown> }): Record<string, unknown> =>
      (tool.input as { properties: Record<string, unknown> }).properties
    // The equality below forces every tool that declares `run`, the
    // cross-repository registry aside, into `RUN_BY_ID_TOOLS`; the loop that
    // follows requires `repo` on every name in that set.
    // `macro_validate` names an optional run id for its preflight, but it is a
    // store-level validator with no repository-scoped `repo` input, so it stays
    // outside the repository-scoped run-tool set.
    const idAddressing = list
      .filter(
        (tool) =>
          "run" in propertiesOf(tool) &&
          tool.name !== "macro_registry" &&
          tool.name !== "macro_validate",
      )
      .map((tool) => tool.name)
      .sort()
    expect(idAddressing).toEqual([...RUN_BY_ID_TOOLS].sort())
    const validateInput = list.find((tool) => tool.name === "macro_validate")?.input as {
      properties: Record<string, unknown>
      required: string[]
    }
    expect(validateInput.properties.run).toEqual({ type: "string" })
    expect(validateInput.properties.repo).toBeUndefined()
    expect(validateInput.required).not.toContain("run")
    for (const name of new Set([...REPO_SCOPED_RUN_TOOLS, ...RUN_BY_ID_TOOLS])) {
      const tool = list.find((candidate) => candidate.name === name)
      expect(tool).toBeDefined()
      const input = tool?.input as { properties: Record<string, unknown>; required: string[] }
      expect(input.properties.repo).toEqual({ type: "string" })
      expect(input.required).not.toContain("repo")
    }
    // The set is the rule: every other tool either derives its target from the
    // calling session or reads the cross-repository registry.
    const declared = list
      .filter((tool) => "repo" in propertiesOf(tool))
      .map((tool) => tool.name)
      .sort()
    expect(declared).toEqual([...REPO_SCOPED_RUN_TOOLS, "macro_registry"].sort())
  })

  test("each id-addressing tool reports or acts on a run in a second repository", async () => {
    const first = fixture()
    const second = tempRepo()
    const runId = await startIn(second)
    const tool = tools(serviceOver(first.repo), first)
    const withRepo = { run: runId, repo: second }

    const rows: Array<{ tool: string; text: string }> = [
      { tool: "macro_status", text: await tool("macro_status").execute(withRepo) },
      { tool: "macro_steps", text: await tool("macro_steps").execute(withRepo) },
      { tool: "macro_logs", text: await tool("macro_logs").execute(withRepo) },
      { tool: "macro_stats", text: await tool("macro_stats").execute(withRepo) },
      { tool: "macro_stop", text: await tool("macro_stop").execute(withRepo) },
      {
        tool: "macro_requeue",
        text: await tool("macro_requeue").execute({ ...withRepo, step: "s1" }),
      },
      {
        tool: "macro_budget",
        text: await tool("macro_budget").execute({ ...withRepo, budget: { iterations: 5 } }),
      },
      {
        tool: "macro_answer",
        text: await tool("macro_answer").execute({ ...withRepo, step: "s1", text: "go" }),
      },
    ]
    expect(rows.map((row) => row.tool)).toEqual([...RUN_BY_ID_DRIVE_ROWS])
    const text = Object.fromEntries(rows.map((row) => [row.tool, row.text]))

    expect(text.macro_status).toContain(`run ${runId} status`)
    expect(text.macro_steps).toContain(`run ${runId}`)
    expect(text.macro_logs).toContain("run_start")
    expect(text.macro_stats).toContain(`run ${runId}`)
    expect(text.macro_stop).toBe(`stop requested for ${runId}; the next tick applies it`)
    // The run is started but not ticked, so s1 is pending; the refusal names
    // that status, which proves the tool reached the run in the second repo.
    expect(text.macro_requeue).toBe(
      "step 's1' is pending, not dispatched, failed, abandoned, or parked",
    )
    expect(text.macro_budget).toBe(`budget requested for ${runId}; the next tick applies it`)
    // The answer reached the run: it reports the missing question, not a miss.
    expect(text.macro_answer).toBe("no open question 's1'")
  })

  test("macro_pause and macro_resume act on a run in a second repository", async () => {
    const first = fixture()
    const second = tempRepo()
    const child = new FakeChild()
    const deps = makeDeps(new FakeClock(), child)
    const tool = tools(makeService(deps, first.repo), first)

    const paused = await startIn(second)
    const pausedDir = join(second, ".macro-loop", paused)
    expect(await tool("macro_pause").execute({ run: paused, repo: second })).toBe(`paused ${paused}`)
    expect(existsSync(controlPath(pausedDir))).toBe(true)

    const resumed = await startIn(second)
    const resumedDir = join(second, ".macro-loop", resumed)
    await tool("macro_pause").execute({ run: resumed, repo: second })
    await tick(resumedDir, deps)
    expect((readState(resumedDir) as RunState).run.status).toBe("paused")
    expect(existsSync(controlPath(resumedDir))).toBe(false)

    // Withhold the child's reply so the adopted run stays running after the resume.
    child.reply = () => null
    expect(await tool("macro_resume").execute({ run: resumed, repo: second })).toBe(
      `resumed ${resumed}`,
    )
    expect((readState(resumedDir) as RunState).run.status).toBe("running")
  })

  test("macro_registry with repo reports a run placed in a second repository", async () => {
    const first = fixture()
    const second = tempRepo()
    const runId = await startIn(second)

    const text = await tools(serviceOver(first.repo), first)("macro_registry").execute({
      repo: second,
    })
    expect(text).toContain(runId)
  })

  test("a relative repo resolves against baseDir and the empty answer names the absolute path", async () => {
    const first = fixture()
    const second = tempRepo()
    const relativeRepo = relative(first.repo, second)
    expect(relativeRepo.startsWith("/")).toBe(false)

    const text = await tools(serviceOver(first.repo), first)("macro_status").execute({
      repo: relativeRepo,
    })
    expect(text).toContain(second)
    expect(text).not.toContain(relativeRepo)
  })

  test("a relative repo reaches a run placed in the repository it names", async () => {
    const first = fixture()
    const second = tempRepo()
    const runId = await startIn(second)

    const text = await tools(serviceOver(first.repo), first)("macro_status").execute({
      run: runId,
      repo: relative(first.repo, second),
    })
    expect(text).toContain(`run ${runId} status`)
  })

  test("macro_run with repo set creates the run under that repository's run root", async () => {
    const first = fixture()
    const second = tempRepo()
    writeMacro(join(second, ".opencode", "macros"), "beta")

    const text = await tools(serviceOver(first.repo), first)("macro_run").execute(
      { macro: "beta", agent: "build", repo: second },
      "sess-tool",
    )
    const runId = text.split("\n")[0]
    expect(existsSync(join(second, ".macro-loop", runId))).toBe(true)
    expect(existsSync(join(first.repo, ".macro-loop", runId))).toBe(false)
  })

  test("macro_run with repo set resolves the name against that repository's store", async () => {
    const first = fixture()
    const second = tempRepo()
    const path = writeMacro(join(second, ".opencode", "macros"), "beta")
    const { service, calls } = fakeService()

    await tools(service, first)("macro_run").execute(
      { macro: "beta", agent: "build", repo: second },
      "sess-tool",
    )
    expect(calls.run[0]).toMatchObject({ spec: path, repo: second })
  })

  test("macro_run's tool answer names macro_status and the repository the run was created in", async () => {
    const first = fixture()
    const second = tempRepo()
    writeMacro(join(second, ".opencode", "macros"), "beta")
    const { service } = fakeService()

    const text = await tools(service, first)("macro_run").execute(
      { macro: "beta", agent: "build", repo: second },
      "sess-tool",
    )
    expect(text).toContain("macro_status")
    expect(text).toContain(second)
    expect(carriesMacroInvocation(text, DISPATCHED_VERBS)).toBe(false)
  })

  test("macro_status's empty answer names the repository searched and macro_registry", async () => {
    const f = fixture()
    const text = await tools(serviceOver(f.repo), f)("macro_status").execute({})
    expect(text).toContain(`in ${f.repo}`)
    expect(text).toContain("macro_registry")
  })

  test("macro_status with a missing id names the repository and macro_registry", async () => {
    const f = fixture()
    const text = await tools(serviceOver(f.repo), f)("macro_status").execute({ run: "absent" })
    expect(text).toContain("no run matches 'absent'")
    expect(text).toContain(f.repo)
    expect(text).toContain("macro_registry")
  })

  test("with repo omitted the tool keeps its repository scope and names it", async () => {
    const first = fixture()
    const second = tempRepo()
    await startIn(second)

    const text = await tools(serviceOver(first.repo), first)("macro_status").execute({})
    expect(text).toContain(`in ${first.repo}`)
    expect(text).not.toContain(second)
  })

  test("macro_status's description states that repo widens the lookup", () => {
    const f = fixture()
    const description = tools(fakeService().service, f)("macro_status").description
    expect(description).toContain("repo")
    expect(description).toContain("widens")
  })
})

describe("macro tools failure paths", () => {
  test("an unknown macro name returns its message without throwing", async () => {
    const f = fixture()
    const { service } = fakeService()
    const text = await tools(service, f)("macro_show").execute({ macro: "absent" })
    expect(text).toContain("no macro named 'absent'")
  })

  test("an unknown run returns its message without throwing", async () => {
    const f = fixture()
    const { service } = fakeService({ status: () => ({ error: "no run matches 'absent'" }) })
    const text = await tools(service, f)("macro_status").execute({ run: "absent" })
    expect(text).toBe("no run matches 'absent'")
  })

  test("macro_create over an existing file returns its message", async () => {
    const f = fixture()
    writeMacro(f.roots.user, "taken")
    const { service } = fakeService()
    const text = await tools(service, f)("macro_create").execute({ name: "taken" })
    expect(text).toContain("already exists")
  })

  test("macro_answer for a step with no open question returns its message", async () => {
    const f = fixture()
    const { service } = fakeService({ answer: () => ({ ok: false, error: "no open question 's9'" }) })
    const text = await tools(service, f)("macro_answer").execute({
      run: "run-abc",
      step: "s9",
      text: "yes",
    })
    expect(text).toBe("no open question 's9'")
  })

  test("macro_validate, macro_pause, and macro_resume return their refusal as content", async () => {
    const f = fixture()
    const { service } = fakeService()
    const tool = tools(service, f)
    expect(await tool("macro_validate").execute({})).toContain("macro validate:")
    expect(await tool("macro_pause").execute({})).toContain("macro pause:")
    expect(await tool("macro_resume").execute({})).toContain("macro resume:")
  })
})

/** The tool/command parity set: each tool answer beside the `/macro` command that renders the same body. */
const pairs: Array<{ tool: string; input: Record<string, unknown>; command: string; seed?: (f: Fixture) => void }> = [
  { tool: "macro_specs", input: {}, command: "specs", seed: (f) => void writeMacro(f.roots.repo, "alpha") },
  { tool: "macro_show", input: { macro: "alpha" }, command: "show alpha", seed: (f) => void writeMacro(f.roots.repo, "alpha") },
  { tool: "macro_describe", input: { macro: "alpha" }, command: "describe alpha", seed: (f) => void writeMacro(f.roots.repo, "alpha") },
  { tool: "macro_search", input: { term: "alpha" }, command: "search alpha", seed: (f) => void writeMacro(f.roots.repo, "alpha") },
  { tool: "macro_validate", input: { macro: "alpha" }, command: "validate alpha", seed: (f) => void writeMacro(f.roots.repo, "alpha") },
  { tool: "macro_run", input: { macro: "alpha", agent: "build" }, command: "run alpha --agent build", seed: (f) => void writeMacro(f.roots.repo, "alpha") },
  { tool: "macro_status", input: { run: "run-abc" }, command: "status run-abc" },
  { tool: "macro_status", input: {}, command: "status" },
  { tool: "macro_steps", input: { run: "run-abc" }, command: "steps run-abc" },
  { tool: "macro_steps", input: { run: "run-abc", step: "s1" }, command: "steps run-abc s1" },
  { tool: "macro_logs", input: { run: "run-abc", tail: 2 }, command: "logs run-abc --tail 2" },
  { tool: "macro_logs", input: { run: "run-abc", step: "s1", event: "return" }, command: "logs run-abc --step s1 --event return" },
  { tool: "macro_stats", input: { run: "run-abc" }, command: "stats run-abc" },
  { tool: "macro_stop", input: { run: "run-abc" }, command: "stop run-abc" },
  { tool: "macro_stop", input: { run: "run-abc", step: "s1" }, command: "stop run-abc s1" },
  { tool: "macro_pause", input: { run: "run-abc" }, command: "pause run-abc" },
  { tool: "macro_resume", input: { run: "run-abc" }, command: "resume run-abc" },
  { tool: "macro_requeue", input: { run: "run-abc", step: "s1" }, command: "requeue run-abc s1" },
  { tool: "macro_budget", input: { run: "run-abc", budget: { iterations: 10 } }, command: "budget run-abc iterations=10" },
  { tool: "macro_message", input: { run: "run-abc", session: "sess-1", text: "focus now" }, command: "message run-abc sess-1 focus now" },
  { tool: "macro_answer", input: { run: "run-abc", step: "s1", text: "yes please" }, command: "answer run-abc s1 yes please" },
]

describe("macro tools match the command text", () => {
  for (const pair of pairs) {
    test(`${pair.tool} matches the command's text`, async () => {
      const toolFixture = fixture()
      pair.seed?.(toolFixture)
      const toolService = fakeService()
      const toolText = await tools(toolService.service, toolFixture)(pair.tool).execute(pair.input)

      const commandFixture = fixture()
      pair.seed?.(commandFixture)
      const commandService = fakeService()
      const commandText = (
        await executeCommand(commandContext(pair.command, commandService.service, commandFixture))
      ).text

      const normalize = (value: string) =>
        value.split(toolFixture.repo).join("<repo>").split(commandFixture.repo).join("<repo>")
      const toolBody = normalize(toolText)
      const commandBody = normalize(commandText)
      if (pair.tool === "macro_run") {
        // The run answer's continuation sentence addresses each surface's reader:
        // the command names the CLI hint, the tool names the tool call. Their
        // run-id line stays byte-for-byte equal.
        expect(toolBody.split("\n")[0]).toBe(commandBody.split("\n")[0])
        expect(commandBody.split("\n")[1]).toBe("check with macro status run-abc --repo <repo>")
      } else {
        expect(toolBody).toBe(commandBody)
      }
    })
  }

  test("macro_create equals the command's text over identical fixtures", async () => {
    const toolFixture = fixture({ git: true })
    const toolText = await tools(fakeService().service, toolFixture)("macro_create").execute({ name: "fresh" })

    const commandFixture = fixture({ git: true })
    const commandText = (
      await executeCommand(commandContext("new fresh", fakeService().service, commandFixture))
    ).text

    expect(toolText.replace(toolFixture.roots.user, "<user>")).toBe(
      commandText.replace(commandFixture.roots.user, "<user>"),
    )
  })
})

describe("the tool set covers the dispatcher", () => {
  /** The dispatcher verbs that stay asymmetric by design: an agent prompt and a carried capability. */
  const EXCEPTIONS: ReadonlySet<string> = new Set(["update", "list"])
  /** The dispatcher's one irregular verb-to-tool mapping. */
  const MAPPING: Readonly<Record<string, string>> = { new: "macro_create" }

  /** Every dispatcher verb outside the exception pair that has no tool, in the order given. */
  function driftGap(verbs: Iterable<string>, toolNames: Iterable<string>): string[] {
    const names = new Set(toolNames)
    const gaps: string[] = []
    for (const verb of verbs) {
      if (EXCEPTIONS.has(verb)) continue
      const tool = MAPPING[verb] ?? `macro_${verb}`
      if (!names.has(tool)) gaps.push(verb)
    }
    return gaps
  }

  function toolNamesOf(service: MacroService, f: Fixture): string[] {
    return macroTools(toolContext(service, f)).map((tool) => tool.name)
  }

  test("every dispatcher verb outside the asymmetric pair has a tool", () => {
    const f = fixture()
    expect(driftGap([...AUTHORING, ...RUN_VERBS], toolNamesOf(fakeService().service, f))).toEqual([])
  })

  test("the guard reports a verb with no tool by name", () => {
    const f = fixture()
    const names = toolNamesOf(fakeService().service, f)
    expect(driftGap([...AUTHORING, ...RUN_VERBS, "frobnicate"], names)).toEqual(["frobnicate"])
  })

  test("the guard fails when a tool is dropped from the set", () => {
    const f = fixture()
    const names = toolNamesOf(fakeService().service, f).filter((name) => name !== "macro_pause")
    expect(driftGap([...AUTHORING, ...RUN_VERBS], names)).toEqual(["pause"])
  })

  test("new maps to macro_create and is not excused", () => {
    expect(driftGap(["new"], ["macro_create"])).toEqual([])
    expect(driftGap(["new"], [])).toEqual(["new"])
  })
})

describe("the README tool section", () => {
  const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8")

  test("names only update and the run-list-carried list as asymmetric", () => {
    expect(readme).toContain("`update` hands")
    expect(readme).toContain("`list` has no tool of its own because `macro_registry` carries")
    expect(readme).toContain("A verb with no tool of its own and no carrying tool is a gap")
  })

  test("lists a row for every tool macroTools registers", () => {
    const rows = [...readme.matchAll(/^\| `(macro_[a-z_]+)` \|/gm)].map((match) => match[1])
    const names = macroTools(toolContext(fakeService().service, fixture())).map((tool) => tool.name)
    expect(rows).toEqual(names)
  })
})

/** Strip a `#` comment that is not inside a double-quoted span, as the parser does. */
function stripComment(line: string): string {
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted && ch === "\\") {
      i++
      continue
    }
    if (ch === '"') quoted = !quoted
    else if (ch === "#" && !quoted) return line.slice(0, i)
  }
  return line
}

/** Split a line into tokens, honouring double quotes and `\"` escapes, as the parser does. */
function tokenize(line: string): string[] {
  const tokens: string[] = []
  let current = ""
  let quoted = false
  let started = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch === "\\" && line[i + 1] === '"') {
        current += '"'
        i++
      } else if (ch === '"') {
        quoted = false
      } else {
        current += ch
      }
      started = true
      continue
    }
    if (ch === '"') {
      quoted = true
      started = true
    } else if (/\s/.test(ch)) {
      if (started) {
        tokens.push(current)
        current = ""
        started = false
      }
    } else {
      current += ch
      started = true
    }
  }
  if (started) tokens.push(current)
  return tokens
}

/** Blank every backtick- or single-quoted span, so only prose stays matchable. */
function maskQuoted(line: string): string {
  const chars = [...line]
  let backtick = false
  let single = false
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (backtick) {
      chars[i] = " "
      if (ch === "`") backtick = false
      continue
    }
    if (single) {
      chars[i] = " "
      if (ch === "'") single = false
      continue
    }
    if (ch === "`") {
      backtick = true
      chars[i] = " "
    } else if (ch === "'") {
      single = true
      chars[i] = " "
    }
  }
  return chars.join("")
}

/** Whether one answer carries a runnable `macro <verb> …` command invocation. */
function carriesMacroInvocation(answer: string, verbs: ReadonlySet<string>): boolean {
  const alternatives = [...verbs].sort((a, b) => b.length - a.length).join("|")
  const pattern = new RegExp(`(^|[^A-Za-z0-9_])macro[ \\t]+(?:${alternatives})[ \\t]+\\S`)
  for (const raw of answer.split(/\r?\n/)) {
    const line = stripComment(raw)
    // A `macro <verb>` declaration line names the macro, not an invocation.
    if (tokenize(line)[0] === "macro") continue
    if (pattern.test(maskQuoted(line))) return true
  }
  return false
}

/** The verbs `/macro` dispatches, taken from the dispatcher's own sets. */
const DISPATCHED_VERBS: ReadonlySet<string> = new Set([...AUTHORING, ...RUN_VERBS])

describe("the tool-answer audience guard", () => {
  test("flags a copied CLI hint", () => {
    expect(carriesMacroInvocation("check with macro status run-1 --repo /tmp/x", DISPATCHED_VERBS)).toBe(
      true,
    )
  })

  test("clears macro_status, a refusal, a usage template, and a single-quoted recovery recipe", () => {
    const answer = [
      "run-abc",
      "continue with macro_status: pass run run-abc and repo /tmp/x",
      "macro run: --agent NAME is required",
      'macro answer: usage is `macro answer <run> <step> TEXT`',
      "run 'macro resume run-1 --repo /tmp/x' to adopt",
    ].join("\n")
    expect(carriesMacroInvocation(answer, DISPATCHED_VERBS)).toBe(false)
  })

  test("clears stored-source declaration lines that name a verb", () => {
    for (const source of ["macro list", "macro list # note", "macro list extra"]) {
      expect(carriesMacroInvocation(`${source}\nparam x`, DISPATCHED_VERBS)).toBe(false)
    }
  })

  test("no tool answer carries a runnable macro command invocation", async () => {
    const answers: Array<{ tool: string; text: string }> = []
    const record = (tool: string, text: string) => answers.push({ tool, text })

    // One fixture serves every tool that reads the repo or user store, so the
    // guard stays cheap: one seed covers show, run, and validate.
    const f = fixture({ git: true })
    writeMacro(f.roots.repo, "alpha")
    writeMacro(f.roots.repo, "disposable")
    writeMacro(f.roots.repo, "rename-me")
    const list = macroTools(toolContext(fakeService().service, f, { repoIsGit: true }))
    const toolNamed = (name: string): MacroTool => {
      const found = list.find((tool) => tool.name === name)
      if (!found) throw new Error(`no tool ${name}`)
      return found
    }

    // The parity table's input for every tool it rows, then the inputs the other
    // tools' own tests drive. `macro_resume` is driven below against a paused run.
    for (const pair of pairs) {
      if (pair.tool === "macro_resume") continue
      record(pair.tool, await toolNamed(pair.tool).execute(pair.input))
    }
    record("macro_help", await toolNamed("macro_help").execute({}))
    record("macro_create", await toolNamed("macro_create").execute({ name: "fresh" }))
    record("macro_validate", await toolNamed("macro_validate").execute({ macro: "alpha" }))
    record("macro_delete", await toolNamed("macro_delete").execute({ macro: "disposable" }))
    record("macro_rename", await toolNamed("macro_rename").execute({ macro: "rename-me", name: "renamed-one" }))
    record("macro_registry", await toolNamed("macro_registry").execute({}))

    // macro_resume against a paused run: pause it, apply the control on a tick,
    // then resume with the run's repository named.
    const resumedRepo = tempRepo()
    const child = new FakeChild()
    const deps = makeDeps(new FakeClock(), child)
    const specPath = writeSpec(resumedRepo, "macro one\nstep implement tasks/alpha.md\n")
    const { runId, runDir } = await startRun({
      specPath,
      repo: resumedRepo,
      agent: "build",
      originSessionID: null,
      deps,
    })
    const resumedTools = tools(makeService(deps, f.repo), f)
    await resumedTools("macro_pause").execute({ run: runId, repo: resumedRepo })
    await tick(runDir, deps)
    child.reply = () => null
    record("macro_resume", await resumedTools("macro_resume").execute({ run: runId, repo: resumedRepo }))

    const dispatched = await dispatchedRun()
    record(
      "macro_return",
      await tools(fakeService().service, dispatched.f, {
        findReturnTarget: returnTargetOf(dispatched.runDir),
      })("macro_return").execute({ status: "ok", summary: "ok" }, dispatched.sessionID),
    )

    const expected = macroTools(toolContext(fakeService().service, fixture())).map(
      (tool) => tool.name,
    )
    expect([...new Set(answers.map((answer) => answer.tool))].sort()).toEqual([...expected].sort())
    for (const answer of answers) {
      expect({ tool: answer.tool, invocation: carriesMacroInvocation(answer.text, DISPATCHED_VERBS) }).toEqual({
        tool: answer.tool,
        invocation: false,
      })
    }
  })

  test("the guard fails when a collected answer carries a copied hint", () => {
    const seeded = ["run-abc", "check with macro status run-1 --repo /tmp/x"]
    expect(seeded.some((text) => carriesMacroInvocation(text, DISPATCHED_VERBS))).toBe(true)
  })
})

/** A resolver over one run's state, so the handler test needs no plugin entry. */
function returnTargetOf(runDir: string): (sessionID: string) => ReturnTarget | null {
  return (sessionID) => {
    const state = readState(runDir)
    if (!state) return null
    for (const record of Object.values(state.steps)) {
      if (record.status === "dispatched" && record.sessionID === sessionID) {
        return { runDir, step: record.id, returnPath: record.returnPath, attempt: record.attempts }
      }
    }
    return null
  }
}

/** Build a run and tick once so its first step is dispatched to a fake child. */
async function dispatchedRun() {
  const f = fixture()
  const clock = new FakeClock()
  const child = new FakeChild()
  // Withhold the reply so the step stays dispatched for the handler to settle.
  child.reply = () => null
  const deps = makeDeps(clock, child)
  const specPath = writeSpec(f.repo, "macro one\nstep implement tasks/alpha.md\n")
  const { runDir } = await startRun({
    specPath,
    repo: f.repo,
    agent: "build",
    originSessionID: "origin-1",
    deps,
  })
  await tick(runDir, deps)
  const state = readState(runDir) as RunState
  const record = state.steps.s1
  return { f, clock, child, deps, runDir, state, record, sessionID: record.sessionID as string }
}

/** Build a run paused on a genuine fold conflict with a pending resolver child. */
async function conflictResolverRun() {
  const f = fixture()
  const clock = new FakeClock()
  const child = new FakeChild()
  const deps = makeDeps(clock, child)
  writeFileSync(join(f.repo, "conflict.txt"), "base\n")
  execFileSync("git", ["add", "conflict.txt"], { cwd: f.repo })
  execFileSync("git", ["commit", "-qm", "base conflict"], { cwd: f.repo })
  const specPath = writeSpec(
    f.repo,
    `macro conflict
foreach tasks(status=open) as task
  step implement $task
  step commit $task on_error stop
end
`,
  )
  child.reply = (context) => {
    if (context.stepId.endsWith(".fold-resolver")) return null
    const verb = /Verb: (\w+)/.exec(context.text)?.[1]
    if (verb === "implement") {
      writeFileSync(join(context.directory, "conflict.txt"), "lane\n")
      execFileSync("git", ["add", "conflict.txt"], { cwd: context.directory })
      execFileSync("git", ["commit", "-qm", "add conflict"], { cwd: context.directory })
    }
    if (verb === "commit") {
      writeFileSync(join(f.repo, "conflict.txt"), "target\n")
      execFileSync("git", ["add", "conflict.txt"], { cwd: f.repo })
      execFileSync("git", ["commit", "-qm", "target conflict"], { cwd: f.repo })
    }
    return { status: "ok", summary: "ok" }
  }
  const { runDir } = await startRun({
    specPath,
    repo: f.repo,
    agent: "build",
    originSessionID: "origin-1",
    deps,
  })
  let state = readState(runDir) as RunState
  for (let i = 0; i < 40; i++) {
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    if (Object.values(state.steps).some((record) => record.foldResolver !== undefined)) break
  }
  const resolver = state.steps["s3@t1"]?.foldResolver
  expect(resolver?.status).toBe("pending")
  const sessionID = resolver!.sessionID as string
  const service = makeService(deps, f.repo)
  const target = findReturnTarget(f.repo, service, sessionID)
  expect(target).toEqual({
    runDir,
    step: "s3@t1.fold-resolver",
    returnPath: mailboxPath(runDir, "s3@t1.fold-resolver"),
  })
  return { f, clock, child, deps, runDir, state, resolver, sessionID, service, target }
}

describe("macro_return", () => {
  test("writes the canonical mailbox return, logs it, and the step settles", async () => {
    const { f, deps, runDir, record, sessionID } = await dispatchedRun()
    const tool = tools(fakeService().service, f, {
      findReturnTarget: returnTargetOf(runDir),
    })("macro_return")

    const text = await tool.execute(
      { status: "ok", summary: "implemented the task", artifacts: ["a.ts"], tokens: 12 },
      sessionID,
    )
    expect(text).toContain("s1")

    const returned = JSON.parse(readFileSync(record.returnPath, "utf8")) as Record<string, unknown>
    expect(returned).toMatchObject({
      step: "s1",
      session: sessionID,
      status: "ok",
      summary: "implemented the task",
    })
    expect(returned.artifacts).toEqual(["a.ts"])
    expect(returned.tokens).toBe(12)

    const lines = readLog(runDir, 0).map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(
      lines.some(
        (line) =>
          line.event === "return_recorded" &&
          line.step === "s1" &&
          line.session === sessionID &&
          line.source === "tool",
      ),
    ).toBe(true)

    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s1.status).toBe("done")
  })

  test("a recorded return requests the debounced wake for its run", async () => {
    const { f, runDir, sessionID } = await dispatchedRun()
    const wakes: string[] = []
    const tool = tools(fakeService().service, f, {
      findReturnTarget: returnTargetOf(runDir),
      wake: (dir) => wakes.push(dir),
    })("macro_return")

    await tool.execute({ status: "ok", summary: "done" }, sessionID)

    expect(wakes).toEqual([runDir])
  })

  test("a findings list is recorded on the mailbox and the step record", async () => {
    const { f, deps, runDir, record, sessionID } = await dispatchedRun()
    const tool = tools(fakeService().service, f, {
      findReturnTarget: returnTargetOf(runDir),
    })("macro_return")
    const findings = "Gaps: 1. the description test asserts disconnected substrings"

    await tool.execute({ status: "ok", summary: "gaps: weak proof", findings }, sessionID)

    const returned = JSON.parse(readFileSync(record.returnPath, "utf8")) as Record<string, unknown>
    expect(returned.findings).toBe(findings)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s1.findings).toBe(findings)
  })

  test("a second call for the same session leaves the first return untouched", async () => {
    const { f, runDir, record, sessionID } = await dispatchedRun()
    const tool = tools(fakeService().service, f, {
      findReturnTarget: returnTargetOf(runDir),
    })("macro_return")

    await tool.execute({ status: "ok", summary: "first" }, sessionID)
    const before = readFileSync(record.returnPath, "utf8")
    const text = await tool.execute({ status: "failed", summary: "second" }, sessionID)

    expect(text).toContain("already recorded")
    expect(readFileSync(record.returnPath, "utf8")).toBe(before)
  })

  test("a session with no dispatched step writes no file and returns an error", async () => {
    const { f, runDir, record } = await dispatchedRun()
    const tool = tools(fakeService().service, f, {
      findReturnTarget: returnTargetOf(runDir),
    })("macro_return")

    const text = await tool.execute({ status: "ok", summary: "nope" }, "unknown-session")

    expect(text).toBe("macro_return: no dispatched macro step belongs to that session")
    expect(text).not.toContain("write")
    expect(text).not.toContain(mailboxPath(runDir, "s1"))
    expect(existsSync(record.returnPath)).toBe(false)
  })

  test("a stale session with no dispatched step is refused and leaves a canonical mailbox unchanged", async () => {
    const { f, runDir, record, sessionID } = await dispatchedRun()
    const canonical = record.returnPath
    writeJsonAtomic(canonical, {
      step: "s1",
      session: sessionID,
      status: "ok",
      summary: "current attempt",
      artifacts: [],
    })
    const before = readFileSync(canonical, "utf8")
    const tool = tools(fakeService().service, f, {
      findReturnTarget: returnTargetOf(runDir),
    })("macro_return")

    const text = await tool.execute({ status: "ok", summary: "stale" }, "stale-session")

    expect(text).toContain("no dispatched macro step belongs to that session")
    expect(readFileSync(canonical, "utf8")).toBe(before)
  })

  test("a stale canonical mailbox from another session is moved aside and its tokens counted once", async () => {
    const { f, deps, runDir, record, sessionID } = await dispatchedRun()
    const canonical = record.returnPath
    const stale = {
      step: "s1",
      session: "stale-session",
      status: "ok",
      summary: "stale attempt",
      tokens: 7,
      artifacts: [],
    }
    writeJsonAtomic(canonical, stale)
    const tool = tools(fakeService().service, f, {
      findReturnTarget: returnTargetOf(runDir),
    })("macro_return")

    const text = await tool.execute({ status: "ok", summary: "current attempt" }, sessionID)

    expect(text).toBe("recorded the return for s1")
    const current = JSON.parse(readFileSync(canonical, "utf8")) as Record<string, unknown>
    expect(current.session).toBe(sessionID)
    expect(current.summary).toBe("current attempt")
    const aside = mailboxAsidePath(runDir, "s1", 1, "stale-session")
    expect(existsSync(aside)).toBe(true)
    expect(JSON.parse(readFileSync(aside, "utf8"))).toEqual(stale)
    const pointer = JSON.parse(
      readFileSync(join(runDir, "mailbox", "s1.current.json"), "utf8"),
    ) as Record<string, unknown>
    expect(pointer).toEqual({ attempt: 1, path: "mailbox/s1.attempt-1.json" })
    let state = readState(runDir) as RunState
    expect(state.spentTokens).toBe(7)
    expect(state.consumed.tokens).toBe(7)
    expect(state.countedSessions).toContain("stale-session")
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.spentTokens).toBe(7)
    expect(state.consumed.tokens).toBe(7)
    expect(state.steps.s1.status).toBe("done")
    expect(state.steps.s1.summary).toBe("current attempt")
    expect(existsSync(join(runDir, "mailbox", "s1.current.json"))).toBe(false)
  })

  test("a stale attempt's session-scoped file write leaves the accepted canonical return intact and is ignored", async () => {
    const { f, deps, runDir, record, sessionID } = await dispatchedRun()
    const tool = tools(fakeService().service, f, {
      findReturnTarget: returnTargetOf(runDir),
    })("macro_return")
    await tool.execute({ status: "ok", summary: "current attempt" }, sessionID)
    const canonicalBefore = readFileSync(record.returnPath, "utf8")
    const stalePath = sessionMailboxPath(runDir, "s1", "stale-attempt")
    const attemptStalePath = sessionMailboxPath(runDir, "s1", "stale-attempt", 1)
    const stale = {
      step: "s1",
      session: "stale-attempt",
      status: "failed",
      summary: "stale attempt",
      artifacts: [],
    }
    writeJsonAtomic(stalePath, stale)
    writeJsonAtomic(attemptStalePath, stale)

    expect(readFileSync(record.returnPath, "utf8")).toBe(canonicalBefore)
    expect(existsSync(stalePath)).toBe(true)
    expect(existsSync(attemptStalePath)).toBe(true)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.steps.s1.summary).toBe("current attempt")
    expect(readFileSync(record.returnPath, "utf8")).toBe(canonicalBefore)
    expect(existsSync(stalePath)).toBe(true)
    expect(existsSync(attemptStalePath)).toBe(true)

    // With no canonical return yet, the stale session-scoped files alone are ignored.
    const fresh = await dispatchedRun()
    const freshStale = sessionMailboxPath(fresh.runDir, "s1", "stale-attempt")
    const freshAttemptStale = sessionMailboxPath(fresh.runDir, "s1", "stale-attempt", 1)
    for (const path of [freshStale, freshAttemptStale]) {
      writeJsonAtomic(path, {
        step: "s1",
        session: "stale-attempt",
        status: "ok",
        summary: "stale attempt",
        artifacts: [],
      })
    }
    await tick(fresh.runDir, fresh.deps)
    expect((readState(fresh.runDir) as RunState).steps.s1.status).toBe("dispatched")
    expect(existsSync(fresh.record.returnPath)).toBe(false)
  })

  test("a return written to the brief-named attempt-scoped fallback path is adopted for its attempt", async () => {
    const { runDir, deps, record, sessionID } = await dispatchedRun()
    const briefPath = sessionMailboxPath(runDir, "s1", sessionID, 1)
    expect(briefPath).not.toBe(record.returnPath)
    writeJsonAtomic(briefPath, {
      step: "s1",
      session: sessionID,
      status: "ok",
      summary: "from the fallback path",
      artifacts: [],
    })
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.steps.s1.summary).toBe("from the fallback path")
    const saved = JSON.parse(readFileSync(record.returnPath, "utf8")) as Record<string, unknown>
    expect(saved.summary).toBe("from the fallback path")
  })

  test("a stale file on a fold resolver's mailbox moves aside under the attemptless aside name", async () => {
    const { f, runDir, sessionID, service } = await conflictResolverRun()
    const resolverMailbox = mailboxPath(runDir, "s3@t1.fold-resolver")
    writeJsonAtomic(resolverMailbox, {
      step: "s3@t1.fold-resolver",
      session: "stale-resolver",
      status: "ok",
      summary: "stale resolver return",
      artifacts: [],
    })
    const tool = tools(service, f, {
      findReturnTarget: (id) => findReturnTarget(f.repo, service, id),
    })("macro_return")

    const text = await tool.execute({ status: "ok", summary: "resolved the conflict" }, sessionID)

    expect(text).toBe("recorded the return for s3@t1.fold-resolver")
    const aside = join(runDir, "mailbox", "s3@t1.aside-fold-resolver.json")
    expect(existsSync(aside)).toBe(true)
    expect(JSON.parse(readFileSync(aside, "utf8"))).toMatchObject({
      session: "stale-resolver",
      summary: "stale resolver return",
    })
    expect(existsSync(join(runDir, "mailbox", "s3@t1.fold-resolver.current.json"))).toBe(false)
  })

  test("a settle-time fold resolver's macro_return is accepted from the resolver mailbox and completes the fold", async () => {
    const { f, deps, runDir, sessionID, service, target } = await conflictResolverRun()
    const tool = tools(service, f, {
      findReturnTarget: (id) => findReturnTarget(f.repo, service, id),
    })("macro_return")

    // A stale file on the resolver's attemptless mailbox moves aside under the
    // attemptless aside name, taking the collision suffix when already taken,
    // and writes no current pointer for the resolver.
    const resolverMailbox = mailboxPath(runDir, "s3@t1.fold-resolver")
    const takenAside = join(runDir, "mailbox", "s3@t1.aside-fold-resolver.json")
    writeJsonAtomic(resolverMailbox, {
      step: "s3@t1.fold-resolver",
      session: "stale-resolver",
      status: "ok",
      summary: "stale resolver return",
      artifacts: [],
    })
    writeJsonAtomic(takenAside, { taken: true })

    const text = await tool.execute({ status: "ok", summary: "resolved the conflict" }, sessionID)

    expect(text).toBe("recorded the return for s3@t1.fold-resolver")
    expect(existsSync(takenAside)).toBe(true)
    const collidedAside = join(runDir, "mailbox", "s3@t1.aside-fold-resolver.2.json")
    expect(existsSync(collidedAside)).toBe(true)
    expect(JSON.parse(readFileSync(collidedAside, "utf8"))).toMatchObject({
      session: "stale-resolver",
      summary: "stale resolver return",
    })
    expect(existsSync(join(runDir, "mailbox", "s3@t1.fold-resolver.current.json"))).toBe(false)
    const returned = JSON.parse(readFileSync(target!.returnPath, "utf8")) as Record<string, unknown>
    expect(returned).toMatchObject({
      step: "s3@t1.fold-resolver",
      session: sessionID,
      status: "ok",
      summary: "resolved the conflict",
    })
    writeFileSync(join(f.repo, "conflict.txt"), "resolved\n")
    execFileSync("git", ["add", "conflict.txt"], { cwd: f.repo })
    execFileSync("git", ["-c", "core.editor=true", "cherry-pick", "--continue"], {
      cwd: f.repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
    let state = readState(runDir) as RunState
    for (let i = 0; i < 100; i++) {
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      if (state.run.status !== "running") break
    }
    expect(state.run.status).toBe("done")
    expect(state.steps["s3@t1"].foldResolver?.status).toBe("resolved")
    expect(state.steps["s3@t1"].foldStatus).toBe("folded")
    expect(readFileSync(join(f.repo, "conflict.txt"), "utf8")).toBe("resolved\n")
  })

  test("the brief asks for macro_return first and keeps the file fallback", async () => {
    const { child, runDir, record } = await dispatchedRun()
    const brief = child.dispatches[0].text
    const sessionID = child.dispatches[0].sessionID

    expect(brief).toContain("macro_return")
    expect(brief).toContain('"question"')

    const marker = "If the macro_return tool is unavailable"
    const at = brief.indexOf(marker)
    expect(at).toBeGreaterThan(0)
    const toolParagraph = brief.slice(0, at)
    const fallback = brief.slice(at)
    const scoped = sessionMailboxPath(runDir, "s1", sessionID, 1)

    expect(toolParagraph).not.toContain(record.returnPath)
    expect(toolParagraph).not.toContain(scoped)
    expect(toolParagraph).not.toContain('"step"')
    expect(toolParagraph).not.toContain('"session"')
    // A pick step must be told the tool accepts the task path it chose, or it
    // omits "selected" and the tick fails the step for having picked nothing.
    expect(toolParagraph).toContain('"selected"')
    expect(fallback).toContain(scoped)
    expect(fallback).not.toContain(record.returnPath)
    expect(fallback).toContain('"step"')
    expect(fallback).toContain('"session"')
  })
})

describe("macro_stop step target and macro_budget", () => {
  test("macro_stop passes an optional step target to the service", async () => {
    const f = fixture()
    const { service, calls } = fakeService()
    const text = await tools(service, f)("macro_stop").execute({ run: "run-abc", step: "s1" })
    expect(text).toBe("stop requested for run-abc; the next tick applies it")
    expect(calls.stop[0]).toMatchObject({ run: "run-abc", step: "s1" })
  })

  test("macro_budget passes the budget patch and surfaces an immutable-field refusal", async () => {
    const f = fixture()
    const { service, calls } = fakeService()
    const text = await tools(service, f)("macro_budget").execute({
      run: "run-abc",
      budget: { iterations: 10, tokens: null },
    })
    expect(text).toBe("budget requested for run-abc; the next tick applies it")
    expect(calls.budget[0]).toMatchObject({
      run: "run-abc",
      budget: { iterations: 10, tokens: null },
    })

    const refused = await tools(
      fakeService({
        budget: () => ({
          ok: false,
          error: "budget field 'params' is immutable: params and agent are fixed at run start",
        }),
      }).service,
      f,
    )("macro_budget").execute({ run: "run-abc", budget: { params: { p: "x" } } })
    expect(refused).toContain("params")
    expect(refused).toContain("immutable")
  })
})
