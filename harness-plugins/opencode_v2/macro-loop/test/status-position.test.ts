import { describe, expect, test } from "bun:test"
import { writeControl } from "../src/control.js"
import {
  entryOf,
  formatRegistryDetail,
  formatRegistryReport,
  type RegistryReport,
} from "../src/registry.js"
import { startRun } from "../src/run.js"
import {
  formatRunList,
  formatSnapshot,
  positionOf as positionText,
  snapshotOf,
} from "../src/snapshot.js"
import {
  displayPositionOf,
  displayStepOf,
  positionOf,
  readState,
  type RunState,
} from "../src/state.js"
import { flyoutRows } from "../src/summary.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"

const SINGLE = `macro one
step implement tasks/alpha.md
`

const DO_SINGLE = `macro live
do tasks(status=open) as task
  step implement $task
until no_work_left
`

const DO_TWO_STEPS = `macro live
do tasks(status=open) as task
  step implement $task
  step implement $task
until no_work_left
`

const DO_NESTED = `macro nested
do tasks(status=open) as task
  do files(glob=tasks/*.md) as f
    step implement $f
  until no_work_left
until no_work_left
`

const DO_PARALLEL = `macro live
do tasks(status=open) as task
  foreach files(glob=tasks/*.md) as f parallel 2
    step implement $f
  end
until no_work_left
`

function task(name: string): string {
  return `---\nstatus: open\ndescription: ${name}\n---\n\n# ${name}\n`
}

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

/** Dispatch `a`, settle it, and leave iteration two's step in flight. */
async function secondIterationLive() {
  const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
  const run = await boot(DO_SINGLE, repo)
  await tick(run.runDir, run.deps) // dispatch a
  await tick(run.runDir, run.deps) // settle a, back-edge, dispatch b
  const state = readState(run.runDir) as RunState
  return { ...run, state }
}

function reportOf(state: RunState, runDir: string, now: number): RegistryReport {
  const entry = entryOf({ runDir, state, now, source: "registry", heartbeatAt: null, pid: null })
  return {
    now,
    mode: "overview",
    total: 1,
    active: 1,
    stalled: 0,
    entries: [{ ...entry, liveness: "live" }],
  }
}

describe("a live do iteration is the displayed position", () => {
  test("status, registry overview, detail, and flyout name the inner step and its iteration", async () => {
    const { runDir, state, clock } = await secondIterationLive()
    const placeholder = state.instances.find((instance) => instance.verb === "do")
    expect(placeholder?.id).toBe("s1")
    const innerIndex = state.instances.findIndex((instance) => instance.id === "s2@w2")
    expect(innerIndex).toBeGreaterThan(0)
    expect(state.steps["s2@w2"].status).toBe("dispatched")

    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.stepIndex).toBe(innerIndex)
    expect(snapshot.currentStep?.id).toBe("s2@w2")
    expect(snapshot.currentStep?.loopIteration).toBe(2)
    expect(snapshot.loopIteration).toBe(2)
    expect(snapshot.loopRange).toEqual({ start: innerIndex, size: 1 })
    expect(snapshot.currentWorkItem).toBe("b")

    // `status --json` prints this snapshot, so the published index and the
    // published current step name the same instance and carry the iteration.
    const json = JSON.parse(JSON.stringify(snapshot))
    expect(json.stepIndex).toBe(innerIndex)
    expect(json.currentStep.id).toBe("s2@w2")
    expect(json.currentStep.loopIteration).toBe(2)
    expect(json.loopRange).toEqual({ start: innerIndex, size: 1 })

    const statusText = formatSnapshot(snapshot)
    expect(statusText).toContain("iteration 2 · step 1/1")
    expect(statusText).toContain("work item b")
    expect(statusText).not.toContain("step 2/3")
    expect(statusText).not.toContain("step 3/3")

    const report = reportOf(state, runDir, clock.now())
    const entry = report.entries[0]
    expect(entry.stepIndex).toBe(innerIndex)
    expect(entry.currentStep?.loopIteration).toBe(2)
    expect(entry.loopRange).toEqual({ start: innerIndex, size: 1 })
    expect(entry.currentWorkItem).toBe("b")

    const overview = formatRegistryReport(report)
    expect(overview).toContain("iteration 2 · step 1/1")
    expect(overview).not.toContain("step 2/3")
    expect(overview).not.toContain("step 3/3")

    const detail = formatRegistryDetail(entry, clock.now())
    expect(detail).toContain("iteration 2 · step 1/1")
    expect(detail).toContain("work item b")
    expect(detail).toContain("s2@w2")
    expect(detail).not.toContain("step 2/3")
    expect(detail).not.toContain("step 3/3")

    // The flyout's position cell names the loop round beside the position within
    // that iteration's range, never the flat index over the growing total.
    const rows = await flyoutRows({ stats: async () => ({ text: "ok", summary: "ok" }) }, report, {})
    expect(rows[0].position).toBe("iteration 2 · step 1/1")
    expect(rows[0].position).not.toBe(positionText(innerIndex, state.instances.length))
  })

  test("positionOf still returns the placeholder index for scheduling", async () => {
    const { state } = await secondIterationLive()
    expect(positionOf(state)).toBe(0)
    expect(displayPositionOf(state)).toBeGreaterThan(0)
  })
})

/** Settle iteration one and leave iteration two's dispatched child without a reply. */
async function secondIterationLiveWithheld() {
  const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
  const run = await boot(DO_SINGLE, repo)
  await tick(run.runDir, run.deps) // dispatch a
  run.child.reply = () => null // withhold b's reply once it dispatches
  await tick(run.runDir, run.deps) // settle a, back-edge, dispatch b
  const state = readState(run.runDir) as RunState
  return { ...run, state }
}

describe("a paused or stopped run keeps the live do iteration label", () => {
  test("a paused run inside a live do iteration shows no current step but keeps iteration K", async () => {
    const { runDir, deps, clock } = await secondIterationLiveWithheld()
    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    expect(state.steps["s2@w2"].status).toBe("dispatched")
    const innerIndex = state.instances.findIndex((instance) => instance.id === "s2@w2")

    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.currentStep).toBeNull()
    expect(snapshot.loopIteration).toBe(2)
    expect(snapshot.loopRange).toEqual({ start: innerIndex, size: 1 })
    expect(snapshot.currentWorkItem).toBe("b")
    const statusText = formatSnapshot(snapshot)
    expect(statusText).toContain("iteration 2 · step 1/1")
    expect(statusText).not.toContain("step 2/3")
    expect(statusText).not.toContain("step 3/3")

    const report = reportOf(state, runDir, clock.now())
    const entry = report.entries[0]
    expect(entry.currentStep).toBeNull()
    expect(entry.loopIteration).toBe(2)
    expect(entry.loopRange).toEqual({ start: innerIndex, size: 1 })
    expect(formatRegistryReport(report)).toContain("iteration 2 · step 1/1")
    expect(formatRegistryDetail(entry, clock.now())).toContain("iteration 2 · step 1/1")
    const rows = await flyoutRows(
      { stats: async () => ({ text: "ok", summary: "ok" }) },
      report,
      {},
    )
    expect(rows[0].position).toBe("iteration 2 · step 1/1")
  })

  test("a stopped run inside a live do iteration shows no current step but keeps iteration K", async () => {
    const repo = tempRepo({ "a.md": task("a") })
    const run = await boot(DO_TWO_STEPS, repo)
    run.child.reply = () => null
    await tick(run.runDir, run.deps) // dispatch the iteration's first step
    writeControl(run.runDir, "stop", run.clock.now())
    await tick(run.runDir, run.deps)
    const state = readState(run.runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.steps["s2@w1"].status).toBe("abandoned")
    expect(state.steps["s3@w1"].status).toBe("pending")

    const snapshot = snapshotOf(state, run.runDir, run.clock.now())
    expect(snapshot.currentStep).toBeNull()
    expect(snapshot.loopIteration).toBe(1)
    expect(snapshot.loopRange).toEqual({ start: 1, size: 2 })
    expect(formatSnapshot(snapshot)).toContain("iteration 1 · step 2/2")

    const entry = {
      ...entryOf({
        runDir: run.runDir,
        state,
        now: run.clock.now(),
        source: "registry",
        heartbeatAt: null,
        pid: null,
      }),
      liveness: "terminal" as const,
    }
    expect(entry.currentStep).toBeNull()
    expect(entry.loopIteration).toBe(1)
    expect(formatRegistryDetail(entry, run.clock.now())).toContain("iteration 1 · step 2/2")
  })
})

describe("a position outside a live do iteration keeps the step count", () => {
  test("a linear spec keeps the flat index and carries no loopIteration", async () => {
    const repo = tempRepo()
    const { runDir, deps, clock } = await boot(SINGLE, repo)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState

    expect(positionOf(state)).toBe(0)
    expect(displayPositionOf(state)).toBe(0)
    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.stepIndex).toBe(0)
    expect(snapshot.currentStep?.loopIteration).toBeUndefined()
    expect(snapshot.loopIteration).toBeUndefined()
    expect(snapshot.loopRange).toBeUndefined()
    expect(formatSnapshot(snapshot)).toContain("step 1/1")

    const entry = entryOf({
      runDir,
      state,
      now: clock.now(),
      source: "registry",
      heartbeatAt: null,
      pid: null,
    })
    expect(entry.currentStep?.loopIteration).toBeUndefined()
    expect(formatRegistryDetail({ ...entry, liveness: "live" }, clock.now())).toContain("step 1/1")

    // With no loop iteration the flyout's position cell keeps the bare count.
    const rows = await flyoutRows(
      { stats: async () => ({ text: "ok", summary: "ok" }) },
      reportOf(state, runDir, clock.now()),
      {},
    )
    expect(rows[0].position).toBe(`step ${positionText(0, state.instances.length)}`)
    expect(rows[0].position).not.toContain("iteration")
  })
})

describe("the display walk reaches the innermost executing step", () => {
  test("a do inside a do body names the inner iteration's step, not the inner placeholder", async () => {
    const repo = tempRepo({ "a.md": task("a"), "x.md": task("x") })
    const { runDir, deps, clock } = await boot(DO_NESTED, repo)
    // Outer selects a and splices the inner placeholder; the next tick selects
    // x and dispatches its step.
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState

    const placeholderIds = state.instances
      .filter((instance) => instance.verb === "do")
      .map((instance) => instance.id)
    expect(placeholderIds.length).toBe(2)
    const innerPlaceholder = placeholderIds.find((id) => id !== "s1")
    if (innerPlaceholder === undefined) throw new Error("no inner placeholder")

    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.currentStep?.id).not.toBe(innerPlaceholder)
    const displayed = state.instances.find((instance) => instance.id === snapshot.currentStep?.id)
    expect(displayed?.verb).not.toBe("do")
    expect(snapshot.currentStep?.loopIteration).toBe(1)
    expect(formatSnapshot(snapshot)).toContain("iteration 1")
  })

  test("a nested do keeps its inner spliced instances inside the outer iteration range", () => {
    const base = {
      verb: "step",
      skill: null,
      args: [],
      onError: "stop",
      boundMs: 1_800_000,
      lane: "s1",
      workItem: null,
      foreachVar: null,
      repeat: null,
      roundStartIndex: -1,
      roundEndIndex: -1,
      repeatEndIndex: -1,
    }
    const outer = { placeholderId: "p0", nodeId: "s1", iteration: 1 }
    const inner = { placeholderId: "s2@w1", nodeId: "s2", iteration: 1 }
    const state = {
      instances: [
        { ...base, id: "p0", nodeId: "s1", verb: "do", frames: [] },
        { ...base, id: "s2@w1", nodeId: "s2", verb: "do", frames: ["w1"], doIteration: outer },
        { ...base, id: "s3@w1.w1", nodeId: "s3", frames: ["w1", "w1"], doIteration: inner },
        { ...base, id: "s4@w1", nodeId: "s4", frames: ["w1"], doIteration: outer },
      ],
      steps: {
        p0: { id: "p0", status: "pending" },
        "s2@w1": { id: "s2@w1", status: "done" },
        "s3@w1.w1": { id: "s3@w1.w1", status: "done" },
        "s4@w1": { id: "s4@w1", status: "pending" },
      },
      doLoops: {
        p0: { nodeId: "s1", iterations: 1, handled: [], resolved: [], selected: [] },
      },
    } as unknown as RunState

    const position = displayStepOf(state)
    expect(position.index).toBe(3)
    expect(position.loopIteration).toBe(1)
    expect(position.loopRange).toEqual({ start: 1, size: 3 })
  })

  test("two sibling top-level do loops keep their own iteration ranges", () => {
    const base = {
      verb: "step",
      skill: null,
      args: [],
      onError: "stop",
      boundMs: 1_800_000,
      lane: "s1",
      workItem: null,
      foreachVar: null,
      repeat: null,
      roundStartIndex: -1,
      roundEndIndex: -1,
      repeatEndIndex: -1,
    }
    const first = { placeholderId: "p0", nodeId: "s1", iteration: 1 }
    const second = { placeholderId: "p5", nodeId: "s6", iteration: 1 }
    const state = {
      instances: [
        { ...base, id: "p0", nodeId: "s1", verb: "do", frames: [] },
        { ...base, id: "s1@w1", nodeId: "s2", frames: ["w1"], doIteration: first },
        { ...base, id: "p5", nodeId: "s6", verb: "do", frames: [] },
        { ...base, id: "s6@w1", nodeId: "s7", frames: ["w1"], doIteration: second },
      ],
      steps: {
        p0: { id: "p0", status: "done" },
        "s1@w1": { id: "s1@w1", status: "done" },
        p5: { id: "p5", status: "pending" },
        "s6@w1": { id: "s6@w1", status: "pending" },
      },
      doLoops: {
        p0: { nodeId: "s1", iterations: 1, handled: [], resolved: [], selected: [] },
        p5: { nodeId: "s6", iterations: 1, handled: [], resolved: [], selected: [] },
      },
    } as unknown as RunState

    const position = displayStepOf(state)
    expect(position.index).toBe(3)
    expect(position.loopIteration).toBe(1)
    expect(position.loopRange).toEqual({ start: 3, size: 1 })
  })

  test("a parallel foreach inside a do names the lowest-index non-terminal inner instance", async () => {
    const repo = tempRepo({
      "a.md": task("a"),
      "x.md": task("x"),
      "y.md": task("y"),
    })
    const { runDir, deps, clock } = await boot(DO_PARALLEL, repo)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState

    const placeholder = state.instances.find((instance) => instance.verb === "do")
    if (placeholder === undefined) throw new Error("no placeholder")
    const live = state.instances
      .map((instance, index) => ({ instance, index }))
      .filter(
        ({ instance }) =>
          instance.doIteration?.placeholderId === placeholder.id &&
          instance.verb !== "do" &&
          state.steps[instance.id]?.status !== "done",
      )
    expect(live.length).toBeGreaterThan(1)
    const lowest = live[0]

    expect(displayPositionOf(state)).toBe(lowest.index)
    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.stepIndex).toBe(lowest.index)
    expect(snapshot.currentStep?.id).toBe(lowest.instance.id)
    expect(snapshot.currentStep?.loopIteration).toBe(1)
  })
})

describe("a repeat-block run and nested loops keep the loop-aware label", () => {
  test("a repeat-block run labels the repeat round and its round range", async () => {
    const repo = tempRepo()
    const { runDir, deps, clock } = await boot(
      `macro rep
repeat max_rounds=2 on_unmet stop
  step implement tasks/alpha.md
  step audit tasks/alpha.md
until audit_stamped
`,
      repo,
    )
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.loopIteration).toBe(1)
    expect(snapshot.loopRange).toEqual({ start: 0, size: 2 })
    expect(formatSnapshot(snapshot)).toContain("iteration 1 · step 1/2")
    expect(formatRunList([snapshot], repo)).toContain("iteration 1 · step 1/2")
  })

  test("the innermost loop frame decides between a repeat round and a do iteration", () => {
    const repeat = {
      id: "rep",
      key: "rep|",
      round: 2,
      maxRounds: 2,
      until: "audit_stamped",
      onUnmet: "stop",
    }
    const base = {
      verb: "step",
      skill: null,
      args: [],
      onError: "stop",
      boundMs: 1_800_000,
      lane: "s1",
      workItem: null,
      foreachVar: null,
      repeat: null,
      roundStartIndex: -1,
      roundEndIndex: -1,
      repeatEndIndex: -1,
    }
    const doIteration = { placeholderId: "p", nodeId: "d", iteration: 1 }
    const doInsideRepeat = {
      instances: [
        {
          ...base,
          id: "a",
          nodeId: "s1",
          frames: ["r2", "w1"],
          doIteration,
          repeat: { ...repeat, round: 2 },
        },
        {
          ...base,
          id: "b",
          nodeId: "s2",
          frames: ["r2", "w1"],
          doIteration,
          repeat: { ...repeat, round: 2 },
        },
      ],
      steps: {
        a: { id: "a", status: "pending" },
        b: { id: "b", status: "pending" },
      },
      doLoops: {},
    } as unknown as RunState
    const doLabel = displayStepOf(doInsideRepeat)
    expect(doLabel.loopIteration).toBe(1)
    expect(doLabel.loopRange).toEqual({ start: 0, size: 2 })

    const repeatFrame = {
      repeat: { ...repeat, round: 1 },
      roundStartIndex: 0,
      roundEndIndex: 1,
      repeatEndIndex: 1,
    }
    const repeatInsideDo = {
      instances: [
        {
          ...base,
          id: "c",
          nodeId: "s3",
          frames: ["w2", "r1"],
          doIteration: { placeholderId: "p", nodeId: "d", iteration: 2 },
          repeat: { ...repeat, round: 1 },
          enclosing: [repeatFrame],
        },
        {
          ...base,
          id: "d",
          nodeId: "s4",
          frames: ["w2", "r1"],
          doIteration: { placeholderId: "p", nodeId: "d", iteration: 2 },
          repeat: { ...repeat, round: 1 },
          enclosing: [repeatFrame],
        },
      ],
      steps: {
        c: { id: "c", status: "pending" },
        d: { id: "d", status: "pending" },
      },
      doLoops: {},
    } as unknown as RunState
    const repeatLabel = displayStepOf(repeatInsideDo)
    expect(repeatLabel.loopIteration).toBe(1)
    expect(repeatLabel.loopRange).toEqual({ start: 0, size: 2 })
  })

  test("a legacy entry carrying loopIteration without loopRange keeps iteration K and counts the flat stepIndex", async () => {
    const { runDir, state, clock } = await secondIterationLive()
    const entry = entryOf({
      runDir,
      state,
      now: clock.now(),
      source: "registry",
      heartbeatAt: null,
      pid: null,
    })
    const legacy = {
      ...entry,
      stepIndex: 1,
      totalSteps: 3,
      loopIteration: 2,
      loopRange: undefined,
      currentStep:
        entry.currentStep !== null ? { ...entry.currentStep, loopIteration: 2 } : null,
    }
    const report: RegistryReport = {
      now: clock.now(),
      mode: "overview",
      total: 1,
      active: 1,
      stalled: 0,
      entries: [{ ...legacy, liveness: "live" }],
    }
    expect(formatRegistryReport(report)).toContain("iteration 2 · step 2/3")
    expect(formatRegistryDetail(report.entries[0], clock.now())).toContain(
      "iteration 2 · step 2/3",
    )
    const rows = await flyoutRows(
      { stats: async () => ({ text: "ok", summary: "ok" }) },
      report,
      {},
    )
    expect(rows[0].position).toBe("iteration 2 · step 2/3")
  })
})

describe("the flyout row keeps the top-level loop iteration and terminal labels", () => {
  test("a stopped run with no current step keeps iteration K and its stopped label", async () => {
    const repo = tempRepo({ "a.md": task("a") })
    const run = await boot(DO_TWO_STEPS, repo)
    run.child.reply = () => null
    await tick(run.runDir, run.deps)
    writeControl(run.runDir, "stop", run.clock.now())
    await tick(run.runDir, run.deps)
    const state = readState(run.runDir) as RunState
    const entry = {
      ...entryOf({
        runDir: run.runDir,
        state,
        now: run.clock.now(),
        source: "registry",
        heartbeatAt: null,
        pid: null,
      }),
      liveness: "terminal" as const,
    }
    expect(entry.currentStep).toBeNull()
    expect(entry.loopIteration).toBe(1)
    const report: RegistryReport = {
      now: run.clock.now(),
      mode: "overview",
      total: 1,
      active: 0,
      stalled: 0,
      entries: [entry],
    }
    const rows = await flyoutRows(
      { stats: async () => ({ text: "ok", summary: "ok" }) },
      report,
      {},
      { includeTerminal: true },
    )
    expect(rows[0].position).toBe("iteration 1 · step 2/2")
    expect(rows[0].label).toBe("stopped (operator)")
    expect(rows[0].terminal).toBe(true)
    expect(rows[0].controls.stop).toBe(false)
  })
})
