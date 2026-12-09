import { describe, expect, test } from "bun:test"
import { readLog } from "../src/state.js"
import { startRun } from "../src/run.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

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

const SINGLE = `macro one
step implement tasks/alpha.md
`

function entries(runDir: string) {
  return readLog(runDir, 0).map((line) => JSON.parse(line) as Record<string, unknown>)
}

describe("step durations", () => {
  test("every log line carries an ISO 8601 UTC at stamped from the injected clock", async () => {
    const { runDir, deps } = await boot(SINGLE)
    await tick(runDir, deps)
    await tick(runDir, deps)

    const lines = entries(runDir)
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) {
      expect(typeof line.at).toBe("string")
      expect(line.at as string).toMatch(ISO_UTC)
    }
  })

  test("a return records the dispatch-to-return duration and its attempt", async () => {
    const { runDir, deps, clock } = await boot(SINGLE)
    await tick(runDir, deps)
    clock.advance(5_000)
    await tick(runDir, deps)

    const log = entries(runDir)
    const dispatch = log.find((entry) => entry.event === "dispatch")
    const returned = log.find((entry) => entry.event === "return")
    expect(dispatch).toBeDefined()
    expect(returned).toBeDefined()
    expect(returned?.step).toBe("s1")
    expect(returned?.verb).toBe("implement")
    expect(returned?.durationMs).toBe(5_000)
    expect(returned?.attempt).toBe(dispatch?.attempt)
  })

  test("both bound_overrun entries carry step, attempt, retries, and a duration past the bound", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=1s
`)
    child.reply = () => null
    await tick(runDir, deps)
    clock.advance(1_500)
    await tick(runDir, deps)
    clock.advance(1_500)
    await tick(runDir, deps)

    const lost = entries(runDir).filter((entry) => entry.event === "bound_overrun")
    expect(lost).toHaveLength(2)
    for (const entry of lost) {
      expect(entry.step).toBe("s1")
      expect(entry.verb).toBe("implement")
      expect(typeof entry.attempt).toBe("number")
      expect(typeof entry.retries).toBe("number")
      expect(entry.durationMs as number).toBeGreaterThanOrEqual(1_000)
    }
    // The terminal entry keeps the failure marker and the retry marker stays off it.
    expect(lost[1].status).toBe("failed")
  })
})
