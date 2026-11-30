import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { writeJsonAtomic } from "../src/atomic.js"
import { readState, type RunState } from "../src/state.js"
import { startRun } from "../src/run.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"

async function boot(source: string, repo = tempRepo()) {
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

describe("resume", () => {
  test("a restart resumes at the first non-terminal step with no duplicate dispatch", async () => {
    const { runDir, deps, child } = await boot(`macro two
step implement tasks/alpha.md
step implement tasks/beta.md
`)
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.steps.s2.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)

    // A plugin restart rebuilds its deps and ticks the same run directory.
    const restarted = makeDeps(new FakeClock(deps.clock.now()), child)
    await tick(runDir, restarted)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.steps.s2.status).toBe("done")
    expect(child.dispatches).toHaveLength(2)
  })

  test("a dispatched step survives a restart without a second dispatch", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.reply = () => null
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)

    const restarted = makeDeps(new FakeClock(deps.clock.now()), child)
    await tick(runDir, restarted)
    expect(child.dispatches).toHaveLength(1)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
  })
})

describe("wind-down", () => {
  test("a stop records HEAD, porcelain status, and changed paths, and leaves the tree untouched", async () => {
    const repo = tempRepo()
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" })
    git("init", "-q")
    git("config", "user.email", "test@example.test")
    git("config", "user.name", "Test")
    writeFileSync(join(repo, "tracked.txt"), "clean\n")
    git("add", ".")
    git("commit", "-qm", "base")
    writeFileSync(join(repo, "tracked.txt"), "dirty\n")

    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`, repo)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatch = child.last()
    if (!dispatch) throw new Error("no dispatch")

    writeJsonAtomic(join(runDir, "control"), { verb: "stop", at: new Date().toISOString() })
    await tick(runDir, deps)

    const checkpoint = JSON.parse(readFileSync(join(runDir, "checkpoint", "s1.json"), "utf8"))
    expect(checkpoint.step).toBe("s1")
    expect(checkpoint.head).toMatch(/^[0-9a-f]{40}$/)
    expect(checkpoint.porcelain).toContain("tracked.txt")
    expect(checkpoint.changedPaths).toContain("tracked.txt")
    expect(readFileSync(join(repo, "tracked.txt"), "utf8")).toBe("dirty\n")

    // A later return from the abandoned child changes nothing.
    writeJsonAtomic(dispatch.mailboxPath, {
      step: "s1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("abandoned")
    expect(child.dispatches).toHaveLength(1)
  })
})
