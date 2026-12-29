import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { MacroRoots } from "../src/macros.js"
import { startRun } from "../src/run.js"
import type { MacroService } from "../src/service.js"
import { readState, writeState } from "../src/state.js"
import { macroTools, type MacroToolContext } from "../src/tool.js"
import { FakeChild, FakeClock, makeDeps, tempRepo } from "./fake.js"

// Spawned CLI startup can pass Bun's five-second default while the full suite runs.
setDefaultTimeout(30_000)

const BIN = join(import.meta.dir, "..", "bin", "macro.ts")
const SHIPPED = join(import.meta.dir, "..", "specs")

const CANDIDATE_OK = `macro alpha
step implement tasks/alpha.md
step audit tasks/other.md
`

const CANDIDATE_VIOLATES = `macro alpha
step implement tasks/rewritten.md
step audit tasks/alpha.md
`

function fixture() {
  const repo = tempRepo()
  const storeRoot = mkdtempSync(join(tmpdir(), "macro-preflight-stores-"))
  const roots: MacroRoots = {
    user: join(storeRoot, "user"),
    repo: join(repo, ".opencode", "macros"),
    shipped: SHIPPED,
  }
  mkdirSync(roots.user, { recursive: true })
  mkdirSync(roots.repo, { recursive: true })
  return { repo, roots }
}

function writeMacro(path: string, source: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, source)
  return path
}

async function activeRun(repo: string, specPath: string) {
  const clock = new FakeClock()
  const child = new FakeChild()
  const deps = makeDeps(clock, child)
  const started = await startRun({
    specPath,
    repo,
    agent: "build",
    originSessionID: "origin-1",
    deps,
  })
  const state = readState(started.runDir)
  if (state === null) throw new Error("run state unreadable")
  const first = state.instances[0]
  state.steps[first.id].status = "done"
  writeState(started.runDir, state)
  return { ...started, state, first }
}

function toolContext(roots: MacroRoots, repo: string): MacroToolContext {
  return {
    service: {} as MacroService,
    roots,
    baseDir: repo,
    repo,
    repoIsGit: false,
    by: "tester",
    findReturnTarget: () => null,
    now: () => 1_700_000_000_000,
  }
}

function toolNamed(roots: MacroRoots, repo: string, name: string) {
  const found = macroTools(toolContext(roots, repo)).find((tool) => tool.name === name)
  if (found === undefined) throw new Error(`no tool ${name}`)
  return found
}

function cli(args: string[], cwd: string) {
  const home = mkdtempSync(join(tmpdir(), "macro-preflight-home-"))
  const result = Bun.spawnSync(["bun", BIN, ...args], {
    cwd,
    env: { ...process.env, HOME: home },
    stdout: "pipe",
    stderr: "pipe",
  })
  return {
    code: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }
}

describe("validate preflights a hot-swap against active runs", () => {
  test("the CLI refuses a frozen rewrite with one line per violating step naming id and verb", async () => {
    const f = fixture()
    const macroPath = join(f.roots.repo, "alpha.macro")
    writeMacro(macroPath, CANDIDATE_OK)
    const run = await activeRun(f.repo, macroPath)
    writeMacro(macroPath, CANDIDATE_VIOLATES)

    const result = cli(["validate", "alpha", "--repo", f.repo], f.repo)
    expect(result.code).not.toBe(0)
    const line = `frozen step ${run.first.id} ${run.first.verb}`
    expect(result.stderr.split("\n").filter((entry) => entry.length > 0)).toEqual([line])
    expect(result.stderr).not.toMatch(/line \d+:/)
    expect(result.stdout).not.toContain("valid")
  })

  test("the CLI exits zero with valid when the hot-swap leaves frozen work intact", async () => {
    const f = fixture()
    const macroPath = join(f.roots.repo, "alpha.macro")
    writeMacro(macroPath, CANDIDATE_OK)
    await activeRun(f.repo, macroPath)
    writeMacro(macroPath, `macro alpha
step implement tasks/alpha.md
step audit tasks/changed-pending.md
`)

    const result = cli(["validate", "alpha", "--repo", f.repo], f.repo)
    expect(result.code).toBe(0)
    expect(result.stdout.trim()).toBe("valid")
  })

  test("the CLI --run names one run and exits zero when no active run uses the macro", async () => {
    const f = fixture()
    const macroPath = join(f.roots.repo, "alpha.macro")
    writeMacro(macroPath, CANDIDATE_OK)
    const run = await activeRun(f.repo, macroPath)
    writeMacro(macroPath, CANDIDATE_VIOLATES)

    const named = cli(["validate", "alpha", "--repo", f.repo, "--run", run.runId], f.repo)
    expect(named.code).not.toBe(0)
    expect(named.stderr).toContain(`frozen step ${run.first.id} ${run.first.verb}`)

    const unknown = cli(["validate", "alpha", "--repo", f.repo, "--run", "absent"], f.repo)
    expect(unknown.code).toBe(1)
    expect(unknown.stderr).toContain("no run matches")

    // A macro no active run uses is valid even when another run is active.
    writeMacro(join(f.roots.repo, "unused.macro"), CANDIDATE_OK)
    const unused = cli(["validate", "unused", "--repo", f.repo], f.repo)
    expect(unused.code).toBe(0)
    expect(unused.stdout.trim()).toBe("valid")
  })

  test("macro_validate routes through the same preflight handler, including its optional run input", async () => {
    const f = fixture()
    const macroPath = join(f.roots.repo, "alpha.macro")
    writeMacro(macroPath, CANDIDATE_OK)
    const run = await activeRun(f.repo, macroPath)
    const tool = toolNamed(f.roots, f.repo, "macro_validate")

    expect(await tool.execute({ macro: "alpha" })).toBe("valid")
    expect(await tool.execute({ macro: "alpha", run: run.runId })).toBe("valid")

    writeMacro(macroPath, CANDIDATE_VIOLATES)
    const expected = `frozen step ${run.first.id} ${run.first.verb}`
    expect(await tool.execute({ macro: "alpha" })).toBe(expected)
    expect(await tool.execute({ macro: "alpha", run: run.runId })).toBe(expected)
  })
})
