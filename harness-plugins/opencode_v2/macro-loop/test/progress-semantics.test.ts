import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { writeJsonAtomic } from "../src/atomic.js"
import { classify } from "../src/error-policy.js"
import { createRegistry, entryOf, formatRegistryDetail } from "../src/registry.js"
import { startRun } from "../src/run.js"
import { formatSnapshot, snapshotOf } from "../src/snapshot.js"
import { readState, type RunState } from "../src/state.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"

const REPEAT = `macro repeat-two
repeat max_rounds=2 on_unmet stop
  step implement tasks/alpha.md
  step audit tasks/alpha.md
until audit_stamped
`

const LINEAR = `macro linear
step implement tasks/a.md
step implement tasks/b.md
step implement tasks/c.md
step implement tasks/d.md
step implement tasks/e.md
`

async function boot(source: string) {
  const clock = new FakeClock()
  const deps = makeDeps(clock, new FakeChild())
  const repo = tempRepo()
  const specPath = writeSpec(repo, source)
  const { runDir } = await startRun({
    specPath,
    repo,
    agent: "build",
    originSessionID: "origin-1",
    deps,
  })
  const state = readState(runDir) as RunState
  return { runDir, state, clock }
}

describe("progress semantics over a repeat-block run", () => {
  test("reports terminal counts, current verb with elapsed/bound, bounded failure summary, bounded registry class, and the repeat-round label", async () => {
    const { runDir, state, clock } = await boot(REPEAT)
    const longSummary = `line one\nline two ${"x".repeat(300)}`
    const [first, second, third, fourth] = state.instances
    expect(state.instances).toHaveLength(4)
    expect(third.repeat?.round).toBe(2)
    state.steps[first.id].status = "done"
    state.steps[second.id].status = "skipped"
    state.steps[third.id].status = "failed"
    state.steps[third.id].summary = longSummary
    state.steps[third.id].classifierInput = "tool aborted by user"
    state.steps[fourth.id].status = "dispatched"
    state.steps[fourth.id].dispatchedAt = clock.now() - 5_000

    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.loopIteration).toBe(2)
    expect(snapshot.loopRange).toEqual({ start: 2, size: 2 })
    expect(snapshot.currentWorkItem).toBeNull()
    expect(snapshot.progress.completed).toBe(1)
    expect(snapshot.progress.skipped).toBe(1)
    expect(snapshot.progress.failed).toBe(1)
    expect(snapshot.progress.currentVerb).toBe(fourth.verb)
    expect(snapshot.progress.currentVerb).toBe("audit")
    expect(snapshot.progress.elapsedMs).toBe(5_000)
    expect(snapshot.progress.boundMs).toBe(fourth.boundMs)

    const lastFailure = snapshot.progress.lastFailure
    expect(lastFailure?.stepId).toBe(third.id)
    expect(lastFailure?.summary.startsWith("line one line two x")).toBe(true)
    expect(lastFailure?.summary.length).toBe(200)
    expect(lastFailure?.summary.endsWith("…")).toBe(true)
    expect(lastFailure?.summary).not.toContain("\n")
    // The snapshot reason comes from `StepRecord.summary`, not classifierInput.
    expect(lastFailure?.summary).not.toContain("tool aborted")

    const statusText = formatSnapshot(snapshot)
    expect(statusText).toContain("iteration 2 · step 2/2")
    expect(statusText).toContain("progress completed 1 skipped 1 failed 1")
    expect(statusText).toContain("work item none")
    expect(statusText).toContain(`last failure ${third.id} line one line two x`)

    const entry = entryOf({
      runDir,
      state,
      now: clock.now(),
      source: "registry",
      heartbeatAt: null,
      pid: null,
    })
    expect(entry.loopIteration).toBe(2)
    expect(entry.loopRange).toEqual({ start: 2, size: 2 })
    expect(entry.currentWorkItem).toBeNull()
    expect(entry.progress).toEqual({
      completed: 1,
      skipped: 1,
      failed: 1,
      currentVerb: "audit",
      elapsedMs: 5_000,
      boundMs: fourth.boundMs,
      lastFailure: { stepId: third.id, errorClass: "redispatch" },
    })
    expect(entry.progress?.lastFailure?.errorClass).toBe(
      classify(state.steps[third.id].classifierInput ?? "").response,
    )
    const serialized = JSON.stringify(entry)
    expect(serialized).not.toContain("line one")
    expect(serialized).not.toContain("tool aborted")

    const detail = formatRegistryDetail({ ...entry, liveness: "live" }, clock.now())
    expect(detail).toContain("iteration 2 · step 2/2")
    expect(detail).toContain("progress completed 1 skipped 1 failed 1")
    expect(detail).toContain(`last failure ${third.id} redispatch`)
    expect(detail).toContain("work item none")
    expect(detail).not.toContain("line one")
  })
})

describe("progress semantics over a linear run", () => {
  test("reports terminal counts, current verb with elapsed/bound, the highest-instance-index failure, and the flat step label", async () => {
    const { runDir, state, clock } = await boot(LINEAR)
    state.steps.s1.status = "done"
    state.steps.s2.status = "skipped"
    state.steps.s3.status = "failed"
    state.steps.s3.summary = "first failure"
    state.steps.s4.status = "failed"
    state.steps.s4.summary = "second failure"
    state.steps.s4.classifierInput = 'No tool named "search"'
    state.steps.s5.status = "dispatched"
    state.steps.s5.dispatchedAt = clock.now() - 3_000
    // Key order diverges from instance order; the last failure must follow instances.
    state.steps = {
      s5: state.steps.s5,
      s4: state.steps.s4,
      s3: state.steps.s3,
      s2: state.steps.s2,
      s1: state.steps.s1,
    }

    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.loopIteration).toBeUndefined()
    expect(snapshot.loopRange).toBeUndefined()
    expect(snapshot.currentWorkItem).toBeNull()
    expect(snapshot.progress.completed).toBe(1)
    expect(snapshot.progress.skipped).toBe(1)
    expect(snapshot.progress.failed).toBe(2)
    expect(snapshot.progress.currentVerb).toBe("implement")
    expect(snapshot.progress.elapsedMs).toBe(3_000)
    expect(snapshot.progress.boundMs).toBe(state.instances[4].boundMs)
    expect(snapshot.progress.lastFailure).toEqual({
      stepId: "s4",
      summary: "second failure",
    })

    const statusText = formatSnapshot(snapshot)
    expect(statusText).toContain("step 5/5")
    expect(statusText).toContain("progress completed 1 skipped 1 failed 2")
    expect(statusText).toContain("work item none")
    expect(statusText).toContain("last failure s4 second failure")

    const entry = entryOf({
      runDir,
      state,
      now: clock.now(),
      source: "registry",
      heartbeatAt: null,
      pid: null,
    })
    expect(entry.progress).toEqual({
      completed: 1,
      skipped: 1,
      failed: 2,
      currentVerb: "implement",
      elapsedMs: 3_000,
      boundMs: state.instances[4].boundMs,
      lastFailure: { stepId: "s4", errorClass: "fail_fast" },
    })
    expect(entry.progress?.lastFailure?.errorClass).toBe(
      classify(state.steps.s4.classifierInput ?? "").response,
    )
    expect(entry.progress?.lastFailure?.errorClass).not.toBe(
      classify(state.steps.s4.summary ?? "").response,
    )

    const detail = formatRegistryDetail({ ...entry, liveness: "live" }, clock.now())
    expect(detail).toContain("step 5/5")
    expect(detail).toContain("progress completed 1 skipped 1 failed 2")
    expect(detail).toContain("last failure s4 fail_fast")
    expect(detail).toContain("work item none")
    expect(detail).not.toContain("second failure")
  })

  test("a run with no failures reports zero and no reason or class, and abandoned records count in none", async () => {
    const { runDir, state, clock } = await boot(LINEAR)
    state.steps.s1.status = "done"
    state.steps.s2.status = "abandoned"
    state.steps.s3.status = "dispatched"
    state.steps.s3.dispatchedAt = clock.now() - 1_000

    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.progress.completed).toBe(1)
    expect(snapshot.progress.skipped).toBe(0)
    expect(snapshot.progress.failed).toBe(0)
    expect(snapshot.progress.lastFailure).toBeNull()
    expect(formatSnapshot(snapshot)).toContain("progress completed 1 skipped 0 failed 0")
    expect(formatSnapshot(snapshot)).not.toContain("last failure")

    const entry = entryOf({
      runDir,
      state,
      now: clock.now(),
      source: "registry",
      heartbeatAt: null,
      pid: null,
    })
    expect(entry.progress?.completed).toBe(1)
    expect(entry.progress?.skipped).toBe(0)
    expect(entry.progress?.failed).toBe(0)
    expect(entry.progress?.lastFailure).toBeNull()
    const detail = formatRegistryDetail({ ...entry, liveness: "live" }, clock.now())
    expect(detail).toContain("progress completed 1 skipped 0 failed 0")
    expect(detail).not.toContain("last failure")
  })

  test("a stored entry written before currentWorkItem existed reads it as explicit null", () => {
    const dir = mkdtempSync(join(tmpdir(), "macro-loop-progress-"))
    writeJsonAtomic(join(dir, "legacy.json"), {
      version: 1,
      runId: "legacy",
      status: "running",
      repo: "/repo",
      repoRoot: "/repo",
      runDir: "/repo/.macro-loop/legacy",
      active: true,
      currentStep: null,
      openQuestions: [],
    })
    const entries = createRegistry(dir).read()
    expect(entries).toHaveLength(1)
    expect(entries[0].currentWorkItem).toBeNull()
    expect(JSON.stringify(entries[0])).toContain('"currentWorkItem":null')
  })
})
