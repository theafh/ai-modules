import { describe, expect, test } from "bun:test"
import { writeJsonAtomic } from "../src/atomic.js"
import { usageTokens } from "../src/deps.js"
import { startRun } from "../src/run.js"
import { controlPath, readLog, readState, statePath, type RunState } from "../src/state.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"

async function boot(source: string) {
  const repo = tempRepo()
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

function event(runDir: string, name: string, step?: string): Record<string, unknown> | undefined {
  return entries(runDir).find(
    (entry) => entry.event === name && (step === undefined || entry.step === step),
  )
}

describe("one token quantity", () => {
  test("sums every category and counts an unreported one as 0", () => {
    expect(
      usageTokens({
        input: 10,
        output: 20,
        reasoning: 30,
        cache: { read: 40, write: 50 },
      }),
    ).toBe(150)
    expect(usageTokens({ input: 10, output: 20 })).toBe(30)
    expect(usageTokens({ input: 10, cache: { read: 5 } })).toBe(15)
    expect(usageTokens(null)).toBe(0)
    expect(usageTokens({ input: Number.NaN, output: 7 })).toBe(7)
  })
})

describe("measured usage", () => {
  test("a return records the measured number, not the mailbox self-report, in both totals", async () => {
    const { runDir, deps, child } = await boot(`macro tokens
step implement tasks/alpha.md
`)
    child.usageOf = () => 120
    child.reply = () => ({ status: "ok", summary: "ok", tokens: 7 })
    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.tokens).toBe(120)
    expect(state.spentTokens).toBe(120)
    expect(state.consumed.tokens).toBe(120)

    const returned = event(runDir, "return", "s1")
    expect(returned?.tokens).toBe(120)
    expect(returned?.tokenSource).toBe("measured")
  })

  test("an interrupted child's usage is counted before the step is retried", async () => {
    const { runDir, deps, child, clock } = await boot(`macro overrun
step implement tasks/alpha.md bound=1s
`)
    child.reply = () => null
    child.usageOf = () => 40
    await tick(runDir, deps)
    clock.advance(1_500)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    // The same tick retries: the record is back in flight on a new session.
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.retries).toBe(1)
    expect(state.spentTokens).toBe(40)
    expect(state.consumed.tokens).toBe(40)

    const lost = event(runDir, "bound_overrun", "s1")
    expect(lost?.tokens).toBe(40)
    expect(lost?.tokenSource).toBe("measured")
  })

  test("a second overrun counts the failed attempt before the record fails", async () => {
    const { runDir, deps, child, clock } = await boot(`macro overrun
step implement tasks/alpha.md bound=1s
`)
    child.reply = () => null
    child.usageOf = () => 30
    await tick(runDir, deps)
    clock.advance(1_500)
    await tick(runDir, deps)
    clock.advance(1_500)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(state.steps.s1.status).toBe("failed")
    expect(state.spentTokens).toBe(60)
    expect(state.consumed.tokens).toBe(60)
  })

  test("an idle child with no return counts its measured usage into the failed step", async () => {
    const { runDir, deps, child, clock } = await boot(`macro tokens
step implement tasks/alpha.md bound=8h on_error skip
`)
    child.reply = () => null
    child.usageOf = () => 88
    await tick(runDir, deps)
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

    // The first grace window only nudges; the usage is counted at the failure.
    clock.advance(61_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.spentTokens).toBe(0)

    clock.advance(61_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("skipped")
    expect(state.steps.s1.tokens).toBe(88)
    expect(state.spentTokens).toBe(88)
    expect(state.consumed.tokens).toBe(88)
  })
})

describe("self-report fallback", () => {
  test("an unreadable session falls back to the mailbox and the run completes", async () => {
    const { runDir, deps, child } = await boot(`macro fallback
step implement tasks/alpha.md
`)
    child.usageOf = () => null
    child.reply = () => ({ status: "ok", summary: "ok", tokens: 9 })
    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    expect(state.steps.s1.tokens).toBe(9)
    expect(state.spentTokens).toBe(9)
    expect(state.consumed.tokens).toBe(9)
    expect(event(runDir, "return", "s1")?.tokenSource).toBe("self_report")
  })

  test("a non-numeric self-report never reaches the accumulator", async () => {
    const { runDir, deps, child } = await boot(`macro strings
step implement tasks/alpha.md
step implement tasks/beta.md
`)
    child.usageOf = () => null
    let attempt = 0
    child.reply = () => {
      attempt += 1
      // A child that writes a string where the contract asks for a number.
      const tokens = attempt === 1 ? ("12" as unknown as number) : 5
      return { status: "ok", summary: "ok", tokens }
    }
    await tick(runDir, deps)
    await tick(runDir, deps)
    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    expect(typeof state.spentTokens).toBe("number")
    // The string contributes nothing and never concatenates; the number does.
    expect(state.spentTokens).toBe(5)
    expect(state.consumed.tokens).toBe(5)
  })
})

describe("monotonic total beside the budget window", () => {
  test("a budget-stop resume keeps the run total and clears only the window", async () => {
    const { runDir, deps, child, clock } = await boot(`macro budgeted
budget tokens=100
step implement tasks/alpha.md
step implement tasks/beta.md
`)
    child.usageOf = (sessionID) => (sessionID === "child-1" ? 100 : 0)
    await tick(runDir, deps)
    await tick(runDir, deps)

    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.run.status).toBe("paused")
    expect(state.run.stopReason).toBe("budget")
    expect(state.spentTokens).toBe(100)
    expect(state.consumed.tokens).toBe(100)

    writeJsonAtomic(controlPath(runDir), { verb: "resume", at: new Date().toISOString() })
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps.s2.status).toBe("dispatched")
    expect(state.spentTokens).toBe(100)
    expect(state.consumed.tokens).toBe(0)
    expect(clock.now()).toBeGreaterThan(0)
  })
})

describe("attempts outside a mailbox return", () => {
  test("an operator stop counts the running child's usage before abandoning it", async () => {
    const { runDir, deps, child, clock } = await boot(`macro stopped
step implement tasks/alpha.md
`)
    child.reply = () => null
    child.usageOf = () => 55
    await tick(runDir, deps)
    writeJsonAtomic(controlPath(runDir), { verb: "stop", at: new Date(clock.now()).toISOString() })
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("abandoned")
    expect(state.spentTokens).toBe(55)
    const stopped = event(runDir, "stop", "s1")
    expect(stopped?.tokens).toBe(55)
    expect(stopped?.tokenSource).toBe("measured")
  })

  test("a prompt failure counts the created session's usage before the record fails", async () => {
    const { runDir, deps, child } = await boot(`macro prompt-fails
step implement tasks/alpha.md
`)
    child.usageOf = () => 25
    child.failPrompt = "some unrelated provider failure"
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(state.spentTokens).toBe(25)
    const failed = event(runDir, "dispatch_failed", "s1")
    expect(failed?.tokens).toBe(25)
    expect(failed?.tokenSource).toBe("measured")
  })
})

describe("count each session once", () => {
  test("a late mailbox moved aside is counted only when its session was never measured", async () => {
    const { runDir, deps, child, clock } = await boot(`macro late
step implement tasks/alpha.md bound=1s
step implement tasks/beta.md bound=1s
`)
    const usage: Record<string, number | null> = {
      "child-1": 100,
      "child-2": 50,
      "child-3": null,
      "child-4": 5,
    }
    const late: Record<string, number> = { "child-1": 999, "child-3": 40 }
    child.usageOf = (sessionID) => usage[sessionID] ?? null
    // The interrupted attempt writes its mailbox as `interrupt` is called, so the
    // retry dispatch in the same tick moves that mailbox aside.
    child.onInterrupt = (sessionID) => {
      const dispatch = child.dispatches.find((candidate) => candidate.sessionID === sessionID)
      const tokens = late[sessionID]
      if (!dispatch || tokens === undefined) return
      writeJsonAtomic(dispatch.mailboxPath, {
        step: dispatch.stepId,
        session: sessionID,
        status: "ok",
        summary: "late",
        artifacts: [],
        tokens,
      })
    }
    const attempts = new Map<string, number>()
    child.reply = (context) => {
      const n = (attempts.get(context.stepId) ?? 0) + 1
      attempts.set(context.stepId, n)
      return n === 1 ? null : { status: "ok", summary: "ok" }
    }

    await tick(runDir, deps)
    clock.advance(1_500)
    await tick(runDir, deps)
    await tick(runDir, deps)
    clock.advance(1_500)
    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    // 100 measured at overrun + 50 measured at return + 40 from the unmeasured
    // attempt's late mailbox + 5 measured at return. The 999 self-report of a
    // session already counted at overrun never lands.
    expect(state.spentTokens).toBe(195)
    expect(state.consumed.tokens).toBe(195)
  })
})

describe("log sources", () => {
  test("return, bound_overrun, stop, and dispatch_failed name a source and carry the number", async () => {
    const returned = await boot(`macro source
step implement tasks/alpha.md
`)
    returned.child.usageOf = () => 12
    await tick(returned.runDir, returned.deps)
    await tick(returned.runDir, returned.deps)
    const returnLine = event(returned.runDir, "return", "s1")
    expect(typeof returnLine?.tokens).toBe("number")
    expect(returnLine?.tokenSource).toBe("measured")

    const lost = await boot(`macro source
step implement tasks/alpha.md bound=1s
`)
    lost.child.reply = () => null
    lost.child.usageOf = () => 8
    await tick(lost.runDir, lost.deps)
    lost.clock.advance(1_500)
    await tick(lost.runDir, lost.deps)
    const lostLine = event(lost.runDir, "bound_overrun", "s1")
    expect(lostLine?.tokens).toBe(8)
    expect(lostLine?.tokenSource).toBe("measured")

    const stopped = await boot(`macro source
step implement tasks/alpha.md
`)
    stopped.child.reply = () => null
    stopped.child.usageOf = () => 4
    await tick(stopped.runDir, stopped.deps)
    writeJsonAtomic(controlPath(stopped.runDir), { verb: "stop", at: "2023-11-14T22:13:20.000Z" })
    await tick(stopped.runDir, stopped.deps)
    const stopLine = event(stopped.runDir, "stop", "s1")
    expect(typeof stopLine?.tokens).toBe("number")
    expect(stopLine?.tokenSource).toBe("measured")

    const failed = await boot(`macro source
step implement tasks/alpha.md
`)
    failed.child.failCreate = 'No tool named "search"'
    await tick(failed.runDir, failed.deps)
    const failedLine = event(failed.runDir, "dispatch_failed", "s1")
    expect(typeof failedLine?.tokens).toBe("number")
    expect(failedLine?.tokenSource).toBe("unreadable")
  })
})

describe("budget total survives a restart", () => {
  test("spentTokens round-trips through state.json", async () => {
    const { runDir, deps, child } = await boot(`macro persisted
step implement tasks/alpha.md
`)
    child.usageOf = () => 33
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.spentTokens).toBe(33)
    // A restart reads the same file through `readState` and sees the total.
    const reloaded = readState(runDir) as RunState
    expect(reloaded.spentTokens).toBe(33)
    expect(reloaded.countedSessions).toContain("child-1")
  })
})

describe("nested and post-return accounting", () => {
  const ACTIVE = {
    outcome: null,
    idleAt: null,
    busyAt: null,
    background: false,
    backgroundObserved: true,
    liveDescendant: false,
    idleError: null,
  }

  test("a return and spentTokens include nested subagent session usage", async () => {
    const { runDir, deps, child } = await boot(`macro nested
step implement tasks/alpha.md
`)
    child.childrenOf = (sessionID) =>
      sessionID === "child-1"
        ? ["child-1-a"]
        : sessionID === "child-1-a"
          ? ["child-1-b"]
          : []
    child.usageOf = (sessionID) =>
      sessionID === "child-1" ? 100 : sessionID === "child-1-a" ? 20 : sessionID === "child-1-b" ? 5 : null
    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.tokens).toBe(125)
    expect(state.spentTokens).toBe(125)
    expect(state.consumed.tokens).toBe(125)
    const returned = event(runDir, "return", "s1")
    expect(returned?.tokens).toBe(125)
  })

  test("usage accrued after a return is read adds only the delta once", async () => {
    const { runDir, deps, child } = await boot(`macro post
step implement tasks/alpha.md
`)
    let usage = 100
    child.usageOf = () => usage
    child.stateOf = () => ACTIVE
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    // The counted child is still active, so the run stays open to re-measure it.
    expect(state.run.status).toBe("running")
    expect(state.spentTokens).toBe(100)

    usage = 130
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.spentTokens).toBe(130)
    expect(state.consumed.tokens).toBe(130)

    // Once the session is inactive the tick completes, re-reading the same
    // 130 and adding nothing a second time.
    child.stateOf = () => ({ ...ACTIVE, idleAt: 1, busyAt: 0 })
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    expect(state.spentTokens).toBe(130)
    expect(state.consumed.tokens).toBe(130)
  })

  test("a terminal outcome with null times does not keep the run open", async () => {
    const { runDir, deps, child } = await boot(`macro settled
step implement tasks/alpha.md
`)
    child.usageOf = () => 100
    child.stateOf = () => ({
      ...ACTIVE,
      outcome: "succeeded" as const,
      idleAt: null,
      busyAt: null,
      liveDescendant: false,
    })
    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.run.status).toBe("done")
  })

  test("an unreadable descendant tree does not keep the run open", async () => {
    const { runDir, deps, child } = await boot(`macro unknown-tree
step implement tasks/alpha.md
`)
    child.usageOf = () => 100
    // The session itself is settled by its outcome and idle time; only the
    // descendant read is unreadable, which is unknown rather than active.
    child.stateOf = () => ({
      ...ACTIVE,
      outcome: "succeeded" as const,
      idleAt: 1,
      busyAt: null,
      liveDescendant: null,
    })
    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.run.status).toBe("done")
  })

  test("the per-session baseline survives a state reload and counts only the delta", async () => {
    const { runDir, deps, child } = await boot(`macro baseline
step implement tasks/alpha.md
`)
    let usage = 100
    child.usageOf = () => usage
    child.stateOf = () => ACTIVE
    await tick(runDir, deps)
    await tick(runDir, deps)
    const persisted = readState(runDir) as RunState
    expect(persisted.countedTokens?.["child-1"]).toBe(100)
    // Round-trip the document through state.json before advancing the usage.
    writeJsonAtomic(statePath(runDir), persisted)

    usage = 140
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.spentTokens).toBe(140)
    expect(state.consumed.tokens).toBe(140)
    expect(state.countedTokens?.["child-1"]).toBe(140)
  })

  test("an older state seeds the baseline from its first sweep and adds nothing", async () => {
    const { runDir, deps, child } = await boot(`macro legacy
step implement tasks/alpha.md
`)
    let usage = 100
    child.usageOf = () => usage
    child.stateOf = () => ACTIVE
    await tick(runDir, deps)
    await tick(runDir, deps)
    const legacy = readState(runDir) as RunState
    delete legacy.countedTokens
    writeJsonAtomic(statePath(runDir), legacy)

    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.spentTokens).toBe(100)
    expect(state.consumed.tokens).toBe(100)
    expect(state.countedTokens?.["child-1"]).toBe(100)

    usage = 125
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.spentTokens).toBe(125)
    expect(state.consumed.tokens).toBe(125)
  })

  test("a token-budget check sees the nested and post-return total", async () => {
    const { runDir, deps, child } = await boot(`macro budgeted
budget tokens=100
step implement tasks/alpha.md
step implement tasks/beta.md
`)
    child.childrenOf = (sessionID) => (sessionID === "child-1" ? ["child-1-a"] : [])
    let descendantReads = 0
    child.usageOf = (sessionID) => {
      if (sessionID === "child-1") return 60
      if (sessionID === "child-1-a") {
        descendantReads += 1
        // The return read sees 30 (nested total 90); the post-return sweep in
        // the same tick sees 40, so the budget gate sees 60 + 40.
        return descendantReads === 1 ? 30 : 40
      }
      return null
    }
    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    expect(state.run.stopReason).toBe("budget")
    expect(state.run.stopDimension).toBe("tokens")
    expect(state.spentTokens).toBe(100)
    expect(state.consumed.tokens).toBe(100)
    expect(state.steps.s2.status).toBe("pending")
  })
})
