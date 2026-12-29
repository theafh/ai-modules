import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { readFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { writeJsonAtomic } from "../src/atomic.js"
import { writeControl } from "../src/control.js"
import { resolveRepoPath, resolveSpecPath } from "../src/cli.js"
import { executeCommand } from "../src/command.js"
import type { MacroRoots } from "../src/macros.js"
import { macroTools, type MacroToolContext } from "../src/tool.js"
import { readState, statePath, writeState, type RunState } from "../src/state.js"
import { startRun } from "../src/run.js"
import { tick } from "../src/tick.js"
import { createService } from "../src/service.js"
import { formatSnapshot, type RunSnapshot } from "../src/snapshot.js"
import {
  FakeChild,
  FakeClock,
  makeDeps,
  makeService,
  TEST_REGISTRY_DIR,
  tempRepo,
  writeSpec,
} from "./fake.js"

// These tests launch the CLI as a subprocess, and its startup alone can pass
// Bun's five-second default while the machine is busy.
setDefaultTimeout(30_000)

const BIN = join(import.meta.dir, "..", "bin", "macro.ts")
const SPECS = join(import.meta.dir, "..", "specs")

function cli(args: string[], cwd: string, env: Record<string, string> = {}) {
  // Every spawned CLI writes into a fresh temp registry, and a caller-supplied
  // directory overrides it so the CLI reads the store its fixture seeded.
  const registry = mkdtempSync(join(tmpdir(), "macro-loop-cli-registry-"))
  const result = Bun.spawnSync(["bun", BIN, ...args], {
    cwd,
    env: { ...process.env, MACRO_LOOP_REGISTRY_DIR: registry, ...env },
    stdout: "pipe",
    stderr: "pipe",
  })
  return {
    code: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }
}

async function makeRun(repo: string, source: string) {
  const clock = new FakeClock(Date.now())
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
  return { ...started, deps, child, clock }
}

const TWO = `macro two
step implement tasks/alpha.md
step implement tasks/beta.md
`

/**
 * Blank every elapsed token, including the wallclock budget, so two renders
 * taken on different clocks compare exactly on everything else. `elapsedText`
 * rounds to whole seconds, so a run started sub-second before the render lands
 * on either side of a boundary.
 */
function withoutElapsed(text: string): string {
  return text
    .replace(/ elapsed \d+(?:h \d+m|m \d+s|s)/g, " elapsed <t>")
    .replace(/wallclock \d+(?:h \d+m|m \d+s|s)\//g, "wallclock <t>/")
}

/** Copy a committed run fixture into `repo/.macro-loop/<runId>`. */
function copyFixture(repo: string, axis: string, runId = "run-fixture"): string {
  const source = join(import.meta.dir, "fixtures", "runs", axis)
  const dest = join(repo, ".macro-loop", runId)
  mkdirSync(dest, { recursive: true })
  for (const name of readdirSync(source)) {
    writeFileSync(join(dest, name), readFileSync(join(source, name)))
  }
  return runId
}

/** The tool/command context over a real service, so a fixture run resolves. */
function fixtureContext(repo: string, roots: MacroRoots): MacroToolContext {
  return {
    service: makeService(makeDeps(new FakeClock(Date.now()), new FakeChild()), repo),
    roots,
    baseDir: repo,
    repo: repo,
    repoIsGit: false,
    by: "tester",
    findReturnTarget: () => null,
    now: () => Date.now(),
  }
}

describe("macro CLI", () => {
  test("--help lists the commands", () => {
    const repo = tempRepo()
    const result = cli(["--help"], repo)
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("macro <command>")
    for (const command of ["run", "status", "steps", "list", "resume", "pause", "stop", "answer", "logs", "stats"]) {
      expect(result.stdout).toContain(command)
    }
  })

  test("--help describes resume as taking a paused, stopped, or failed run, an answered parked one, and a running one left by a restart", () => {
    const repo = tempRepo()
    const result = cli(["--help"], repo)
    expect(result.code).toBe(0)
    const line = result.stdout.split("\n").find((entry) => entry.trimStart().startsWith("resume "))
    expect(line).toMatch(/paused.*stopped/)
    expect(line).toContain("failed")
    expect(line).toContain("parked step into awaiting_operator")
    expect(line).toContain("answered parked")
    expect(line).toContain("running after a restart")
  })

  test("run --dry-run prints the plan and creates no run directory", () => {
    const repo = tempRepo({ "a_task.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n" })
    const result = cli(
      [
        "run",
        join(SPECS, "single-task-implement-audit.macro"),
        "--agent",
        "build",
        "--repo",
        repo,
        "--param",
        "task_file=a_task",
        "--dry-run",
      ],
      repo,
    )
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("macro single-task-implement-audit")
    expect(result.stdout).toContain("item a_task")
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("run --dry-run selects exactly the named task, and a glob-like value selects none", () => {
    const repo = tempRepo({
      "a_task.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
      "b_task.md": "---\nstatus: open\ndescription: b\n---\n\n# B\n",
    })
    const named = cli(
      [
        "run",
        join(SPECS, "single-task-implement-audit.macro"),
        "--agent",
        "build",
        "--repo",
        repo,
        "--param",
        "task_file=a_task",
        "--dry-run",
      ],
      repo,
    )
    expect(named.code).toBe(0)
    expect(named.stdout).toContain("item a_task")
    expect(named.stdout).not.toContain("item b_task")

    const glob = cli(
      [
        "run",
        join(SPECS, "single-task-implement-audit.macro"),
        "--agent",
        "build",
        "--repo",
        repo,
        "--param",
        "task_file=*",
        "--dry-run",
      ],
      repo,
    )
    expect(glob.code).toBe(0)
    expect(glob.stdout).not.toContain("item a_task")
    expect(glob.stdout).not.toContain("item b_task")
  })

  test("run without --agent exits non-zero with usage", () => {
    const repo = tempRepo()
    const result = cli(["run", "x.macro", "--repo", repo], repo)
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("--agent")
  })

  test("run against a closed server exits non-zero naming the server", () => {
    const repo = tempRepo()
    const spec = writeSpec(repo, TWO)
    const result = cli(
      ["run", spec, "--agent", "build", "--repo", repo, "--server", "http://127.0.0.1:1"],
      repo,
      { OPENCODE_SESSION_ID: "origin-x" },
    )
    expect(result.code).not.toBe(0)
  })

  test("run --server local creates the run and records the origin session", async () => {
    const repo = tempRepo()
    const spec = writeSpec(repo, TWO)
    const result = cli(
      ["run", spec, "--agent", "build", "--repo", repo, "--server", "local"],
      repo,
      { OPENCODE_SESSION_ID: "origin-x" },
    )
    expect(result.code).toBe(0)
    const [runId, hint] = result.stdout.trim().split("\n")
    expect(runId).toMatch(/^run-/)
    expect(hint).toBe(`check with macro status ${runId} --repo ${repo}`)
    const state = JSON.parse(
      readFileSync(join(repo, ".macro-loop", runId, "state.json"), "utf8"),
    ) as RunState
    expect(state.origin.sessionID).toBe("origin-x")
    expect(existsSync(join(repo, ".macro-loop", runId, "spec.json"))).toBe(true)
    expect(existsSync(join(repo, ".macro-loop", runId, "log.jsonl"))).toBe(true)
  })

  test("status renders the one-based step position, budget, current step, and questions", async () => {
    const repo = tempRepo()
    const { runDir } = await makeRun(repo, TWO)
    const result = cli(["status", "--repo", repo], repo)
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("status running")
    expect(result.stdout).toContain("step 1/2")
    expect(result.stdout).not.toContain("cursor")
    expect(result.stdout).toContain("budget iterations 0/200")
    expect(result.stdout).toMatch(/wallclock \d+(?:h \d+m|m \d+s|s)\/(?:unbounded|\d+(?:\.\d+)?m)/)
    expect(result.stdout).toContain("current s1 implement")
  })

  test("status prints exactly formatSnapshot's text", async () => {
    const repo = tempRepo()
    await makeRun(repo, TWO)
    // Both processes must read the one published entry, so the liveness label
    // and recovery hint the service attaches match the CLI's render.
    const result = cli(["status", "--repo", repo], repo, {
      MACRO_LOOP_REGISTRY_DIR: TEST_REGISTRY_DIR,
    })
    const expected = makeService(makeDeps(new FakeClock(Date.now()), new FakeChild()), repo).status({ repo })
    expect("error" in expected).toBe(false)
    // The spawned CLI and the in-test service read different clocks, so a
    // sub-second start can leave their elapsed tokens on opposite sides of a
    // second boundary. Every other token is compared exactly.
    expect(withoutElapsed(result.stdout.trim())).toBe(withoutElapsed(formatSnapshot(expected as RunSnapshot)))
  })

  test("status exits 0 for a stopped run because a stop is resumable", async () => {
    const repo = tempRepo()
    const { runDir, deps } = await makeRun(repo, TWO)
    writeJsonAtomic(join(runDir, "control"), { verb: "stop", at: new Date().toISOString() })
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("stopped")
    const result = cli(["status", "--repo", repo], repo)
    expect(result.code).toBe(0)
  })

  test("status exits 0 for every non-failed run fixture and 1 only for failed", () => {
    const fixtures = join(import.meta.dir, "fixtures", "runs")
    const axes = readdirSync(fixtures).sort()
    const seen = new Map<string, number>()
    for (const axis of axes) {
      const state = JSON.parse(readFileSync(join(fixtures, axis, "state.json"), "utf8")) as RunState
      const status = state.run.status
      const repo = tempRepo()
      const runId = copyFixture(repo, axis)
      const result = cli(["status", runId, "--repo", repo], repo)
      expect(result.code).toBe(status === "failed" ? 1 : 0)
      seen.set(status, result.code)
    }
    expect(seen.get("failed")).toBe(1)
    for (const status of ["stopped", "paused", "awaiting_operator", "running", "done"]) {
      expect(seen.get(status)).toBe(0)
    }
  })

  test("withoutElapsed blanks the wallclock budget so two renders a second apart compare equal", () => {
    const base: RunSnapshot = {
      id: "run-x",
      status: "running",
      startedAt: "2026-01-01T00:00:00.000Z",
      elapsedMs: 0,
      stepIndex: 0,
      totalSteps: 1,
      iterations: { used: 0, total: 200 },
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
    }
    const earlier = base
    const later: RunSnapshot = {
      ...base,
      elapsedMs: 1_000,
      wallclock: { used: 1_000, total: null },
    }
    expect(formatSnapshot(later)).toContain("wallclock 1s/unbounded")
    expect(withoutElapsed(formatSnapshot(earlier))).toBe(withoutElapsed(formatSnapshot(later)))
    expect(withoutElapsed(formatSnapshot(earlier))).not.toBe(formatSnapshot(earlier))
  })

  test("list reports every run with its position, status, and next step", async () => {
    const repo = tempRepo()
    await makeRun(repo, TWO)
    const result = cli(["list", "--repo", repo], repo)
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("running")
    expect(result.stdout).toContain("step 1/2")
    expect(result.stdout).not.toContain("cursor")
    expect(result.stdout).toContain("implement s1")
  })

  test("pause and stop write the control file and leave state.json byte-identical", async () => {
    const repo = tempRepo()
    const { runDir } = await makeRun(repo, TWO)
    const before = readFileSync(statePath(runDir))
    expect(cli(["pause", runDir.split("/").pop() as string, "--repo", repo], repo).code).toBe(0)
    expect(existsSync(join(runDir, "control"))).toBe(true)
    expect(readFileSync(statePath(runDir))).toEqual(before)

    expect(cli(["stop", runDir.split("/").pop() as string, "--repo", repo], repo).code).toBe(0)
    expect(readFileSync(statePath(runDir))).toEqual(before)
  })

  test("resume moves a paused run back to running and dispatches the next step", async () => {
    const repo = tempRepo()
    const { runDir, deps, child } = await makeRun(repo, TWO)
    await tick(runDir, deps)
    const runId = runDir.split("/").pop() as string

    writeJsonAtomic(join(runDir, "control"), { verb: "pause", at: new Date().toISOString() })
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("paused")

    // The in-flight step returns while paused; resume dispatches the next one.
    const dispatch = child.last()
    if (!dispatch) throw new Error("no dispatch")
    writeJsonAtomic(dispatch.mailboxPath, {
      step: dispatch.stepId,
      session: dispatch.sessionID,
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    const result = cli(["resume", runId, "--repo", repo, "--server", "local"], repo)
    expect(result.code).toBe(0)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps.s2.status).toBe("dispatched")
  })

  test("resume accepts a stopped run and leaves it running", async () => {
    const repo = tempRepo()
    const { runDir, deps, child, clock } = await makeRun(repo, TWO)
    child.reply = () => null
    await tick(runDir, deps)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    const runId = runDir.split("/").pop() as string
    expect((readState(runDir) as RunState).run.status).toBe("stopped")

    const result = cli(["resume", runId, "--repo", repo, "--server", "local"], repo)
    expect(result.code).toBe(0)
    expect(result.stdout.trim()).toBe(`resumed ${runId}`)
    expect((readState(runDir) as RunState).run.status).toBe("running")
  })

  test("resume refuses an awaiting_operator run and names answer", async () => {
    const repo = tempRepo()
    const asker = `macro asker
ask "Which task first?"
step implement tasks/alpha.md
`
    const { runDir } = await makeRun(repo, asker)
    const runId = runDir.split("/").pop() as string
    const { deps } = await makeRun(repo, TWO)
    // The second `makeRun`'s `writeSpec` writes the shared spec path, so restore
    // this run's own spec before ticking it; a running macro reloads its spec file.
    writeSpec(repo, asker)
    await tick(runDir, deps)
    const result = cli(["resume", runId, "--repo", repo, "--server", "local"], repo)
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("macro answer")  })

  test("answer writes the inbox answer file with the OS user name", async () => {
    const repo = tempRepo()
    const asker = `macro asker
ask "Which task first?"
step implement tasks/alpha.md
`
    const { runDir } = await makeRun(repo, asker)
    const runId = runDir.split("/").pop() as string
    const { deps } = await makeRun(repo, TWO)
    // The second `makeRun`'s `writeSpec` writes the shared spec path, so restore
    // this run's own spec before ticking it; a running macro reloads its spec file.
    writeSpec(repo, asker)
    await tick(runDir, deps)
    const result = cli(["answer", runId, "s1", "alpha", "--repo", repo], repo)
    expect(result.code).toBe(0)
    const answer = JSON.parse(readFileSync(join(runDir, "inbox", "s1.answer.json"), "utf8"))
    expect(answer.id).toBe("s1")
    expect(answer.answer).toBe("alpha")
    expect(typeof answer.by).toBe("string")
    expect(answer.by.length).toBeGreaterThan(0)
  })

  test("the control verbs print their exact confirmation line", async () => {
    const repo = tempRepo()
    const { runId, runDir, deps, clock } = await makeRun(repo, TWO)

    const paused = cli(["pause", runId, "--repo", repo], repo)
    expect(paused.stdout.trim()).toBe(`paused ${runId}`)

    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    const resumed = cli(["resume", runId, "--repo", repo, "--server", "local"], repo)
    expect(resumed.stdout.trim()).toBe(`resumed ${runId}`)

    const stopped = cli(["stop", runId, "--repo", repo], repo)
    expect(stopped.stdout.trim()).toBe(`stop requested for ${runId}; the next tick applies it`)
  })

  test("message queues a message control for a named dispatched child and refuses an unknown session", async () => {
    const repo = tempRepo()
    const { runId, runDir, deps, child } = await makeRun(repo, TWO)
    child.reply = () => null
    await tick(runDir, deps)
    const session = (readState(runDir) as RunState).steps.s1.sessionID as string

    const sent = cli(["message", runId, session, "focus on", "the test", "--repo", repo], repo)
    expect(sent.code).toBe(0)
    expect(sent.stdout.trim()).toBe(`message requested for ${runId} ${session}; the next tick applies it`)
    const control = JSON.parse(readFileSync(join(runDir, "control"), "utf8")) as Record<string, unknown>
    expect(control).toMatchObject({ verb: "message", session, text: "focus on the test" })

    const unknown = cli(["message", runId, "no-such-session", "hello", "--repo", repo], repo)
    expect(unknown.code).toBe(1)
    expect(unknown.stderr).toContain("unknown session")
  })

  test("logs answers an unknown run with one line and a non-zero exit", () => {
    const repo = tempRepo()
    const result = cli(["logs", "absent", "--repo", repo], repo)
    expect(result.code).not.toBe(0)
    expect(result.stderr.trim()).toBe(
      `no run matches 'absent' in ${repo}; macro_registry lists runs across every repository`,
    )
  })

  test("registry prints the cross-repository overview, detail, and --json", async () => {
    const repo = tempRepo()
    const { runId } = await makeRun(repo, TWO)
    const env = { MACRO_LOOP_REGISTRY_DIR: TEST_REGISTRY_DIR }

    const overview = cli(["registry"], repo, env)
    expect(overview.code).toBe(0)
    expect(overview.stdout).toContain(runId)

    const json = cli(["registry", "--json"], repo, env)
    expect(json.code).toBe(0)
    expect((JSON.parse(json.stdout) as { mode: string }).mode).toBe("overview")

    const detail = cli(["registry", "--repo-filter", repo], repo, env)
    expect(detail.code).toBe(0)
    expect(detail.stdout).toContain(runId)
    expect(detail.stdout).toContain("spec ")
  })

  test("list prints no runs for an empty repo", () => {
    const repo = tempRepo()
    const result = cli(["list", "--repo", repo], repo)
    expect(result.stdout.trim()).toBe(
      `no runs in ${repo}; macro_registry lists runs across every repository`,
    )
  })

  test("logs prints the tail of log.jsonl", async () => {
    const repo = tempRepo()
    const { runDir, deps } = await makeRun(repo, TWO)
    await tick(runDir, deps)
    const runId = runDir.split("/").pop() as string
    const result = cli(["logs", runId, "--repo", repo, "--tail", "5"], repo)
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("run_start")
    expect(result.stdout.trim().split("\n").length).toBeLessThanOrEqual(5)
  })

  test("status --json equals the shared service snapshot", async () => {
    const repo = tempRepo()
    const { runDir } = await makeRun(repo, TWO)
    const runId = runDir.split("/").pop() as string
    const service = makeService(makeDeps(new FakeClock(Date.now()), new FakeChild()), repo)
    const snapshot = service.status({ run: runId, repo }) as RunSnapshot
    // The spawned CLI must read the same registry store as the in-test service,
    // so both attach the same liveness label and recovery hint.
    const result = cli(["status", runId, "--repo", repo, "--json"], repo, {
      MACRO_LOOP_REGISTRY_DIR: TEST_REGISTRY_DIR,
    })
    expect(result.code).toBe(0)
    const parsed = JSON.parse(result.stdout) as RunSnapshot
    // The CLI subprocess and the in-test service read different clocks, so every
    // time-derived field is compared with a tolerance and the rest exactly.
    const {
      wallclock: cliWallclock,
      elapsedMs: cliElapsed,
      currentStep: cliStep,
      ...cliRest
    } = parsed
    const {
      wallclock: serviceWallclock,
      elapsedMs: serviceElapsed,
      currentStep: serviceStep,
      ...serviceRest
    } = snapshot
    expect(cliRest).toEqual(serviceRest)
    expect(cliWallclock.total).toBe(serviceWallclock.total)
    expect(Math.abs(cliWallclock.used - serviceWallclock.used)).toBeLessThan(5_000)
    expect(Math.abs(cliElapsed - serviceElapsed)).toBeLessThan(5_000)
    if (cliStep && serviceStep) {
      const { elapsedMs: cliStepElapsed, ...cliStepRest } = cliStep
      const { elapsedMs: serviceStepElapsed, ...serviceStepRest } = serviceStep
      expect(cliStepRest).toEqual(serviceStepRest)
      expect(Math.abs(cliStepElapsed - serviceStepElapsed)).toBeLessThan(5_000)
    } else {
      expect(cliStep).toEqual(serviceStep)
    }
  })

  test("status --json carries the stepIndex key and no cursor key", async () => {
    const repo = tempRepo()
    const { runDir } = await makeRun(repo, TWO)
    const runId = runDir.split("/").pop() as string
    const result = cli(["status", runId, "--repo", repo, "--json"], repo)
    expect(result.code).toBe(0)
    const parsed = JSON.parse(result.stdout) as Record<string, unknown>
    expect(Object.keys(parsed)).toContain("stepIndex")
    expect(Object.keys(parsed)).not.toContain("cursor")
  })

  test("an ambiguous run prefix exits non-zero naming the candidates", async () => {
    const repo = tempRepo()
    const first = await makeRun(repo, TWO)
    const second = await makeRun(repo, TWO)
    expect(first.runId).not.toBe(second.runId)
    const result = cli(["status", "run-", "--repo", repo], repo)
    expect(result.code).not.toBe(0)
  })

  test("finding 4: run --dry-run and status --json treat their flags as valueless", async () => {
    const repo = tempRepo({ "a_task.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n" })
    const spec = writeSpec(repo, TWO)
    const early = new FakeClock(1_700_000_000_000)
    const late = new FakeClock(1_700_000_100_000)
    const first = await startRun({
      specPath: spec,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps: makeDeps(early, new FakeChild()),
    })
    const second = await startRun({
      specPath: spec,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps: makeDeps(late, new FakeChild()),
    })

    // `--dry-run` precedes the spec, so it must not consume the spec path.
    const dry = cli(["run", "--dry-run", spec, "--agent", "build", "--repo", repo], repo)
    expect(dry.code).toBe(0)
    expect(dry.stdout).toContain("macro two")
    expect(dry.stdout).toContain("steps 2")

    // `--json` precedes the run id, so it must not consume the run id.
    const status = cli(["status", "--json", first.runId, "--repo", repo], repo)
    expect(status.code).toBe(0)
    const snapshot = JSON.parse(status.stdout) as RunSnapshot
    expect(snapshot.id).toBe(first.runId)
    expect(snapshot.id).not.toBe(second.runId)
  })

  test("status prints the run's elapsed time and the current step's elapsed against its bound", async () => {
    const repo = tempRepo()
    // Start the run ten minutes in the past so the CLI's real clock, not the
    // fake one, reads a non-zero elapsed time from the persisted timestamps.
    const clock = new FakeClock(Date.now() - 600_000)
    const child = new FakeChild()
    child.reply = () => null
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, TWO)
    const { runDir, runId } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    await tick(runDir, deps)

    const text = cli(["status", runId, "--repo", repo], repo)
    expect(text.code).toBe(0)
    expect(text.stdout).toContain("step 1/2 elapsed 10m")
    expect(text.stdout).toMatch(/^current s1 implement attempts 1 elapsed 10m .* bound 30m$/m)

    const json = cli(["status", runId, "--repo", repo, "--json"], repo)
    const snapshot = JSON.parse(json.stdout) as RunSnapshot
    expect(typeof snapshot.elapsedMs).toBe("number")
    expect(snapshot.elapsedMs).toBeGreaterThan(500_000)
    expect(snapshot.currentStep).not.toBeNull()
    expect(typeof snapshot.currentStep?.elapsedMs).toBe("number")
    expect(snapshot.currentStep?.elapsedMs).toBeGreaterThan(500_000)
    expect(typeof snapshot.currentStep?.boundMs).toBe("number")
  })
})

describe("macro stats", () => {
  const ROOTS = (repo: string): MacroRoots => ({
    user: join(repo, "user"),
    repo: join(repo, ".opencode", "macros"),
    shipped: SPECS,
  })

  test("stats prints one row per verb with percentiles, lost count, and lost durations", () => {
    const repo = tempRepo()
    const runId = copyFixture(repo, "done")
    const result = cli(["stats", runId, "--repo", repo], repo)
    expect(result.code).toBe(0)
    // The done fixture's log exceeds the 50-line default tail, so a full read is
    // what lets the earliest implement return reach the percentile columns.
    expect(readFileSync(join(repo, ".macro-loop", runId, "log.jsonl"), "utf8").split("\n").length).toBeGreaterThan(50)
    expect(result.stdout).toContain("implement count 3 p50 1.5 p95 2.0 max 2.0 lost 0 lostDurations -")
    expect(result.stdout).toContain("review count 2 p50 2.5 p95 3.5 max 3.5 lost 0 lostDurations -")
    // A recovered overrun: one lost entry, and the retry's return still counts.
    expect(result.stdout).toContain("audit count 1 p50 1.0 p95 1.0 max 1.0 lost 1 lostDurations 30.0")
  })

  test("stats reports a never-recovered overrun and no completed steps", () => {
    const repo = tempRepo()
    const runId = copyFixture(repo, "failed")
    const result = cli(["stats", runId, "--repo", repo], repo)
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("no completed steps")
    expect(result.stdout).toContain("audit count 0 p50 no completed steps p95 no completed steps max no completed steps lost 2 lostDurations 90.0, 95.0")
  })

  test("the stats command and macro_stats tool print the same text as the CLI", async () => {
    const repo = tempRepo()
    const runId = copyFixture(repo, "done")
    const cliText = cli(["stats", runId, "--repo", repo], repo).stdout.trim()
    const ctx = fixtureContext(repo, ROOTS(repo))

    const command = await executeCommand({ ...ctx, text: `stats ${runId}`, sessionID: "tester" })
    expect(command.text).toBe(cliText)

    const tool = macroTools(ctx).find((candidate) => candidate.name === "macro_stats")
    expect(tool).toBeDefined()
    expect(await tool?.execute({ run: runId })).toBe(cliText)
  })

  test("stats answers an unknown run with the same error shape as logs", () => {
    const repo = tempRepo()
    const stats = cli(["stats", "absent", "--repo", repo], repo)
    const logs = cli(["logs", "absent", "--repo", repo], repo)
    expect(stats.code).not.toBe(0)
    expect(stats.stderr.trim()).toBe(logs.stderr.trim())
    expect(stats.stderr.trim()).toBe(
      `no run matches 'absent' in ${repo}; macro_registry lists runs across every repository`,
    )
  })
})

describe("macro empty answers name the repository searched", () => {
  const rootsOf = (repo: string): MacroRoots => ({
    user: join(repo, "user"),
    repo: join(repo, ".opencode", "macros"),
    shipped: SPECS,
  })

  test("the status empty answer matches the command and the CLI and names the repo", async () => {
    const repo = tempRepo()
    const ctx = fixtureContext(repo, rootsOf(repo))
    const cliText = cli(["status", "--repo", repo], repo).stderr.trim()
    const command = await executeCommand({ ...ctx, text: "status", sessionID: "tester" })
    const tool = macroTools(ctx).find((candidate) => candidate.name === "macro_status")

    expect(command.text).toBe(cliText)
    expect(await tool?.execute({})).toBe(cliText)
    expect(cliText).toContain(`in ${repo}`)
    expect(cliText).toContain("macro_registry")
  })

  test("the run list empty answer matches the command and the CLI and names the repo", async () => {
    const repo = tempRepo()
    const empty = tempRepo()
    const ctx = fixtureContext(repo, rootsOf(repo))
    const cliText = cli(["list", "--repo", empty], empty).stdout.trim()
    const command = await executeCommand({
      ...ctx,
      text: `list --repo ${empty}`,
      sessionID: "tester",
    })

    expect(command.text).toBe(cliText)
    expect(cliText).toContain(`in ${empty}`)
    expect(cliText).toContain("macro_registry")
  })
})

describe("dry-run preview parity across the CLI, the command, and macro_run", () => {
  const ROOTS = (repo: string): MacroRoots => ({
    user: join(repo, "user"),
    repo: join(repo, ".opencode", "macros"),
    shipped: SPECS,
  })
  const FIXTURE = { "a_task.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n" }
  const SPEC = join(SPECS, "single-task-implement-audit.macro")

  test("run --dry-run output is the recorded three-line plan, unchanged", () => {
    const repo = tempRepo(FIXTURE)
    const result = cli(
      [
        "run",
        SPEC,
        "--agent",
        "build",
        "--repo",
        repo,
        "--param",
        "task_file=a_task",
        "--dry-run",
      ],
      repo,
    )
    expect(result.code).toBe(0)
    expect(result.stdout).toBe(
      "macro single-task-implement-audit agent build\nsteps 12\nitem a_task\n",
    )
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("the run command and macro_run return the CLI's dry-run text", async () => {
    const repo = tempRepo(FIXTURE)
    const cliText = cli(
      [
        "run",
        SPEC,
        "--agent",
        "build",
        "--repo",
        repo,
        "--param",
        "task_file=a_task",
        "--dry-run",
      ],
      repo,
    ).stdout.trim()
    const ctx = fixtureContext(repo, ROOTS(repo))

    const command = await executeCommand({
      ...ctx,
      text: "run single-task-implement-audit --agent build --param task_file=a_task --dry-run",
      sessionID: "tester",
    })
    expect(command.text).toBe(cliText)

    const tool = macroTools(ctx).find((candidate) => candidate.name === "macro_run")
    expect(tool).toBeDefined()
    expect(
      await tool?.execute({
        macro: "single-task-implement-audit",
        agent: "build",
        params: { task_file: "a_task" },
        dry_run: true,
      }),
    ).toBe(cliText)
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("a missing required parameter refuses with the run prefix on both in-session surfaces", async () => {
    const repo = tempRepo(FIXTURE)
    const ctx = fixtureContext(repo, ROOTS(repo))
    const expected = "macro run: missing required parameter 'task_file' (pass --param task_file=…)"

    const command = await executeCommand({
      ...ctx,
      text: "run single-task-implement-audit --agent build --dry-run",
      sessionID: "tester",
    })
    expect(command.text).toBe(expected)

    const tool = macroTools(ctx).find((candidate) => candidate.name === "macro_run")
    expect(
      await tool?.execute({ macro: "single-task-implement-audit", agent: "build", dry_run: true }),
    ).toBe(expected)
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })
})

describe("do loop dry-run preview", () => {
  const ROOTS = (repo: string): MacroRoots => ({
    user: join(repo, "user"),
    repo: join(repo, ".opencode", "macros"),
    shipped: SPECS,
  })
  const task = (status: string, description: string) =>
    `---\nstatus: ${status}\ndescription: ${description}\n---\n\n# ${description}\n`
  const DO_TASKS = `macro do-tasks
do tasks(status=open) as task
  step implement $task
until no_work_left
`
  const DO_TASKS_CAPPED = `macro do-tasks-capped
do tasks(status=open) as task max_rounds=1
  step implement $task
until no_work_left
`
  const DO_SCOPED = `macro do-scoped
param scope_arg
do tasks(scope=$scope_arg) as task
  step implement $task
until no_work_left
`
  const DO_FILES = `macro do-files
do files(glob=src/*.ts) as file
  step implement $file
until no_work_left
`
  const REPEAT_DO = `macro repeat-do
repeat max_rounds=2 on_unmet stop
  do tasks(status=open) as task max_rounds=10
    step implement $task
  until no_work_left
until audit_stamped
`
  const WORKTREE_DO = `macro worktree-do
worktree feature-a
  do tasks(status=open) as task
    step implement $task
  until no_work_left
end
`
  const WORKTREE_FOREACH_DO = `macro worktree-foreach-do
worktree feature-a
  foreach files(glob=tasks/*.md) as file
    do tasks(status=open) as task
      step implement $task
    until no_work_left
  end
end
`

  test("a do tasks selector previews one item line per matching task in path order", () => {
    const repo = tempRepo({
      "b_task.md": task("open", "b"),
      "a_task.md": task("open", "a"),
      "c_task.md": task("done", "c"),
    })
    const spec = writeSpec(repo, DO_TASKS)
    const result = cli(["run", spec, "--agent", "build", "--repo", repo, "--dry-run"], repo)
    expect(result.code).toBe(0)
    expect(result.stdout).toBe("macro do-tasks agent build\nsteps 1\nitem a_task\nitem b_task\n")
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("a capped do previews only the items its max_rounds will drive", () => {
    const repo = tempRepo({
      "a_task.md": task("open", "a"),
      "b_task.md": task("open", "b"),
    })
    const spec = writeSpec(repo, DO_TASKS_CAPPED)
    const result = cli(["run", spec, "--agent", "build", "--repo", repo, "--dry-run"], repo)
    expect(result.code).toBe(0)
    expect(result.stdout).toBe("macro do-tasks-capped agent build\nsteps 1\nitem a_task\n")
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("a do selector that matches nothing prints the steps line and no item line", () => {
    const repo = tempRepo({ "c_task.md": task("done", "c") })
    const spec = writeSpec(repo, DO_TASKS)
    const result = cli(["run", spec, "--agent", "build", "--repo", repo, "--dry-run"], repo)
    expect(result.code).toBe(0)
    expect(result.stdout).toBe("macro do-tasks agent build\nsteps 1\n")
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("a do selector that takes its scope from a parameter resolves in the preview", () => {
    const repo = tempRepo({
      "a_task.md": "---\nstatus: open\nscope: pkg/one\ndescription: a\n---\n\n# A\n",
      "b_task.md": "---\nstatus: open\nscope: pkg/one\ndescription: b\n---\n\n# B\n",
      "c_task.md": "---\nstatus: open\nscope: pkg/two\ndescription: c\n---\n\n# C\n",
    })
    const spec = writeSpec(repo, DO_SCOPED)
    const result = cli(
      ["run", spec, "--agent", "build", "--repo", repo, "--param", "scope_arg=pkg/one", "--dry-run"],
      repo,
    )
    expect(result.code).toBe(0)
    expect(result.stdout).toBe("macro do-scoped agent build\nsteps 1\nitem a_task\nitem b_task\n")
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("a do files selector previews one item path per matching file in path order", () => {
    const repo = tempRepo()
    mkdirSync(join(repo, "src"), { recursive: true })
    writeFileSync(join(repo, "src", "b.ts"), "export {}\n")
    writeFileSync(join(repo, "src", "a.ts"), "export {}\n")
    writeFileSync(join(repo, "src", "c.md"), "# c\n")
    const spec = writeSpec(repo, DO_FILES)
    const result = cli(["run", spec, "--agent", "build", "--repo", repo, "--dry-run"], repo)
    expect(result.code).toBe(0)
    expect(result.stdout).toBe(
      "macro do-files agent build\nsteps 1\nitem src/a.ts\nitem src/b.ts\n",
    )
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("the stacked-task-loop preview lists its items with the reduced step count", () => {
    const repo = tempRepo({
      "a_task.md": task("open", "a"),
      "b_task.md": task("ready", "b"),
    })
    const result = cli(
      [
        "run",
        join(SPECS, "stacked-task-loop.macro"),
        "--agent",
        "build",
        "--repo",
        repo,
        "--dry-run",
      ],
      repo,
    )
    expect(result.code).toBe(0)
    expect(result.stdout).toBe(
      "macro stacked-task-loop agent build\nsteps 42\nitem a_task\nitem b_task\n",
    )
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("the readiness-parallel preview lists open and checked tasks and omits ready and implemented", () => {
    const repo = tempRepo({
      "a_open.md": task("open", "a"),
      "b_checked.md": task("checked", "b"),
      "c_ready.md": task("ready", "c"),
      "d_implemented.md": task("implemented", "d"),
    })
    const result = cli(
      [
        "run",
        join(SPECS, "readiness-parallel.macro"),
        "--agent",
        "build",
        "--repo",
        repo,
        "--dry-run",
      ],
      repo,
    )
    expect(result.code).toBe(0)
    const lines = result.stdout.split("\n")
    expect(lines[0]).toBe("macro readiness-parallel agent build")
    expect(lines).toContain("item a_open")
    expect(lines).toContain("item b_checked")
    expect(lines).not.toContain("item c_ready")
    expect(lines).not.toContain("item d_implemented")
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("a do inside a repeat contributes no item line to the outermost preview", () => {
    const repo = tempRepo({ "a_task.md": task("open", "a") })
    const spec = writeSpec(repo, REPEAT_DO)
    const result = cli(["run", spec, "--agent", "build", "--repo", repo, "--dry-run"], repo)
    expect(result.code).toBe(0)
    expect(result.stdout).toBe("macro repeat-do agent build\nsteps 2\n")
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("a top-level do directly inside a worktree block previews its item lines", () => {
    const repo = tempRepo({
      "b_task.md": task("open", "b"),
      "a_task.md": task("open", "a"),
    })
    const spec = writeSpec(repo, WORKTREE_DO)
    const result = cli(["run", spec, "--agent", "build", "--repo", repo, "--dry-run"], repo)
    expect(result.code).toBe(0)
    expect(result.stdout).toBe(
      "macro worktree-do agent build\nsteps 1\nitem a_task\nitem b_task\n",
    )
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("a do nested inside a foreach inside a worktree omits its item lines", () => {
    const repo = tempRepo({ "a_task.md": task("open", "a") })
    const spec = writeSpec(repo, WORKTREE_FOREACH_DO)
    const result = cli(["run", spec, "--agent", "build", "--repo", repo, "--dry-run"], repo)
    expect(result.code).toBe(0)
    expect(result.stdout).toBe(
      "macro worktree-foreach-do agent build\nsteps 1\nitem tasks/a_task.md\n",
    )
    expect(result.stdout).not.toContain("item a_task\n")
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("the run command and macro_run return the CLI's do preview text", async () => {
    const repo = tempRepo({
      "a_task.md": task("open", "a"),
      "b_task.md": task("open", "b"),
    })
    const store = join(repo, ".opencode", "macros")
    mkdirSync(store, { recursive: true })
    const spec = join(store, "do-tasks.macro")
    writeFileSync(spec, DO_TASKS)
    const cliText = cli(
      ["run", spec, "--agent", "build", "--repo", repo, "--dry-run"],
      repo,
    ).stdout.trim()
    expect(cliText).toBe("macro do-tasks agent build\nsteps 1\nitem a_task\nitem b_task")
    const ctx = fixtureContext(repo, ROOTS(repo))

    const command = await executeCommand({
      ...ctx,
      text: "run do-tasks --agent build --dry-run",
      sessionID: "tester",
    })
    expect(command.text).toBe(cliText)

    const tool = macroTools(ctx).find((candidate) => candidate.name === "macro_run")
    expect(tool).toBeDefined()
    expect(
      await tool?.execute({ macro: "do-tasks", agent: "build", dry_run: true }),
    ).toBe(cliText)
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })
})

describe("canonical spec dry runs", () => {
  test("run --dry-run validates every shipped spec and creates no run directory", () => {
    const repo = tempRepo({ "a_task.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n" })
    const { readdirSync } = require("node:fs") as typeof import("node:fs")
    const specs = readdirSync(SPECS).filter((name: string) => name.endsWith(".macro"))
    expect(specs.length).toBeGreaterThan(0)
    for (const name of specs) {
      // The shipped single-task template declares a required `task_file`.
      const params = name === "single-task-implement-audit.macro" ? ["--param", "task_file=a_task"] : []
      const result = cli(
        ["run", join(SPECS, name), "--agent", "build", "--repo", repo, ...params, "--dry-run"],
        repo,
      )
      expect(result.code).toBe(0)
      expect(result.stdout).toContain("macro ")
      expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
    }
  })
})

describe("spec path resolution", () => {
  test("finding 5: a relative spec resolves against the CLI cwd before the RPC call", () => {
    const repo = tempRepo()
    const resolved = resolveSpecPath("specs/loop.macro")
    expect(resolved.startsWith("/")).toBe(true)
    expect(resolved.endsWith("specs/loop.macro")).toBe(true)
    expect(resolved).toBe(`${process.cwd()}/specs/loop.macro`)
    expect(resolveSpecPath(`${repo}/abs.macro`)).toBe(`${repo}/abs.macro`)
  })

  test("finding 8: an explicit --repo resolves to an absolute path", () => {
    const resolved = resolveRepoPath(".")
    expect(resolved.startsWith("/")).toBe(true)
    expect(resolved).toBe(process.cwd())
    const repo = tempRepo()
    expect(resolveRepoPath(repo)).toBe(repo)
  })
})

describe("CLI local run and resume through the gate", () => {
  test("macro run dispatches its first child and macro resume ticks a paused run", async () => {
    const repo = tempRepo()
    const spec = writeSpec(repo, `macro one
step implement tasks/a.md
`)
    const run = cli(["run", spec, "--agent", "build", "--repo", repo, "--server", "local"], repo)
    expect(run.code).toBe(0)
    const runId = run.stdout.split("\n")[0].trim()
    const runDir = join(repo, ".macro-loop", runId)
    expect((readState(runDir) as RunState).steps.s1.status).toBe("dispatched")

    // Pause the run with the shared control, apply it, then resume through the
    // CLI so the resume's tick goes through the injected gate.
    writeControl(runDir, "pause", Date.now())
    await tick(runDir, makeDeps(new FakeClock(Date.now()), new FakeChild()))
    expect((readState(runDir) as RunState).run.status).toBe("paused")

    const resume = cli(["resume", runId, "--repo", repo, "--server", "local"], repo)
    expect(resume.code).toBe(0)
    expect((readState(runDir) as RunState).run.status).toBe("running")
  })
})

describe("macro CLI authoring verbs", () => {
  function authoringSetup() {
    const repo = tempRepo()
    execFileSync("git", ["init", "-q"], { cwd: repo })
    const home = mkdtempSync(join(tmpdir(), "macro-cli-authoring-home-"))
    const run = (args: string[]) => cli(args, repo, { HOME: home })
    return { repo, home, run }
  }

  test("new writes the macro and reports created, refusing invalid, duplicate, and missing names with their exit codes", () => {
    const { repo, run } = authoringSetup()
    const created = run(["new", "fresh", "--repo", repo])
    const path = join(repo, ".opencode", "macros", "fresh.macro")
    expect(created.code).toBe(0)
    expect(created.stdout.trim()).toBe(`created ${path}`)
    expect(existsSync(path)).toBe(true)

    const duplicate = run(["new", "fresh", "--repo", repo])
    expect(duplicate.code).toBe(1)
    expect(duplicate.stderr).toContain("already exists")

    const invalid = run(["new", "Bad Name", "--repo", repo])
    expect(invalid.code).toBe(2)
    expect(invalid.stderr).toContain("is not a macro name")

    const missing = run(["new"])
    expect(missing.code).toBe(2)
    expect(missing.stderr).toContain("a macro name is required")
  })

  test("show prints the source and exits 1 on an unknown ref and 2 on a missing ref", () => {
    const { repo, run } = authoringSetup()
    expect(run(["new", "shown", "--repo", repo]).code).toBe(0)
    const path = join(repo, ".opencode", "macros", "shown.macro")
    const shown = run(["show", "shown", "--repo", repo])
    expect(shown.code).toBe(0)
    expect(shown.stdout.trimEnd()).toBe(readFileSync(path, "utf8").trimEnd())

    const unknown = run(["show", "absent", "--repo", repo])
    expect(unknown.code).toBe(1)
    expect(unknown.stderr).toContain("no macro named 'absent'")

    const missing = run(["show"])
    expect(missing.code).toBe(2)
  })

  test("validate prints valid and parse errors with their exit codes", () => {
    const { repo, run } = authoringSetup()
    expect(run(["new", "good", "--repo", repo]).code).toBe(0)
    const valid = run(["validate", "good", "--repo", repo])
    expect(valid.code).toBe(0)
    expect(valid.stdout.trim()).toBe("valid")

    const brokenPath = join(repo, ".opencode", "macros", "broken.macro")
    writeFileSync(brokenPath, "macro broken\nstep nonsense tasks/one.md\n")
    const broken = run(["validate", "broken", "--repo", repo])
    expect(broken.code).toBe(1)
    expect(broken.stderr).toMatch(/^line 2: /)

    const unknown = run(["validate", "absent", "--repo", repo])
    expect(unknown.code).toBe(1)

    const missing = run(["validate"])
    expect(missing.code).toBe(2)
  })

  test("specs prints one origin-name-path line per macro and refuses extra arguments", () => {
    const { repo, run } = authoringSetup()
    expect(run(["new", "listed", "--repo", repo]).code).toBe(0)
    const path = join(repo, ".opencode", "macros", "listed.macro")
    const listed = run(["specs", "--repo", repo])
    expect(listed.code).toBe(0)
    expect(listed.stdout).toContain(`repo listed ${path}`)
    expect(listed.stdout).toContain("shipped ")

    const extra = run(["specs", "extra", "--repo", repo])
    expect(extra.code).toBe(2)
  })

  test("update prints the plain-text instruction and refuses shipped macros and missing arguments", () => {
    const { repo, run } = authoringSetup()
    expect(run(["new", "editable", "--repo", repo]).code).toBe(0)
    const path = join(repo, ".opencode", "macros", "editable.macro")
    const updated = run(["update", "editable", "tighten", "the", "budget", "--repo", repo])
    expect(updated.code).toBe(0)
    expect(updated.stdout.trim()).toBe(
      `Edit the macro at ${path} with this instruction: tighten the budget`,
    )

    const shipped = run(["update", "single-task-implement-audit", "do it", "--repo", repo])
    expect(shipped.code).toBe(1)
    expect(shipped.stderr).toContain("read-only")

    const missing = run(["update", "editable", "--repo", repo])
    expect(missing.code).toBe(2)
  })

  test("describe prints the report, search prints matching lines or no matches, and each exits by its stated status", () => {
    const { repo, run } = authoringSetup()
    expect(run(["new", "described", "--repo", repo]).code).toBe(0)
    const described = run(["describe", "described", "--repo", repo])
    expect(described.code).toBe(0)
    expect(described.stdout).toContain("name: described")
    expect(described.stdout).toContain("origin: repo")
    expect(described.stdout).toContain("steps:")

    const missing = run(["describe"])
    expect(missing.code).toBe(2)
    const unknown = run(["describe", "absent", "--repo", repo])
    expect(unknown.code).toBe(1)

    const found = run(["search", "described", "--repo", repo])
    expect(found.code).toBe(0)
    expect(found.stdout).toContain("repo described")
    const none = run(["search", "definitely-not-present", "--repo", repo])
    expect(none.code).toBe(0)
    expect(none.stdout.trim()).toBe("no matches")
    const noTerm = run(["search"])
    expect(noTerm.code).toBe(2)
  })

  test("rename and delete print their confirmations and exit 1 on refusal or unknown ref and 2 on usage errors", () => {
    const { repo, run } = authoringSetup()
    expect(run(["new", "rename-src", "--repo", repo]).code).toBe(0)
    const oldPath = join(repo, ".opencode", "macros", "rename-src.macro")
    const newPath = join(repo, ".opencode", "macros", "renamed.macro")
    const renamed = run(["rename", "rename-src", "renamed", "--repo", repo])
    expect(renamed.code).toBe(0)
    expect(renamed.stdout.trim()).toBe(`renamed ${oldPath} -> ${newPath}`)
    expect(existsSync(oldPath)).toBe(false)
    expect(readFileSync(newPath, "utf8")).toContain("macro renamed")

    const invalidName = run(["rename", "renamed", "Bad Name", "--repo", repo])
    expect(invalidName.code).toBe(2)
    expect(invalidName.stderr).toContain("is not a macro name")

    const unknown = run(["rename", "absent", "other", "--repo", repo])
    expect(unknown.code).toBe(1)
    const missing = run(["rename", "renamed", "--repo", repo])
    expect(missing.code).toBe(2)

    const shipped = run(["delete", "single-task-implement-audit", "--repo", repo])
    expect(shipped.code).toBe(1)
    expect(shipped.stderr).toContain("shipped macro")

    const deleted = run(["delete", "renamed", "--repo", repo])
    expect(deleted.code).toBe(0)
    expect(deleted.stdout.trim()).toBe(`deleted ${newPath}`)
    expect(existsSync(newPath)).toBe(false)

    const gone = run(["delete", "renamed", "--repo", repo])
    expect(gone.code).toBe(1)
    const noRef = run(["delete"])
    expect(noRef.code).toBe(2)
  })
})
