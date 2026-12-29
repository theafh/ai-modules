import { describe, expect, test } from "bun:test"
import { writeControl } from "../src/control.js"
import { renderPrompt } from "../src/prompt.js"
import { startRun } from "../src/run.js"
import { mailboxPath, readLog, readState, sessionMailboxPath, type RunState } from "../src/state.js"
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

function events(runDir: string, name: string): Array<Record<string, unknown>> {
  return readLog(runDir, 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry.event === name)
}

/** The bound warnings the runtime sent as prompts, in order. */
function warningPrompts(child: FakeChild): Array<{ sessionID: string; text: string }> {
  return child.prompts.filter((prompt) => prompt.text.startsWith("Bound warning:"))
}

/** A busy child: no idle read, so the warning must not depend on the liveness seam. */
const BUSY = {
  outcome: null,
  idleAt: null,
  busyAt: 0,
  background: false,
  backgroundObserved: true,
  liveDescendant: null,
  idleError: null,
} as const

const BOUNDED = `macro warn
step implement tasks/alpha.md bound=10s
`

describe("bound_warning at the bound fraction", () => {
  test("a busy dispatched child past the fraction gets one line and one prompt, still dispatched", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)
    child.stateOf = () => ({ ...BUSY, busyAt: clock.now() })

    clock.advance(7_500)
    await tick(runDir, deps)

    const warnings = events(runDir, "bound_warning")
    expect(warnings).toHaveLength(1)
    const [warning] = warnings
    expect(warning.step).toBe("s1")
    expect(warning.verb).toBe("implement")
    expect(warning.attempt).toBe(1)
    expect(warning.consumedMs).toBe(7_500)
    expect(warning.boundMs).toBe(10_000)

    const sent = warningPrompts(child)
    expect(sent).toHaveLength(1)
    expect(sent[0].sessionID).toBe(child.dispatches[0].sessionID)
    expect(sent[0].text).toContain(sessionMailboxPath(runDir, "s1", sent[0].sessionID, 1))
    expect(sent[0].text).not.toContain(mailboxPath(runDir, "s1"))

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.nudgedAt).toBeUndefined()
    expect(state.steps.s1.retries).toBe(0)
    expect(child.interrupted).toHaveLength(0)
    expect(events(runDir, "return_missing")).toHaveLength(0)
    expect(events(runDir, "bound_overrun")).toHaveLength(0)
    expect(child.dispatches).toHaveLength(1)
  })

  test("a warning prompt that throws still writes the one line and leaves the record dispatched", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)
    child.failPrompt = "session cannot be woken"

    clock.advance(7_500)
    await tick(runDir, deps)

    expect(events(runDir, "bound_warning")).toHaveLength(1)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.retries).toBe(0)
    expect(state.steps.s1.owedAction).toBeUndefined()
    expect(events(runDir, "dispatch_failed")).toHaveLength(0)
    expect(events(runDir, "bound_overrun")).toHaveLength(0)
  })

  test("a second tick past the fraction sends no second line and no second prompt", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)
    clock.advance(7_500)
    await tick(runDir, deps)
    expect(events(runDir, "bound_warning")).toHaveLength(1)

    clock.advance(500)
    await tick(runDir, deps)

    expect(events(runDir, "bound_warning")).toHaveLength(1)
    expect(warningPrompts(child)).toHaveLength(1)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
  })

  test("a child that returns before the fraction writes no warning", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => ({ status: "ok", summary: "done early" })
    await tick(runDir, deps)

    clock.advance(5_000)
    await tick(runDir, deps)

    expect(events(runDir, "bound_warning")).toHaveLength(0)
    expect(warningPrompts(child)).toHaveLength(0)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
  })

  test("an open bound pause keeps the consumed time below the fraction, so no warning fires", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatchedAt = (readState(runDir) as RunState).steps.s1.dispatchedAt as number

    // The child is blocked on a question, so its bound clock stops even though
    // the wall age since dispatch has passed the 75% fraction.
    child.pendingQuestion = true
    clock.advance(8_000)
    await tick(runDir, deps)

    expect(clock.now() - dispatchedAt).toBeGreaterThan(7_500)
    expect(events(runDir, "bound_warning")).toHaveLength(0)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.boundPausedAt).toBe(dispatchedAt)
    expect(state.steps.s1.status).toBe("dispatched")
  })

  test("a pause consumed on the tick that crosses the fraction sends no warning", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)

    // Below the fraction: no warning yet, and no open interval.
    clock.advance(7_000)
    await tick(runDir, deps)
    expect(events(runDir, "bound_warning")).toHaveLength(0)

    // The operator pause opens the excluded interval at this tick's instant, so
    // the elapsed value still charges the 7,600 ms since dispatch and would
    // satisfy the fraction check on its own.
    writeControl(runDir, "pause", clock.now())
    clock.advance(600)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    expect(state.steps.s1.boundPausedAt).toBeDefined()
    expect(events(runDir, "bound_warning")).toHaveLength(0)
    expect(warningPrompts(child)).toHaveLength(0)
    expect(state.steps.s1.status).toBe("dispatched")
  })

  test("a re-dispatched step warns again on its own attempt, once", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)

    clock.advance(7_500)
    await tick(runDir, deps)
    expect(events(runDir, "bound_warning")).toHaveLength(1)

    // The bound kills attempt 1 and the retry dispatches attempt 2 on this tick.
    clock.advance(3_000)
    await tick(runDir, deps)
    expect(events(runDir, "bound_overrun")).toHaveLength(1)
    expect(child.dispatches).toHaveLength(2)

    clock.advance(7_500)
    await tick(runDir, deps)

    const warnings = events(runDir, "bound_warning")
    expect(warnings).toHaveLength(2)
    expect(warnings[1].attempt).toBe(2)
    expect(warnings[1].step).toBe("s1")
    expect(warningPrompts(child)).toHaveLength(2)
    expect(warningPrompts(child)[1].sessionID).toBe(child.dispatches[1].sessionID)

    clock.advance(500)
    await tick(runDir, deps)
    expect(events(runDir, "bound_warning")).toHaveLength(2)
    expect(warningPrompts(child)).toHaveLength(2)
  })
})

describe("the no-sleep rule in the brief", () => {
  test("the non-compacted brief carries the no-sleep rule", async () => {
    const { runDir, child, deps } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)
    const state = readState(runDir) as RunState

    const text = renderPrompt({
      instance: state.instances[0],
      state,
      runDir,
      repo: state.run.repo,
      childSessionID: "child-x",
    })

    expect(text).toContain("never sleep, poll, or wait for a clock time inside a step")
  })

  test("a compacted brief grows no new rule line", async () => {
    const { runDir, child, deps } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)
    const state = readState(runDir) as RunState

    const text = renderPrompt({
      instance: state.instances[0],
      state,
      runDir,
      repo: state.run.repo,
      childSessionID: "child-x",
      compacted: true,
    })

    expect(text).toContain("This is a compacted brief")
    expect(text).not.toContain("never sleep, poll, or wait")
    expect(text).not.toContain("Bound rule:")
  })
})
