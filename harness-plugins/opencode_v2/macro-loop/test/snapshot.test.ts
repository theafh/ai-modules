import { describe, expect, test } from "bun:test"
import { startRun } from "../src/run.js"
import { formatRunList, formatSnapshot, snapshotOf, type RunSnapshot } from "../src/snapshot.js"
import { readState, type RunState } from "../src/state.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"

const SINGLE = `macro one
step implement tasks/alpha.md
`

describe("snapshot wallclock", () => {
  test("wallclock.used is elapsed time from the clock, not the budgetOrigin timestamp", async () => {
    const repo = tempRepo()
    const clock = new FakeClock(1_700_000_000_000)
    const deps = makeDeps(clock, new FakeChild())
    const specPath = writeSpec(repo, SINGLE)
    const { runDir } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    const state = readState(runDir) as RunState

    clock.advance(90_000)
    const snapshot = snapshotOf(state, runDir, clock.now())

    expect(snapshot.wallclock.used).toBe(90_000)
    expect(snapshot.wallclock.used).not.toBe(state.budgetOrigin)
  })
})

/** A snapshot at a chosen position, with a current step only while one is in flight. */
function snapshotAt(stepIndex: number, totalSteps: number): RunSnapshot {
  return {
    id: "run-x",
    status: "running",
    startedAt: "2026-01-01T00:00:00.000Z",
    elapsedMs: 0,
    stepIndex,
    totalSteps,
    iterations: { used: 0, total: 200 },
    wallclock: { used: 0, total: null },
    tokens: { used: 0, total: null },
    consecutiveErrors: { used: 0, total: 3 },
    currentStep:
      stepIndex < totalSteps
        ? { id: "s1", verb: "implement", attempts: 1, elapsedMs: 0, boundMs: 1_800_000 }
        : null,
    openQuestions: [],
  }
}

describe("snapshot step position", () => {
  test("renders the position one-based and never names cursor", () => {
    const text = formatSnapshot(snapshotAt(0, 2))
    expect(text).toContain("step 1/2")
    expect(text).not.toContain("cursor")
  })

  test("a run on its last instance reads total/total", () => {
    expect(formatSnapshot(snapshotAt(1, 2))).toContain("step 2/2")
  })

  test("a run positioned past the end clamps to total/total", () => {
    expect(formatSnapshot(snapshotAt(2, 2))).toContain("step 2/2")
  })

  test("a run with no instances reads 0/0", () => {
    expect(formatSnapshot(snapshotAt(0, 0))).toContain("step 0/0")
  })

  test("the snapshot serializes a stepIndex key and no cursor key", () => {
    const keys = Object.keys(JSON.parse(JSON.stringify(snapshotAt(0, 2))))
    expect(keys).toContain("stepIndex")
    expect(keys).not.toContain("cursor")
  })

  test("the run list carries the same position on each line", () => {
    const text = formatRunList([snapshotAt(0, 2), snapshotAt(2, 2)])
    const lines = text.split("\n")
    expect(lines[0]).toContain("step 1/2")
    expect(lines[0]).toContain("implement s1 0s")
    expect(lines[1]).toContain("step 2/2")
    expect(text).not.toContain("cursor")
  })
})
