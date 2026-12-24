import { describe, expect, test } from "bun:test"
import { existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { writeControl } from "../src/control.js"
import { startRun } from "../src/run.js"
import { aggregateStats, formatStats } from "../src/stats.js"
import { checkpointPath, readLog, readState, type RunState } from "../src/state.js"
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

function entries(runDir: string): Array<Record<string, unknown>> {
  return readLog(runDir, 0).map((line) => JSON.parse(line) as Record<string, unknown>)
}

function events(runDir: string, name: string): Array<Record<string, unknown>> {
  return entries(runDir).filter((entry) => entry.event === name)
}

const BOUNDED = `macro overrun
step implement tasks/alpha.md bound=1s
`

describe("bound overrun checkpoint and resume", () => {
  test("a bound kill logs one bound_overrun with the step, attempt, and checkpoint path", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)

    clock.advance(90_000)
    await tick(runDir, deps)

    const overruns = events(runDir, "bound_overrun")
    expect(overruns).toHaveLength(1)
    const [overrun] = overruns
    expect(overrun.step).toBe("s1")
    expect(overrun.verb).toBe("implement")
    expect(overrun.attempt).toBe(1)
    expect(overrun.checkpoint).toBe(checkpointPath(runDir, "s1"))
    expect(existsSync(join(runDir, "checkpoint", "s1.json"))).toBe(true)
    // The rename leaves `lost_child` emitted nowhere.
    expect(events(runDir, "lost_child")).toHaveLength(0)
  })

  test("the retry's brief carries the prior-attempt block and the record keeps its figures", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    child.usageOf = () => 1_234
    await tick(runDir, deps)

    clock.advance(90_000)
    await tick(runDir, deps)

    const retry = child.dispatches[1]
    expect(retry).toBeDefined()
    const path = checkpointPath(runDir, "s1")
    expect(retry.text).toContain("Prior attempt:")
    expect(retry.text).toContain(path)
    expect(retry.text).toContain('verb "implement"')
    expect(retry.text).toContain("1.5 minutes")
    expect(retry.text).toContain("1234 tokens")
    expect(retry.text).toContain("do not repeat work it already completed")

    const state = readState(runDir) as RunState
    expect(state.steps.s1.priorAttempt).toEqual({
      verb: "implement",
      durationMs: 90_000,
      tokens: 1_234,
      tokenSource: "measured",
      checkpointPath: path,
      forAttempt: 2,
    })
  })

  test("the retry's brief says the token count is unreadable when usage could not be read", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    // The default fake usage read returns null, so the overrun has no measured
    // figure and the record must carry `unreadable` rather than a bare zero.
    await tick(runDir, deps)

    clock.advance(90_000)
    await tick(runDir, deps)

    const retry = child.dispatches[1]
    expect(retry).toBeDefined()
    expect(retry.text).toContain("Prior attempt:")
    expect(retry.text).toContain("an unreadable token count")
    expect(retry.text).not.toContain("0 tokens")

    const state = readState(runDir) as RunState
    expect(state.steps.s1.priorAttempt).toEqual({
      verb: "implement",
      durationMs: 90_000,
      tokens: 0,
      tokenSource: "unreadable",
      checkpointPath: checkpointPath(runDir, "s1"),
      forAttempt: 2,
    })
  })

  test("an idle child without a return still logs return_missing and writes no checkpoint", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md on_error skip
`)
    child.reply = () => null
    await tick(runDir, deps)
    const session = child.last()?.sessionID
    if (!session) throw new Error("no dispatch")
    const idleAt = clock.now()
    child.stateOf = () => ({
      outcome: "succeeded",
      idleAt,
      busyAt: null,
      background: false,
      backgroundObserved: true,
      liveDescendant: false,
      idleError: null,
    })

    clock.advance(61_000)
    await tick(runDir, deps)
    clock.advance(61_000)
    await tick(runDir, deps)

    const missing = events(runDir, "return_missing")
    expect(missing).toHaveLength(1)
    expect(missing[0].step).toBe("s1")
    expect(missing[0].session).toBe(session)
    expect(existsSync(checkpointPath(runDir, "s1"))).toBe(false)
    expect(events(runDir, "bound_overrun")).toHaveLength(0)
  })

  test("a re-dispatch after the bound retry carries no prior-attempt block", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=1s on_error retry(2)
`)
    // Attempt 1 is withheld; attempt 2 (the bound retry) returns failed, so the
    // policy retries a third time without a new overrun.
    child.reply = (context) =>
      context.index === 1 ? { status: "failed", summary: "boom" } : null
    await tick(runDir, deps)

    clock.advance(90_000)
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).toContain("Prior attempt:")

    // Settle the bound retry's failed return; the policy queues attempt 3 behind
    // its backoff, so advance past it and dispatch.
    await tick(runDir, deps)
    clock.advance(200_000)
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(3)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.attempts).toBe(3)
    expect(child.dispatches[2].text).not.toContain("Prior attempt:")
  })

  test("a failed checkpoint write logs checkpoint_failed and still dispatches the retry", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)
    // A regular file where the checkpoint directory belongs makes the write fail.
    writeFileSync(join(runDir, "checkpoint"), "not a directory\n")

    clock.advance(90_000)
    await tick(runDir, deps)

    const failed = events(runDir, "checkpoint_failed")
    expect(failed).toHaveLength(1)
    expect(failed[0].step).toBe("s1")
    expect(typeof failed[0].reason).toBe("string")

    const overrun = events(runDir, "bound_overrun")[0]
    expect(overrun.checkpoint).toBeUndefined()

    const state = readState(runDir) as RunState
    expect(state.steps.s1.priorAttempt).toBeUndefined()
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).not.toContain("Prior attempt:")
  })
})

describe("lost-return grace on the pause-excluded bound clock", () => {
  function idleAt(at: number) {
    return () => ({
      outcome: "succeeded" as const,
      idleAt: at,
      busyAt: null,
      background: false,
      backgroundObserved: true,
      liveDescendant: false,
      idleError: null,
    })
  }

  test("a budget pause past the raw bound still lets the grace path nudge an idle child", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error skip
`)
    child.reply = () => null
    await tick(runDir, deps)
    const session = child.last()?.sessionID
    if (!session) throw new Error("no dispatch")
    const dispatchedAt = (readState(runDir) as RunState).steps.s1.dispatchedAt as number

    // Spend one grace window in flight, then pause before the bound matters.
    clock.advance(61_000)
    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    // A nine-hour pause pushes raw wall-clock age past the 8h bound while the
    // pause-excluded elapsed stays at one grace window.
    clock.advance(9 * 60 * 60 * 1000)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("paused")

    child.stateOf = idleAt(dispatchedAt)
    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(clock.now() - dispatchedAt).toBeGreaterThan(8 * 60 * 60 * 1000)
    expect(state.steps.s1.status).toBe("dispatched")
    const nudges = events(runDir, "return_nudged")
    expect(nudges).toHaveLength(1)
    expect(nudges[0].step).toBe("s1")
    expect(nudges[0].session).toBe(session)
    expect(events(runDir, "bound_overrun")).toHaveLength(0)
  })

  test("a bound shorter than the grace keeps its own branch while a pause holds elapsed under the bound", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=30s on_error skip
`)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatchedAt = (readState(runDir) as RunState).steps.s1.dispatchedAt as number
    child.stateOf = idleAt(dispatchedAt)

    // Ten seconds of pause-excluded elapsed, then a ninety-second pause that
    // pushes raw age past RETURN_GRACE_MS while elapsed stays under the 30s bound.
    clock.advance(10_000)
    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    clock.advance(90_000)
    await tick(runDir, deps)
    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    let state = readState(runDir) as RunState
    expect(clock.now() - dispatchedAt).toBeGreaterThan(60_000)
    expect(state.steps.s1.status).toBe("dispatched")
    expect(events(runDir, "return_nudged")).toHaveLength(0)
    expect(events(runDir, "return_missing")).toHaveLength(0)
    expect(events(runDir, "bound_overrun")).toHaveLength(0)
    expect(child.dispatches).toHaveLength(1)

    // Past the bound, the step takes the bound branch and retries.
    clock.advance(25_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    const overruns = events(runDir, "bound_overrun")
    expect(overruns).toHaveLength(1)
    expect(overruns[0].step).toBe("s1")
    expect(overruns[0].retries).toBe(1)
    expect(state.steps.s1.retries).toBe(1)
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)
  })

  test("pause-excluded elapsed above the bound keeps the grace branch off", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=1s on_error skip
`)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatchedAt = (readState(runDir) as RunState).steps.s1.dispatchedAt as number
    child.stateOf = idleAt(dispatchedAt)

    clock.advance(90_000)
    await tick(runDir, deps)

    expect(events(runDir, "return_nudged")).toHaveLength(0)
    expect(events(runDir, "return_missing")).toHaveLength(0)
    expect(events(runDir, "bound_overrun")).toHaveLength(1)
  })
})

describe("macro_stats over a bound overrun", () => {
  test("a bound_overrun counts in the verb's lost count and lostDurations", () => {
    const lines = [
      JSON.stringify({ event: "dispatch", step: "s1", verb: "implement", attempt: 1 }),
      JSON.stringify({ event: "bound_overrun", step: "s1", verb: "implement", attempt: 1, durationMs: 5_400_000 }),
    ]
    const rows = aggregateStats(lines)
    const implement = rows.find((row) => row.verb === "implement")
    expect(implement?.lost).toBe(1)
    expect(implement?.lostDurations).toEqual([90])
    expect(formatStats("run-1", rows)).toContain("implement count 0 p50 no completed steps p95 no completed steps max no completed steps lost 1 lostDurations 90.0")
  })

  test("a log written before the rename still reports its lost_child overrun", () => {
    const lines = [
      JSON.stringify({ event: "dispatch", step: "s1", verb: "audit", attempt: 1 }),
      JSON.stringify({ event: "lost_child", step: "s1", verb: "audit", attempt: 1, durationMs: 600_000 }),
    ]
    const rows = aggregateStats(lines)
    expect(rows.find((row) => row.verb === "audit")?.lost).toBe(1)
  })
})
