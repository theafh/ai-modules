import { describe, expect, test } from "bun:test"
import { startRun } from "../src/run.js"
import { snapshotOf } from "../src/snapshot.js"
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
