import { describe, expect, test } from "bun:test"
import { writeJsonAtomic } from "../src/atomic.js"
import { writeControl } from "../src/control.js"
import { startRun } from "../src/run.js"
import { formatRunList, formatSnapshot, snapshotOf, type RunSnapshot } from "../src/snapshot.js"
import { boundElapsedMs, readState, writeState, type RunState } from "../src/state.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"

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
  const currentStep =
    stepIndex < totalSteps
      ? { id: "s1", verb: "implement", attempts: 1, elapsedMs: 0, boundMs: 1_800_000 }
      : null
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
    currentStep,
    currentWorkItem: null,
    progress: {
      completed: 0,
      skipped: 0,
      failed: 0,
      currentVerb: currentStep?.verb ?? null,
      elapsedMs: currentStep?.elapsedMs ?? null,
      boundMs: currentStep?.boundMs ?? null,
      lastFailure: null,
    },
    openQuestions: [],
  }
}

describe("formatSnapshot resolver session and summary", () => {
  const resolverLine = (snapshot: RunSnapshot): string => {
    const line = formatSnapshot(snapshot)
      .split("\n")
      .find((candidate) => candidate.startsWith("resolver "))
    if (line === undefined) throw new Error("no resolver line")
    return line
  }

  test("renders sessionID and collapses a multi-line summary onto one line", () => {
    const line = resolverLine({
      ...snapshotAt(0, 1),
      resolvers: [
        {
          step: "s1",
          lane: "s1",
          status: "ok",
          commits: 2,
          paths: [],
          sessionID: "ses-123",
          summary: "first line\n  second\tline",
        },
      ],
    })
    expect(line).toContain("session ses-123")
    expect(line).toContain("summary first line second line")
  })

  test("truncates a summary over 80 characters with an ellipsis", () => {
    const long = "a".repeat(81)
    const line = resolverLine({
      ...snapshotAt(0, 1),
      resolvers: [
        {
          step: "s1",
          lane: "s1",
          status: "ok",
          commits: 0,
          paths: [],
          summary: long,
        },
      ],
    })
    expect(line).toContain(`summary ${"a".repeat(80)}…`)
    expect(line).not.toContain(long)
  })

  test("omits each token when its field is absent", () => {
    const line = resolverLine({
      ...snapshotAt(0, 1),
      resolvers: [
        {
          step: "s1",
          lane: "s1",
          status: "ok",
          commits: 1,
          paths: [],
        },
      ],
    })
    expect(line).not.toContain(" session ")
    expect(line).not.toContain(" summary ")
    const summaryOnly = resolverLine({
      ...snapshotAt(0, 1),
      resolvers: [
        {
          step: "s1",
          lane: "s1",
          status: "ok",
          commits: 1,
          paths: [],
          summary: "kept",
        },
      ],
    })
    expect(summaryOnly).not.toContain(" session ")
    expect(summaryOnly).toContain(" summary kept")
  })
})

describe("snapshot step bound clock", () => {
  async function dispatched() {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const { runDir } = await startRun({
      specPath: writeSpec(repo, SINGLE),
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    child.reply = () => null
    await tick(runDir, deps)
    return { runDir, clock, child, deps }
  }

  test("the current step's elapsed freezes while the run is paused and reads the paused-excluded time after a resume", async () => {
    const { runDir, clock, deps } = await dispatched()
    clock.advance(1_000)
    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)

    let state = readState(runDir) as RunState
    // A paused run names no current step; its bound clock still reads the
    // pause-excluded time.
    expect(snapshotOf(state, runDir, clock.now()).currentStep).toBeNull()
    expect(boundElapsedMs(state.steps.s1, clock.now())).toBe(1_000)

    clock.advance(5_000)
    state = readState(runDir) as RunState
    expect(boundElapsedMs(state.steps.s1, clock.now())).toBe(1_000)

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(snapshotOf(state, runDir, clock.now()).currentStep?.elapsedMs).toBe(1_000)
  })

  test("a step parked on a child question freezes the elapsed at the park instant", async () => {
    const { runDir, clock, child, deps } = await dispatched()
    clock.advance(1_000)
    const dispatch = child.last()
    if (!dispatch) throw new Error("no dispatch")
    writeJsonAtomic(dispatch.mailboxPath, {
      step: "s1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "question",
      artifacts: [],
      question: { text: "Which?" },
    })
    await tick(runDir, deps)

    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps.s1.status).toBe("parked")
    expect(snapshotOf(state, runDir, clock.now()).currentStep?.elapsedMs).toBe(1_000)

    clock.advance(60_000)
    state = readState(runDir) as RunState
    expect(snapshotOf(state, runDir, clock.now()).currentStep?.elapsedMs).toBe(1_000)
  })

  test("a ticker stall gap is not shown as consumed step time", async () => {
    const { runDir, clock, deps } = await dispatched()

    // One second of active work, then a five-minute silence with no tick.
    clock.advance(1_000)
    await tick(runDir, deps)
    clock.advance(5 * 60_000)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    const elapsed = snapshotOf(state, runDir, clock.now()).currentStep?.elapsedMs
    // The gap is excluded, so `macro status` shows the pre-gap active time.
    expect(elapsed).toBe(1_000)
  })
})

describe("snapshot paused and stopped status", () => {
  async function retrying() {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const { runDir } = await startRun({
      specPath: writeSpec(
        repo,
        `macro retrying
step implement tasks/alpha.md on_error retry(1)
`,
      ),
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    child.reply = () => ({ status: "failed", summary: "tool aborted" })
    await tick(runDir, deps)
    return { repo, clock, child, deps, runDir }
  }

  test("a paused run with a pending retry shows no current step", async () => {
    const { repo, clock, deps, runDir } = await retrying()
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("pending")
    expect(state.steps.s1.dispatchedAt).toBeDefined()

    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    clock.advance(9 * 60 * 60_000)

    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.currentStep).toBeNull()
    const text = formatSnapshot(snapshot)
    expect(text.split("\n").some((line) => line.startsWith("current "))).toBe(false)
    expect(formatRunList([snapshot], repo)).toContain(" none")
  })

  test("a pending retry's elapsed reads zero while waiting and across a pause, then counts from its next dispatch", async () => {
    const { clock, deps, runDir } = await retrying()
    const firstDispatchedAt = clock.now()
    clock.advance(5_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("pending")
    expect(state.steps.s1.dispatchedAt).toBe(firstDispatchedAt)

    // Waiting in the backoff of a running run reads zero.
    clock.advance(10_000)
    state = readState(runDir) as RunState
    expect(snapshotOf(state, runDir, clock.now()).currentStep?.elapsedMs).toBe(0)

    // Across a paused stretch the bound clock still reads zero.
    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    clock.advance(7 * 60 * 60_000)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    expect(boundElapsedMs(state.steps.s1, clock.now())).toBe(0)

    // Resume past the backoff so the retry re-dispatches; the clock then
    // measures from the next dispatch, not the previous attempt's dispatch.
    writeControl(runDir, "resume", clock.now())
    const resumedAt = clock.now()
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.attempts).toBe(2)
    expect(state.steps.s1.dispatchedAt).toBe(resumedAt)
    expect(snapshotOf(state, runDir, clock.now()).currentStep?.elapsedMs).toBe(0)
    clock.advance(3_000)
    state = readState(runDir) as RunState
    expect(snapshotOf(state, runDir, clock.now()).currentStep?.elapsedMs).toBe(3_000)
  })

  test("a stopped run does not print its never-dispatched pending step as current", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const { runDir } = await startRun({
      specPath: writeSpec(
        repo,
        `macro two
step implement tasks/alpha.md
step implement tasks/beta.md
`,
      ),
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    child.reply = () => null
    await tick(runDir, deps)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.steps.s2.status).toBe("pending")
    expect(state.steps.s2.dispatchedAt).toBeUndefined()

    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.currentStep).toBeNull()
    expect(formatSnapshot(snapshot)).not.toContain("current s2")
    expect(formatRunList([snapshot], repo)).toContain(" none")
  })
})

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
    const text = formatRunList([snapshotAt(0, 2), snapshotAt(2, 2)], "/repo")
    const lines = text.split("\n")
    expect(lines[0]).toContain("step 1/2")
    expect(lines[0]).toContain("implement s1 0s")
    expect(lines[1]).toContain("step 2/2")
    expect(text).not.toContain("cursor")
  })
})

describe("snapshot budget line", () => {
  test("renders the wallclock segment as elapsed over bound or unbounded", () => {
    const unbounded = snapshotAt(0, 1)
    expect(formatSnapshot(unbounded)).toContain("wallclock 0s/unbounded")
    const bounded: RunSnapshot = {
      ...unbounded,
      wallclock: { used: 90 * 60_000, total: 30 * 60_000 },
    }
    expect(formatSnapshot(bounded)).toContain("wallclock 1h 30m/30m")
  })
})

function openTask(name: string): string {
  return `---\nstatus: open\ndescription: ${name}\n---\n\n# ${name}\n`
}

describe("snapshot budget stop dimension", () => {
  test("names consecutive_errors after a late verified return resets the counter", async () => {
    const repo = tempRepo({ "a.md": openTask("a"), "b.md": openTask("b"), "c.md": openTask("c") })
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const { runDir } = await startRun({
      specPath: writeSpec(
        repo,
        `macro capped
budget consecutive_errors=1
foreach tasks(status=open) as task parallel 2
  step implement $task on_error retry(1) stop
end
`,
      ),
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    child.reply = () => null
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(2)
    const first = child.dispatches[0]
    const second = child.dispatches[1]
    writeJsonAtomic(first.mailboxPath, {
      step: first.stepId,
      session: first.sessionID,
      status: "failed",
      summary: "boom",
      artifacts: [],
    })
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    expect(state.run.stopReason).toBe("budget")
    expect(state.run.stopDimension).toBe("consecutive_errors")
    expect(state.consumed.consecutive_errors).toBe(1)

    writeJsonAtomic(second.mailboxPath, {
      step: second.stepId,
      session: second.sessionID,
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.consumed.consecutive_errors).toBe(0)
    expect(state.run.status).toBe("paused")
    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.stopDimension).toBe("consecutive_errors")
    const text = formatSnapshot(snapshot)
    expect(text.split("\n")[0]).toContain("status paused (budget: consecutive_errors)")
    expect(text).toContain("consecutive_errors 0/1")
  })

  test("names the iterations dimension", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const { runDir } = await startRun({
      specPath: writeSpec(
        repo,
        `macro budgeted
budget iterations=1
step implement tasks/alpha.md
step implement tasks/beta.md
`,
      ),
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.stopDimension).toBe("iterations")
    expect(formatSnapshot(snapshotOf(state, runDir, clock.now())).split("\n")[0]).toContain(
      "status paused (budget: iterations)",
    )
  })

  test("names the wallclock dimension", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const { runDir } = await startRun({
      specPath: writeSpec(
        repo,
        `macro timed
budget wallclock=1m
step implement tasks/alpha.md
`,
      ),
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    clock.advance(60_000)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.stopDimension).toBe("wallclock")
    expect(formatSnapshot(snapshotOf(state, runDir, clock.now())).split("\n")[0]).toContain(
      "status paused (budget: wallclock)",
    )
  })

  test("names the tokens dimension", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    child.reply = () => ({ status: "ok", summary: "ok", tokens: 1 })
    const { runDir } = await startRun({
      specPath: writeSpec(
        repo,
        `macro tokenized
budget tokens=1
step implement tasks/alpha.md
step implement tasks/beta.md
`,
      ),
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.stopDimension).toBe("tokens")
    expect(formatSnapshot(snapshotOf(state, runDir, clock.now())).split("\n")[0]).toContain(
      "status paused (budget: tokens)",
    )
  })

  test("a paused run with only stopReason budget keeps the plain fallback display", () => {
    const legacy: RunSnapshot = {
      ...snapshotAt(0, 1),
      status: "paused",
      stopReason: "budget",
    }
    expect(formatSnapshot(legacy).split("\n")[0]).toBe("run run-x status paused (budget)")
  })
})

describe("snapshot terminal clock", () => {
  async function completed() {
    const repo = tempRepo()
    const clock = new FakeClock(1_700_000_000_000)
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const { runDir, runId } = await startRun({
      specPath: writeSpec(repo, SINGLE),
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    const startedAt = clock.now()
    clock.advance(10_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    if (state.run.status !== "done") {
      clock.advance(20_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
    }
    expect(state.run.status).toBe("done")
    return { repo, clock, child, deps, runDir, runId, startedAt, completedAt: clock.now(), state }
  }

  test("a completed run's macro_status elapsed and wallclock equal the completion-time values", async () => {
    const { repo, clock, deps, runId, startedAt, completedAt, state } = await completed()
    const expectedElapsed = completedAt - startedAt
    const expectedWallclock = completedAt - state.budgetOrigin
    clock.advance(9 * 60 * 60_000)

    const status = makeService(deps, repo).status({ run: runId })
    if ("error" in status) throw new Error(status.error)
    expect(status.elapsedMs).toBe(expectedElapsed)
    expect(status.wallclock.used).toBe(expectedWallclock)
    expect(status.elapsedMs).not.toBe(clock.now() - startedAt)
  })

  test("a running run still reports live elapsed and wallclock", async () => {
    const repo = tempRepo()
    const clock = new FakeClock(1_700_000_000_000)
    const child = new FakeChild()
    child.reply = () => null
    const deps = makeDeps(clock, child)
    const { runDir, runId } = await startRun({
      specPath: writeSpec(repo, SINGLE),
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    await tick(runDir, deps)
    clock.advance(30_000)
    const service = makeService(deps, repo)
    let status = service.status({ run: runId })
    if ("error" in status) throw new Error(status.error)
    expect(status.status).toBe("running")
    expect(status.elapsedMs).toBe(30_000)
    expect(status.wallclock.used).toBe(30_000)

    clock.advance(15_000)
    status = service.status({ run: runId })
    if ("error" in status) throw new Error(status.error)
    expect(status.elapsedMs).toBe(45_000)
    expect(status.wallclock.used).toBe(45_000)
  })

  test("a terminal run without lastTickAt falls back to the query clock", async () => {
    const { clock, runDir, startedAt, state } = await completed()
    delete state.run.lastTickAt
    writeState(runDir, state)
    clock.advance(60 * 60_000)
    const snapshot = snapshotOf(readState(runDir) as RunState, runDir, clock.now())
    expect(snapshot.elapsedMs).toBe(clock.now() - startedAt)
    expect(snapshot.wallclock.used).toBe(clock.now() - state.budgetOrigin)
  })
})
