import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { createService } from "../src/service.js"
import { rpcHandlers } from "../src/rpc.js"
import { dryRun, startRun } from "../src/run.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo } from "./fake.js"

// These tests launch the CLI as a subprocess, and its startup alone can pass
// Bun's five-second default while the machine is busy.
setDefaultTimeout(30_000)

const NOW = 1_700_000_000_000

const SOURCE = `macro scoped
step implement tasks/alpha.md
`

function git(repo: string, args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim()
}

/** A temp repository under git with one task file. */
function gitRepo(): string {
  const repo = tempRepo({ "alpha.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n" })
  git(repo, ["init", "-q"])
  git(repo, ["-c", "user.email=t@example.com", "-c", "user.name=t", "add", "."])
  git(repo, ["-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qm", "init"])
  return repo
}

/** A plain temp directory with one task file and no git. */
function plainRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "macro-loop-plain-"))
  mkdirSync(join(repo, "tasks"), { recursive: true })
  writeFileSync(join(repo, "tasks", "alpha.md"), "---\nstatus: open\ndescription: a\n---\n\n# A\n")
  return repo
}

/** Write a repo-store macro and return its path. */
function repoMacro(repo: string, name = "scoped"): string {
  const dir = join(repo, ".opencode", "macros")
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${name}.macro`)
  writeFileSync(path, SOURCE.replace("scoped", name))
  return path
}

/** Write a macro outside every store and return its path. */
function looseMacro(source = SOURCE): string {
  const dir = mkdtempSync(join(tmpdir(), "macro-loop-loose-"))
  const path = join(dir, "loose.macro")
  writeFileSync(path, source)
  return path
}

async function start(
  specPath: string,
  repo: string,
  runId = "run-scope-1",
  params?: Record<string, string>,
) {
  const clock = new FakeClock(NOW)
  const deps = makeDeps(clock, new FakeChild())
  return startRun({
    specPath,
    repo,
    agent: "build",
    originSessionID: null,
    deps,
    runId,
    ...(params !== undefined ? { params } : {}),
  })
}

describe("run scope from storage location", () => {
  test("a repo macro runs against its own repository", async () => {
    const repo = gitRepo()
    const spec = repoMacro(repo)
    const started = await start(spec, repo)
    expect(started.runId).toBe("run-scope-1")
    expect(existsSync(join(repo, ".macro-loop", "run-scope-1"))).toBe(true)
  })

  test("a repo macro refuses another repository and creates no run directory", async () => {
    const owner = gitRepo()
    const other = gitRepo()
    const spec = repoMacro(owner)
    const promise = start(spec, other)
    await expect(promise).rejects.toThrow(/macro 'scoped'/)
    await expect(promise).rejects.toThrow(spec)
    await expect(promise).rejects.toThrow(owner)
    await expect(promise).rejects.toThrow(other)
    expect(existsSync(join(other, ".macro-loop"))).toBe(false)
    expect(existsSync(join(owner, ".macro-loop"))).toBe(false)
  })

  test("a worktree of the owning repository is accepted", async () => {
    const owner = gitRepo()
    const worktree = join(mkdtempSync(join(tmpdir(), "macro-loop-wt-")), "wt")
    git(owner, ["worktree", "add", "-q", worktree, "-b", "scope-branch"])
    const spec = repoMacro(owner)
    const started = await start(spec, worktree)
    expect(started.runId).toBe("run-scope-1")
  })

  test("two separate plain git repos refuse each other", async () => {
    const owner = gitRepo()
    const other = gitRepo()
    const spec = repoMacro(owner)
    await expect(start(spec, other)).rejects.toThrow(/cannot run against/)
  })

  test("two non-git directories compare by absolute path", async () => {
    const owner = plainRepo()
    const other = plainRepo()
    const spec = repoMacro(owner)
    await expect(start(spec, owner)).resolves.toBeDefined()
    await expect(start(spec, other)).rejects.toThrow(/cannot run against/)
  })

  test("a user-store macro and a shipped macro start against any repo", async () => {
    const repo = gitRepo()
    const userStore = join(mkdtempSync(join(tmpdir(), "macro-loop-home-")), ".config", "opencode", "macros")
    mkdirSync(userStore, { recursive: true })
    const userMacro = join(userStore, "user.macro")
    writeFileSync(userMacro, SOURCE)
    const shipped = join(import.meta.dir, "..", "specs", "single-task-implement-audit.macro")
    await expect(start(userMacro, repo)).resolves.toBeDefined()
    await expect(start(shipped, repo, "run-scope-1", { task_file: "alpha" })).resolves.toBeDefined()
  })

  test("a spec path outside every store is unrestricted", async () => {
    const repo = gitRepo()
    const other = gitRepo()
    const loose = looseMacro()
    await expect(start(loose, repo)).resolves.toBeDefined()
    await expect(start(loose, other)).resolves.toBeDefined()
  })

  test("a repo macro passed by a relative path is still scoped", async () => {
    const owner = gitRepo()
    const other = gitRepo()
    const spec = repoMacro(owner)
    const relativeSpec = relative(process.cwd(), spec)
    await expect(start(relativeSpec, other)).rejects.toThrow(/cannot run against/)
  })

  test("--dry-run of a foreign repo macro still prints and creates nothing", () => {
    const owner = gitRepo()
    const other = gitRepo()
    const spec = repoMacro(owner)
    const plan = dryRun(spec, other)
    expect(plan.spec.ast.name).toBe("scoped")
    expect(existsSync(join(other, ".macro-loop"))).toBe(false)
  })

  test("the CLI surfaces the refusal as one macro run line", () => {
    const owner = gitRepo()
    const other = gitRepo()
    const spec = repoMacro(owner)
    const bin = join(import.meta.dir, "..", "bin", "macro.ts")
    const registry = mkdtempSync(join(tmpdir(), "macro-loop-scope-registry-"))
    const result = Bun.spawnSync(
      ["bun", bin, "run", spec, "--agent", "build", "--repo", other, "--server", "local"],
      {
        cwd: other,
        env: { ...process.env, MACRO_LOOP_REGISTRY_DIR: registry },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    expect(result.exitCode).not.toBe(0)
    const stderr = result.stderr.toString()
    expect(stderr).toContain("macro run: macro 'scoped'")
    expect(stderr).not.toContain("    at ")
    expect(existsSync(join(other, ".macro-loop"))).toBe(false)
  })

  test("the RPC run method surfaces the refusal and writes no run directory", async () => {
    const owner = gitRepo()
    const other = gitRepo()
    const spec = repoMacro(owner)
    const clock = new FakeClock(NOW)
    const service = makeService(makeDeps(clock, new FakeChild()), other)
    const handlers = rpcHandlers(service)
    await expect(handlers.run({ spec, agent: "build", repo: other })).rejects.toThrow(
      /macro 'scoped'/,
    )
    expect(existsSync(join(other, ".macro-loop"))).toBe(false)
  })

  test("the RPC run method refuses an unknown agent and writes no run directory", async () => {
    const repo = tempRepo()
    const clock = new FakeClock(NOW)
    const deps = { ...makeDeps(clock, new FakeChild()), agentExists: async () => false }
    const handlers = rpcHandlers(makeService(deps, repo))
    await expect(
      handlers.run({ spec: looseMacro(), agent: "build", repo }),
    ).rejects.toThrow(/unknown agent 'build'/)
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })
})
