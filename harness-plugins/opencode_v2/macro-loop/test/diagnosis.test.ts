import { describe, expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { writeQuestion } from "../src/inbox.js"
import { entryOf } from "../src/registry.js"
import { startRun } from "../src/run.js"
import { formatSnapshot, snapshotOf } from "../src/snapshot.js"
import { aggregateStats, summaryLine } from "../src/stats.js"
import { logPath, readState, type RunState } from "../src/state.js"
import { formatSteps } from "../src/steps.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"

const SINGLE = `macro one
step implement tasks/alpha.md
`

describe("parked question diagnosis", () => {
  test("status renders the question payload and the registry entry keeps no prompt text", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, SINGLE)
    const { runId, runDir } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: null,
      deps,
    })
    child.reply = () => ({
      status: "ok",
      summary: "need a decision",
      question: {
        text: "Pick one",
        options: ["a", "b"],
        default: "a",
        context: "two paths",
      },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.openQuestions).toEqual(["s1"])
    expect(snapshot.questions?.[0]).toMatchObject({
      id: "s1",
      step: "s1",
      text: "Pick one",
      options: ["a", "b"],
      default: "a",
      context: "two paths",
    })

    const text = formatSnapshot(snapshot)
    expect(text).toContain("question s1 Pick one")
    expect(text).toContain("question s1 options a, b")
    expect(text).toContain("question s1 default a")
    expect(text).toContain("question s1 context two paths")

    const entry = entryOf({
      runDir,
      state,
      now: clock.now(),
      source: "registry",
      heartbeatAt: new Date(clock.now()).toISOString(),
      pid: 1,
    })
    const serialized = JSON.stringify(entry)
    expect(serialized).not.toContain("Pick one")
    expect(serialized).not.toContain("two paths")

    const service = makeService(deps, repo)
    const steps = service.steps({ run: runId, repo })
    if ("error" in steps) throw new Error(steps.error)
    expect(steps.text).toContain("step s1 implement parked")
    expect(steps.text).toContain("step s1 question Pick one")
    expect(steps.text).toContain("step s1 options a, b")
    expect(steps.text).toContain("step s1 default a")
    expect(steps.text).toContain("step s1 context two paths")
    expect(steps.text).toContain(`step s1 session ${child.dispatches[0].sessionID}`)
  })
})

describe("failed step diagnosis", () => {
  test("snapshot carries the summary and bounded response class, and steps caps findings", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(
      repo,
      `macro one
step implement tasks/alpha.md on_error stop
`,
    )
    const { runId, runDir } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: null,
      deps,
    })
    const longFindings = `gap ${"x".repeat(600)}`
    child.reply = () => ({
      status: "failed",
      summary: "tool aborted secret free text",
      findings: longFindings,
    })
    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.failedSteps?.[0]).toEqual({
      id: "s1",
      verb: "implement",
      summary: "tool aborted secret free text",
      reason: "redispatch",
    })
    const statusText = formatSnapshot(snapshot)
    expect(statusText).toContain(
      "failed s1 implement summary tool aborted secret free text reason redispatch",
    )

    const service = makeService(deps, repo)
    const steps = service.steps({ run: runId, step: "s1", repo })
    if ("error" in steps) throw new Error(steps.error)
    expect(steps.text).toContain("step s1 implement failed attempts 1 retries 0")
    expect(steps.text).toContain("step s1 summary tool aborted secret free text")
    expect(steps.text).toContain("step s1 reason redispatch")
    expect(steps.text).not.toContain("step s1 reason tool aborted")
    expect(steps.text).toContain(`step s1 session ${child.dispatches[0].sessionID}`)
    const findingsLine = steps.text
      .split("\n")
      .find((line) => line.startsWith("step s1 findings ")) ?? ""
    const rendered = findingsLine.slice("step s1 findings ".length)
    expect(rendered.length).toBe(500)
    expect(rendered.endsWith("…")).toBe(true)
    expect(rendered.startsWith("gap x")).toBe(true)

    const missing = service.steps({ run: runId, step: "absent", repo })
    expect("error" in missing && missing.error).toBe("no step 'absent'")
  })

  test("status keeps at most three recent failed steps", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const deps = makeDeps(clock, new FakeChild())
    const specPath = writeSpec(
      repo,
      `macro many
step implement tasks/a.md on_error stop
step implement tasks/b.md on_error stop
step implement tasks/c.md on_error stop
step implement tasks/d.md on_error stop
step implement tasks/e.md on_error stop
`,
    )
    const { runDir } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: null,
      deps,
    })
    const state = readState(runDir) as RunState
    for (const id of ["s1", "s2", "s3", "s4", "s5"]) {
      state.steps[id].status = "failed"
      state.steps[id].summary = `failure ${id}`
    }
    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.failedSteps?.map((step) => step.id)).toEqual(["s5", "s4", "s3"])
    const text = formatSnapshot(snapshot)
    expect(text).toContain("failed s5 implement summary failure s5")
    expect(text).not.toContain("failed s1 ")
    expect(text).not.toContain("failed s2 ")
  })
})

describe("collapsed free text", () => {
  test("status and step diagnosis keep multi-line free text on one line", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const deps = makeDeps(clock, new FakeChild())
    const specPath = writeSpec(repo, SINGLE)
    const { runDir } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: null,
      deps,
    })
    const state = readState(runDir) as RunState
    state.steps.s1.status = "parked"
    writeQuestion(runDir, {
      id: "s1",
      step: "s1",
      question: "Pick\none",
      context: "two\npaths",
      created: new Date(clock.now()).toISOString(),
    })
    const statusText = formatSnapshot(snapshotOf(state, runDir, clock.now()))
    expect(statusText).toContain("question s1 Pick one")
    expect(statusText).toContain("question s1 context two paths")
    expect(statusText.split("\n").some((line) => line === "one" || line === "paths")).toBe(false)

    state.steps.s1.status = "failed"
    state.steps.s1.summary = "line one\nline two"
    const failedText = formatSnapshot(snapshotOf(state, runDir, clock.now()))
    expect(failedText).toContain("failed s1 implement summary line one line two reason")

    const stepsText = formatSteps("run-x", [
      {
        id: "s1",
        verb: "implement",
        status: "failed",
        attempts: 1,
        retries: 0,
        summary: "line one\nline two",
        findings: "gap one\ngap two",
        question: { text: "Pick\none", context: "two\npaths" },
      },
    ])
    expect(stepsText).toContain("step s1 summary line one line two")
    expect(stepsText).toContain("step s1 findings gap one gap two")
    expect(stepsText).toContain("step s1 question Pick one")
    expect(stepsText).toContain("step s1 context two paths")
    expect(stepsText.split("\n").slice(1).every((line) => line.startsWith("step s1 "))).toBe(true)
  })

  test("multi-line question options and default collapse onto one line", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const deps = makeDeps(clock, new FakeChild())
    const specPath = writeSpec(repo, SINGLE)
    const { runDir } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: null,
      deps,
    })
    const state = readState(runDir) as RunState
    state.steps.s1.status = "parked"
    writeQuestion(runDir, {
      id: "s1",
      step: "s1",
      question: "Pick",
      options: ["a\nb", "c"],
      default: "x\ny",
      context: "ctx",
      created: new Date(clock.now()).toISOString(),
    })
    const statusText = formatSnapshot(snapshotOf(state, runDir, clock.now()))
    expect(statusText).toContain("question s1 options a b, c")
    expect(statusText).toContain("question s1 default x y")
    expect(statusText.split("\n").some((line) => line === "b, c" || line === "y")).toBe(false)

    const stepsText = formatSteps("run-x", [
      {
        id: "s1",
        verb: "implement",
        status: "parked",
        attempts: 1,
        retries: 0,
        question: { text: "Pick", options: ["a\nb", "c"], default: "x\ny", context: "ctx" },
      },
    ])
    expect(stepsText).toContain("step s1 options a b, c")
    expect(stepsText).toContain("step s1 default x y")
    expect(stepsText.split("\n").slice(1).every((line) => line.startsWith("step s1 "))).toBe(true)
  })
})

describe("filtered logs", () => {
  async function logFixture(lines: string[]) {
    const repo = tempRepo()
    const clock = new FakeClock()
    const deps = makeDeps(clock, new FakeChild())
    const specPath = writeSpec(repo, SINGLE)
    const { runId, runDir } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: null,
      deps,
    })
    writeFileSync(logPath(runDir), `${lines.join("\n")}\n`)
    return { repo, deps, runId }
  }

  test("a filter runs over the whole log before the tail, and the default stays the raw tail", async () => {
    const early = JSON.stringify({ event: "return", step: "s1", marker: "early-match" })
    const noise = Array.from({ length: 70 }, (_, index) =>
      JSON.stringify({ event: "noise", index }),
    )
    const { repo, deps, runId } = await logFixture([early, ...noise])
    const service = makeService(deps, repo)

    const unfiltered = service.logs({ run: runId, repo })
    expect(unfiltered).toHaveLength(50)
    expect(unfiltered.join("\n")).not.toContain("early-match")

    const filtered = service.logs({ run: runId, step: "s1", event: "return", repo })
    expect(filtered).toHaveLength(1)
    expect(filtered[0]).toContain("early-match")
  })

  test("a non-object or malformed line is skipped by the filter without throwing", async () => {
    const match = JSON.stringify({ event: "return", step: "s1", marker: "kept" })
    const { repo, deps, runId } = await logFixture([
      "null",
      "42",
      "{not json",
      match,
      "null",
    ])
    const service = makeService(deps, repo)
    const filtered = service.logs({ run: runId, step: "s1", event: "return", repo })
    expect(filtered).toEqual([match])
  })

  test("--tail limits the matching lines after the filter", async () => {
    const matches = [1, 2, 3].map((index) =>
      JSON.stringify({ event: "return", step: "s1", index }),
    )
    const noise = Array.from({ length: 60 }, (_, index) =>
      JSON.stringify({ event: "noise", index }),
    )
    const { repo, deps, runId } = await logFixture([matches[0], ...noise, matches[1], matches[2]])
    const service = makeService(deps, repo)

    const lastTwo = service.logs({ run: runId, step: "s1", event: "return", tail: 2, repo })
    expect(lastTwo).toHaveLength(2)
    expect(lastTwo[0]).toContain('"index":2')
    expect(lastTwo[1]).toContain('"index":3')
  })
})

describe("honest stats failures", () => {
  test("failed returns are not completed and every named failure event counts once", () => {
    const lines = [
      { event: "dispatch", step: "s1", attempt: 1, verb: "implement" },
      {
        event: "return",
        step: "s1",
        attempt: 1,
        verb: "implement",
        status: "failed",
        durationMs: 5_000,
      },
      { event: "dispatch", step: "s2", attempt: 1, verb: "implement" },
      {
        event: "return",
        step: "s2",
        attempt: 1,
        verb: "implement",
        status: "ok",
        durationMs: 60_000,
      },
      { event: "return_missing", step: "s3", verb: "audit", attempt: 1 },
      {
        event: "command_failed",
        step: "s4",
        verb: "command",
        attempt: 1,
        reason: "command cwd unavailable",
      },
      {
        event: "command_failed",
        step: "s5",
        verb: "command",
        attempt: 1,
        reason: "command shell unavailable",
      },
      {
        event: "command_kill_failed",
        step: "s6",
        verb: "command",
        attempt: 1,
        reason: "operator",
        code: 1,
      },
      { event: "dispatch_failed", step: "s7", class: "driver_error" },
      { event: "lane_failed", step: "s8", lane: "s8", error: "boom" },
      { event: "fold_failed", step: "s9", lane: "s9", error: "boom" },
      { event: "lane_fold_failed", lane: "s10", error: "boom" },
      { event: "fold_resolver_failed", step: "s11", lane: "s11", outcome: "failed" },
      { event: "fail_fast", step: "s12", class: "fail_fast" },
    ].map((entry) => JSON.stringify(entry))
    const rows = aggregateStats(lines)
    expect(rows.map((row) => row.verb)).toEqual(["implement", "audit", "command"])

    const implement = rows.find((row) => row.verb === "implement")
    expect(implement?.count).toBe(1)
    expect(implement?.p50).toBe(1)
    expect(implement?.failed).toBe(1)
    expect(implement?.reason).toBeNull()

    const audit = rows.find((row) => row.verb === "audit")
    expect(audit?.count).toBe(0)
    expect(audit?.failed).toBe(1)
    expect(audit?.reason).toBeNull()

    const command = rows.find((row) => row.verb === "command")
    expect(command?.count).toBe(0)
    expect(command?.failed).toBe(3)
    expect(command?.reason).toBe("command shell unavailable")

    expect(summaryLine(rows)).toContain("implement count 1 p50 1 failed 1")
    expect(summaryLine(rows)).toContain("command failed 3")
  })
})
