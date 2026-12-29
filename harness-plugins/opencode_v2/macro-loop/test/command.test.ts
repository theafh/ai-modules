import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { executeCommand, COMMAND_USAGE, type CommandContext } from "../src/command.js"
import { writeControl } from "../src/control.js"
import { defaultMacroRoots, shippedMacroRoot, type MacroRoots } from "../src/macros.js"
import { startRun } from "../src/run.js"
import { formatRegistryReport, type RegistryReport } from "../src/registry.js"
import { createService, type MacroService } from "../src/service.js"
import { readState, type RunState } from "../src/state.js"
import { tick } from "../src/tick.js"
import { formatRunList, formatSnapshot, type RunSnapshot } from "../src/snapshot.js"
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

interface Overrides {
  run?: () => Promise<{ runId: string }>
  status?: () => RunSnapshot | { error: string }
  list?: () => RunSnapshot[]
  pause?: () => { ok: boolean; error?: string }
  stop?: () => { ok: boolean; error?: string }
  resume?: () => Promise<{ ok: boolean; error?: string }>
  requeue?: () => { ok: boolean; error?: string }
  budget?: () => { ok: boolean; error?: string }
  message?: () => { ok: boolean; error?: string }
  answer?: () => { ok: boolean; error?: string }
  logs?: () => string[]
  steps?: () => { text: string } | { error: string }
  stats?: () => { text: string; summary: string } | { error: string }
  registry?: () => RegistryReport
}

function fakeService(overrides: Overrides = {}) {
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
      return overrides.pause ? overrides.pause() : { ok: true }
    },
    stop(input) {
      calls.stop.push(input)
      return overrides.stop ? overrides.stop() : { ok: true }
    },
    async resume(input) {
      calls.resume.push(input)
      return overrides.resume ? overrides.resume() : { ok: true }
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
      return overrides.logs ? overrides.logs() : ["line one"]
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
      return overrides.registry
        ? overrides.registry()
        : { now: 0, mode: "overview", total: 0, active: 0, stalled: 0, entries: [] }
    },
    runDirs() {
      return []
    },
  }
  return { service, calls }
}

/** A repository with fresh user and repo stores; the shipped tier is the package. */
function fixture(options: { git?: boolean; shipped?: string } = {}) {
  const repo = tempRepo({ "alpha.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n" })
  if (options.git) execFileSync("git", ["init", "-q"], { cwd: repo })
  const root = mkdtempSync(join(repo, "stores-"))
  const roots: MacroRoots = {
    user: join(root, "user"),
    repo: join(repo, ".opencode", "macros"),
    shipped: options.shipped ?? SHIPPED,
  }
  mkdirSync(roots.user, { recursive: true })
  mkdirSync(roots.repo, { recursive: true })
  return { repo, roots }
}

function context(
  text: string,
  service: MacroService,
  fixtureValue: { repo: string; roots: MacroRoots },
  overrides: Partial<CommandContext> = {},
): CommandContext {
  return {
    text,
    sessionID: "sess-1",
    delivery: "steer",
    service,
    roots: fixtureValue.roots,
    baseDir: fixtureValue.repo,
    repo: fixtureValue.repo,
    repoIsGit: false,
    by: "tester",
    ...overrides,
  }
}

async function run(text: string, overrides: Overrides = {}, fixtureValue = fixture()) {
  const { service, calls } = fakeService(overrides)
  const response = await executeCommand(context(text, service, fixtureValue))
  return { response, calls, ...fixtureValue }
}

function writeMacro(dir: string, name: string, source = MACRO): string {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${name}.macro`)
  writeFileSync(path, source)
  return path
}

describe("macro command run verbs", () => {
  test("run returns the run id and a status hint, and passes agent plus origin session", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "alpha")
    const { response, calls } = await run("run alpha --agent build", {}, f)
    expect(response.kind).toBe("synthetic")
    expect(response.text).toBe(`run-abc\ncheck with macro status run-abc --repo ${f.repo}`)
    expect(calls.run[0]).toMatchObject({
      agent: "build",
      repo: f.repo,
      originSessionID: "sess-1",
      spec: join(f.roots.repo, "alpha.macro"),
    })
  })

  test("run --dry-run prints the previewed plan and creates no run directory", async () => {
    const f = fixture()
    const { response, calls } = await run(
      "run single-task-implement-audit --dry-run --agent build --param task_file=alpha",
      {},
      f,
    )
    expect(response.kind).toBe("synthetic")
    const lines = response.text.split("\n")
    expect(lines[0]).toBe("macro single-task-implement-audit agent build")
    // A non-zero step count proves the preview expanded the work set, not just
    // echoed the name; the fixture's one task yields one work item.
    expect(lines[1]).toMatch(/^steps [1-9]\d*$/)
    expect(lines.slice(2)).toEqual(["item alpha"])
    expect(calls.run).toHaveLength(0)
    expect(existsSync(join(f.repo, ".macro-loop"))).toBe(false)
  })

  test("run --dry-run refuses a missing required parameter with the run prefix", async () => {
    const f = fixture()
    const { response, calls } = await run(
      "run single-task-implement-audit --agent build --dry-run",
      {},
      f,
    )
    expect(response.text).toBe(
      "macro run: missing required parameter 'task_file' (pass --param task_file=…)",
    )
    expect(calls.run).toHaveLength(0)
    expect(existsSync(join(f.repo, ".macro-loop"))).toBe(false)
  })

  test("a bare --param answers one line and calls no service", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "alpha")
    const { response, calls } = await run("run alpha --agent build --param", {}, f)
    expect(response.text).toBe("macro run: --param '' is not key=value")
    expect(calls.run).toHaveLength(0)
  })

  test("run --repo DIR takes the run root from DIR", async () => {
    const f = fixture()
    const repo = join(f.repo, "other")
    writeMacro(join(repo, ".opencode", "macros"), "alpha")
    const { response, calls } = await run("run alpha --agent build --repo other", {}, f)
    expect(calls.run[0]).toMatchObject({ repo })
    expect(response.text).toBe(`run-abc\ncheck with macro status run-abc --repo ${repo}`)
  })

  test("run without --agent answers one line and calls no service", async () => {
    const { response, calls } = await run("run alpha")
    expect(response.text).toBe("macro run: --agent NAME is required")
    expect(calls.run).toHaveLength(0)
  })

  test("--repo DIR resolves against the base directory for run verbs", async () => {
    const { response, calls, repo } = await run("status --repo other")
    expect(calls.status[0]).toMatchObject({ repo: join(repo, "other") })
    expect(response.text).toBe(formatSnapshot(SNAPSHOT))
  })

  test("status with no run renders the latest snapshot, or the service error", async () => {
    const latest = await run("status")
    expect(latest.response.text).toBe(formatSnapshot(SNAPSHOT))
    const none = await run("status", { status: () => ({ error: "no runs found" }) })
    expect(none.response.text).toBe("no runs found")
  })

  test("status <run> renders that run's snapshot", async () => {
    const { response, calls } = await run("status run-abc")
    expect(calls.status[0]).toMatchObject({ run: "run-abc" })
    expect(response.text).toBe(formatSnapshot(SNAPSHOT))
  })

  test("list renders one line per run", async () => {
    const { response, repo } = await run("list")
    expect(response.text).toBe(formatRunList([SNAPSHOT], repo))
  })

  test("pause, stop, and resume call their service method and print the exact line", async () => {
    const paused = await run("pause run-abc")
    expect(paused.calls.pause[0]).toMatchObject({ run: "run-abc" })
    expect(paused.response.text).toBe("paused run-abc")

    const stopped = await run("stop run-abc")
    expect(stopped.calls.stop[0]).toMatchObject({ run: "run-abc" })
    expect(stopped.response.text).toBe("stop requested for run-abc; the next tick applies it")

    const resumed = await run("resume run-abc")
    expect(resumed.calls.resume[0]).toMatchObject({ run: "run-abc" })
    expect(resumed.response.text).toBe("resumed run-abc")
  })

  test("resume a stopped run reports resumed and leaves it running", async () => {
    const repo = tempRepo()
    const clock = new FakeClock(1_700_000_000_000)
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, "macro stopme\nstep implement tasks/alpha.md\n")
    const started = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "sess-1",
      deps,
    })
    child.reply = () => null
    await tick(started.runDir, deps)
    writeControl(started.runDir, "stop", clock.now())
    await tick(started.runDir, deps)
    expect((readState(started.runDir) as RunState).run.status).toBe("stopped")

    const f = fixture()
    const service = makeService(deps, repo)
    const response = await executeCommand(
      context(`resume ${started.runId}`, service, { repo, roots: f.roots }),
    )
    expect(response.text).toBe(`resumed ${started.runId}`)
    expect((readState(started.runDir) as RunState).run.status).toBe("running")
  })

  test("answer parses flags out first and keeps the rest of the line as text", async () => {
    const f = fixture()
    const { response, calls } = await run("answer run-abc s1 hello there --repo other", {}, f)
    expect(calls.answer[0]).toMatchObject({
      run: "run-abc",
      step: "s1",
      text: "hello there",
      repo: join(f.repo, "other"),
      by: "tester",
    })
    expect(response.text).toBe("answered run-abc")
    expect(calls.answerAndWake).toHaveLength(1)
  })

  test("logs resolves the run first, honours --tail, and answers an unknown run", async () => {
    const found = await run("logs run-abc --tail 5", { logs: () => ["a", "b"] })
    expect(found.calls.logs[0]).toMatchObject({ run: "run-abc", tail: 5 })
    expect(found.response.text).toBe("a\nb")

    const filtered = await run("logs run-abc --step s1 --event return", {
      logs: () => ["matched"],
    })
    expect(filtered.calls.logs[0]).toMatchObject({
      run: "run-abc",
      step: "s1",
      event: "return",
    })
    expect(filtered.response.text).toBe("matched")

    const unknown = await run("logs missing", { status: () => ({ error: "no run matches 'missing'" }) })
    expect(unknown.response.text).toBe("no run matches 'missing'")
    expect(unknown.calls.logs).toHaveLength(0)
  })

  test("steps reads the bounded diagnosis for one run and optionally one step", async () => {
    const found = await run("steps run-abc s1")
    expect(found.calls.steps[0]).toMatchObject({ run: "run-abc", step: "s1" })
    expect(found.response.text).toContain("run run-abc")
  })

  test("a run-scope rejection surfaces as one line and creates no run", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "alpha")
    const { response } = await run("run alpha --agent build", {
      run: async () => {
        throw new Error("macro 'alpha' is stored for another repository")
      },
    }, f)
    expect(response.text).toBe("macro run: macro 'alpha' is stored for another repository")
    expect(response.text.split("\n")).toHaveLength(1)
  })

  test("registry prints the report and passes --repo-filter, not --repo, as the path", async () => {
    const f = fixture()
    const report: RegistryReport = {
      now: 0,
      mode: "overview",
      total: 0,
      active: 0,
      stalled: 0,
      entries: [],
    }
    const { response, calls } = await run(
      "registry --repo other --repo-filter sub --search alpha --status active --run run-x",
      { registry: () => report },
      f,
    )
    expect(response.text).toBe(formatRegistryReport(report))
    expect(calls.registry[0]).toMatchObject({
      repo: join(f.repo, "sub"),
      search: "alpha",
      status: "active",
      run: "run-x",
    })
  })

  test("an unknown verb answers one line and calls no service", async () => {
    const { response, calls } = await run("frobnicate")
    expect(response.text).toContain("unknown verb 'frobnicate'")
    expect(Object.values(calls).flat()).toHaveLength(0)
  })

  test("an unresolvable macro name answers one line and changes nothing", async () => {
    const { response, calls } = await run("run absent --agent build")
    expect(response.text).toContain("no macro named 'absent'")
    expect(calls.run).toHaveLength(0)
  })
})

describe("macro command authoring verbs", () => {
  test("new writes the named file from the default template", async () => {
    const { response, roots } = await run("new fresh")
    const path = join(roots.user, "fresh.macro")
    expect(response.text).toBe(`created ${path}`)
    expect(readFileSync(path, "utf8")).toContain("macro fresh")
  })

  test("new --from copies the source and rewrites the declared name", async () => {
    const f = fixture()
    const source = "macro source-name\nstep implement tasks/alpha.md\n"
    const from = writeMacro(f.roots.repo, "source-name", source)
    const { response, roots } = await run(`new fresh --from ${from}`, {}, f)
    const path = join(roots.user, "fresh.macro")
    expect(response.text).toBe(`created ${path}`)
    const written = readFileSync(path, "utf8")
    expect(written.split("\n")[0]).toBe("macro fresh")
    expect(written).toContain("step implement tasks/alpha.md")
  })

  test("new --from refuses a broken source with its line-numbered error", async () => {
    const f = fixture()
    const broken = writeMacro(f.roots.repo, "broken", "macro broken\nstep nonsense x\n")
    const { response, roots } = await run(`new fresh --from ${broken}`, {}, f)
    expect(response.text).toContain("line ")
    expect(existsSync(join(roots.user, "fresh.macro"))).toBe(false)
  })

  test("new refuses names outside the grammar and accepts a hyphenated name", async () => {
    for (const name of ["../x", "Foo", "a#b", ".x", "x.macro"]) {
      const { response, roots } = await run(`new ${name}`)
      expect(response.text).toContain("is not a macro name")
      expect(existsSync(join(roots.user, `${name}.macro`))).toBe(false)
    }
    // A second positional (`a b`) is refused by the arity check, not silently
    // dropped into a macro named `a`.
    const spaced = await run("new a b")
    expect(spaced.response.text).toContain("macro new:")
    expect(existsSync(join(spaced.roots.user, "a.macro"))).toBe(false)
    const ok = await run("new my-macro-2")
    expect(ok.response.text).toContain("created")
  })

  test("new over an existing file refuses", async () => {
    const f = fixture()
    writeMacro(f.roots.user, "taken")
    const { response } = await run("new taken", {}, f)
    expect(response.text).toContain("already exists")
  })

  test("new --local writes into the repo store inside a git repo", async () => {
    const f = fixture({ git: true })
    const { service } = fakeService()
    const response = await executeCommand(
      context("new local-one --local", service, f, { repoIsGit: true }),
    )
    expect(response.text).toBe(`created ${join(f.roots.repo, "local-one.macro")}`)
    expect(existsSync(join(f.roots.repo, "local-one.macro"))).toBe(true)
  })

  test("new --local outside a repository refuses", async () => {
    const f = fixture()
    const nonGit = mkdtempSync(join(tmpdir(), "macro-non-git-"))
    const { response } = await run("new local-one --local", {}, { ...f, repo: nonGit })
    expect(response.text).toContain("needs a repository")
    expect(existsSync(join(f.roots.repo, "local-one.macro"))).toBe(false)
  })

  test("show prints the source and resolves a relative path against the base directory", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "alpha")
    const byName = await run("show alpha", {}, f)
    expect(byName.response.text).toBe(MACRO)
    const relative = await run("show .opencode/macros/alpha.macro", {}, f)
    expect(relative.response.text).toBe(MACRO)
  })

  test("validate reports a line-numbered error and accepts a shipped macro", async () => {
    const f = fixture()
    const broken = writeMacro(f.roots.repo, "broken", "macro broken\nstep nonsense x\n")
    const bad = await run(`validate ${broken}`, {}, f)
    expect(bad.response.text).toContain("line ")
    const good = await run("validate single-task-implement-audit", {}, f)
    expect(good.response.text).toBe("valid")
  })

  test("specs lists every macro as origin, name, path ordered repo, user, shipped", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "alpha")
    writeMacro(f.roots.user, "alpha")
    const { response } = await run("specs", {}, f)
    const lines = response.text.split("\n")
    expect(lines[0]).toBe(`repo alpha ${join(f.roots.repo, "alpha.macro")}`)
    expect(lines[1]).toBe(`user alpha ${join(f.roots.user, "alpha.macro")}`)
    expect(lines.some((line) => line.startsWith("shipped single-task-implement-audit "))).toBe(true)
    const origins = lines.map((line) => line.split(" ")[0])
    expect(origins.indexOf("repo")).toBeLessThan(origins.indexOf("user"))
    expect(origins.indexOf("user")).toBeLessThan(origins.indexOf("shipped"))
  })

  test("default roots put the shipped tier under the package, not the cwd", () => {
    const roots = defaultMacroRoots("/some/repo")
    expect(roots.user).toBe(join(homedir(), ".config", "opencode", "macros"))
    expect(roots.repo).toBe(join("/some/repo", ".opencode", "macros"))
    expect(roots.shipped).toBe(join(import.meta.dir, "..", "specs"))
    expect(shippedMacroRoot()).toBe(roots.shipped)
  })

  test("update returns a prompt naming the absolute path, and refuses shipped or missing refs", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "alpha")
    const updated = await run("update alpha tighten the budget", {}, f)
    expect(updated.response.kind).toBe("prompt")
    expect(updated.response.text).toContain(join(f.roots.repo, "alpha.macro"))
    expect(updated.response.text).toContain("tighten the budget")

    const shipped = await run("update single-task-implement-audit do it", {}, f)
    expect(shipped.response.kind).toBe("synthetic")
    expect(shipped.response.text).toContain("read-only")

    const missing = await run("update absent do it", {}, f)
    expect(missing.response.kind).toBe("synthetic")
    expect(missing.response.text).toContain("no macro named 'absent'")
  })
})

describe("macro command resolution", () => {
  test("a name resolves repo before user before shipped", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "alpha", "macro alpha\nstep implement tasks/alpha.md\n")
    writeMacro(f.roots.user, "alpha", "macro alpha\nstep implement tasks/beta.md\n")
    const { response } = await run("show alpha", {}, f)
    expect(response.text).toContain("tasks/alpha.md")
    expect(response.text).not.toContain("tasks/beta.md")
  })

  test("a path reference bypasses name resolution", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "alpha", "macro alpha\nstep implement tasks/alpha.md\n")
    const user = writeMacro(f.roots.user, "alpha", "macro alpha\nstep implement tasks/beta.md\n")
    const { response } = await run(`show ${user}`, {}, f)
    expect(response.text).toContain("tasks/beta.md")
  })

  test("no verb answers the usage line", async () => {
    const { response } = await run("")
    expect(response.text).toBe(COMMAND_USAGE)
  })

  test("the usage line describes resume as taking a paused, stopped, or failed run, an answered parked one, and a running one left by a restart", () => {
    const line = COMMAND_USAGE.split("\n").find((entry) => entry.includes("resume <run>"))
    expect(line).toMatch(/paused.*stopped/)
    expect(line).toContain("failed")
    expect(line).toContain("parked step into awaiting_operator")
    expect(line).toContain("answered parked")
    expect(line).toContain("running after a restart")
  })

  test("the usage line lists the step-scoped requeue verb", () => {
    const line = COMMAND_USAGE.split("\n").find((entry) => entry.includes("requeue <run> <step>"))
    expect(line).toBeDefined()
  })
})

describe("stop step target and budget control surfaces", () => {
  test("stop forwards an optional step target and budget parses Budget fields", async () => {
    const f = fixture()
    const stopped = await run("stop run-abc s1", {}, f)
    expect(stopped.calls.stop[0]).toMatchObject({ run: "run-abc", step: "s1" })
    expect(stopped.response.text).toBe("stop requested for run-abc; the next tick applies it")

    const budget = await run("budget run-abc iterations=10 wallclock=2h tokens=unbounded", {}, f)
    expect(budget.calls.budget[0]).toMatchObject({
      run: "run-abc",
      budget: { iterations: 10, wallclock: 7_200_000, tokens: null },
    })
    expect(budget.response.text).toBe("budget requested for run-abc; the next tick applies it")
  })

  test("budget surfaces an immutable-field refusal and names the field", async () => {
    const f = fixture()
    const refused = await run(
      "budget run-abc params=x",
      {
        budget: () => ({
          ok: false,
          error: "budget field 'params' is immutable: params and agent are fixed at run start",
        }),
      },
      f,
    )
    expect(refused.response.text).toContain("params")
    expect(refused.response.text).toContain("immutable")
  })
})
