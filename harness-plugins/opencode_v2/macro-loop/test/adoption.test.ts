import { describe, expect, test } from "bun:test"
import { writeAnswer } from "../src/inbox.js"
import { tickableRuns } from "../src/index.js"
import { startRun } from "../src/run.js"
import { readState, runRootOf, type RunState } from "../src/state.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"

/**
 * The tickable-set assertion reads the plugin entry's pure `tickableRuns`
 * helper, so this file sits in the seam exemption list beside `ticker.test.ts`.
 * It constructs no real wiring and reads no real time.
 */
const TWO_STEPS = `macro two
step implement tasks/alpha.md
step implement tasks/beta.md
`

describe("an adopted parked run joins the tickable set", () => {
  test("the adopted run is tickable, and a later tick dispatches its following step", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, TWO_STEPS)
    const { runId } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    const runDir = `${runRootOf(repo)}/${runId}`

    child.reply = () => ({
      status: "ok",
      summary: "need a decision",
      question: { text: "Pick one" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s1.status).toBe("parked")

    clock.advance(1_000)
    writeAnswer(runDir, {
      id: "s1",
      answer: "path b",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    // The re-dispatch of the answered step returns ok, so the next tick settles
    // it and dispatches the following step.
    child.reply = () => ({ status: "ok", summary: "ok" })
    const service = makeService(deps, repo)
    const resumed = await service.resume({ run: runId, repo })
    expect(resumed).toEqual({ ok: true })
    expect(service.runDirs()).toContain(runDir)
    expect(tickableRuns(service)).toContain(runDir)

    for (const dir of tickableRuns(service)) await tick(dir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.steps.s2.status).toBe("dispatched")
  })
})
