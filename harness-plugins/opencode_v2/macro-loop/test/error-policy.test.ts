import { describe, expect, test } from "bun:test"
import {
  BACKOFF_CEILING_MS,
  classify,
  isRetryable,
  jitter,
  jitteredBackoff,
  nextBackoff,
  type ResponseClass,
} from "../src/error-policy.js"
import {
  countDispatch,
  countFailure,
  countTokens,
  countVerified,
  emptyCounters,
  exceedsBudget,
} from "../src/budget.js"
import { DEFAULT_BUDGET } from "../src/language/ast.js"
import { readLog, readState, writeState, type RunState } from "../src/state.js"
import { childIdleError, childStateFrom } from "../src/child-state.js"
import type { ChildState } from "../src/deps.js"
import { startRun } from "../src/run.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"
import { writeJsonAtomic } from "../src/atomic.js"
import { join } from "node:path"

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

describe("classifier", () => {
  const cases: Array<[string, ResponseClass, boolean]> = [
    [
      "request-concurrency-queue: provider circuit open after repeated stalls",
      "run_backoff",
      false,
    ],
    ["CircuitOpenError: request-concurrency-queue: provider circuit open", "run_backoff", false],
    ["request-concurrency-queue: no slot within 5000ms", "run_backoff", false],
    [
      "This API key is currently in use from another IP address. Free again from 2026-12-26 11:33 (Europe/Berlin)",
      "run_backoff",
      false,
    ],
    ["session context limit exceeded", "recover_fresh", false],
    ["context window exceeded", "recover_fresh", false],
    ["failed to add tokens: request exceeds context", "recover_fresh", false],
    ["tool aborted by user", "redispatch", true],
    ["request interrupted", "redispatch", true],
    ["CHARTER.md is protected; ask the operator", "escalate", false],
    ['No tool named "search"', "fail_fast", false],
    ["agent: Missing key", "driver_error", false],
    ["some unrelated provider failure", "policy", false],
  ]

  for (const [message, response, retryable] of cases) {
    test(`classifies ${message}`, () => {
      const result = classify(message)
      expect(result.response).toBe(response)
      expect(result.retryable).toBe(retryable)
    })
  }

  test("is not keyed on log level text", () => {
    expect(classify("ERROR rpc handler failed").response).toBe("policy")
    expect(classify("WARN provider config missing").response).toBe("policy")
  })

  test("an unclassified failure is retryable only under on_error retry(n)", () => {
    const result = classify("some unrelated provider failure")
    expect(isRetryable(result, "stop")).toBe(false)
    expect(isRetryable(result, "skip")).toBe(false)
    expect(isRetryable(result, "retry(2)")).toBe(true)
  })

  test("a non-retryable row stays non-retryable under retry(n)", () => {
    expect(isRetryable(classify("CHARTER.md is protected"), "retry(2)")).toBe(false)
    expect(isRetryable(classify("agent: Missing key"), "retry(2)")).toBe(false)
  })
})

describe("idle error selection", () => {
  test("selects the latest idle message's error text", () => {
    const history = [
      { type: "assistant", content: [] },
      { type: "idle", outcome: "failed", error: { type: "provider", message: "no slot within 5000ms" } },
      { type: "idle", outcome: "failed", error: { type: "provider", message: "provider circuit open" } },
    ]
    expect(childIdleError(history)).toBe("provider circuit open")
  })

  test("returns null when no idle message carries an error or the history is unreadable", () => {
    expect(childIdleError(null)).toBeNull()
    expect(childIdleError([{ type: "assistant", content: [] }])).toBeNull()
    expect(
      childIdleError([
        { type: "idle", outcome: "failed", error: { type: "provider", message: "no slot within 5000ms" } },
        { type: "idle", outcome: "succeeded" },
      ]),
    ).toBeNull()
  })

  test("childStateFrom carries the idle error text and the other fields", () => {
    const history = [
      { type: "assistant", content: [] },
      { type: "idle", outcome: "failed", error: { type: "provider", message: "no slot within 5000ms" } },
    ]
    const state: ChildState = childStateFrom({
      history,
      outcome: "failed",
      idleAt: 1_000,
      busyAt: 500,
      live: false,
      hookBackground: false,
      hookObserved: true,
      marker: "clear",
    })
    expect(state).toEqual({
      outcome: "failed",
      idleAt: 1_000,
      busyAt: 500,
      background: false,
      backgroundObserved: true,
      liveDescendant: false,
      idleError: "no slot within 5000ms",
      activity: { at: null, tool: null, excerpt: "" },
    })
  })

  test("childStateFrom keeps the other fields with a null error text on a null history", () => {
    const state: ChildState = childStateFrom({
      history: null,
      outcome: "succeeded",
      idleAt: 2_000,
      busyAt: null,
      live: true,
      hookBackground: false,
      hookObserved: false,
      marker: "unknown",
    })
    expect(state).toEqual({
      outcome: "succeeded",
      idleAt: 2_000,
      busyAt: null,
      background: false,
      backgroundObserved: true,
      liveDescendant: true,
      idleError: null,
      activity: { at: null, tool: null, excerpt: "" },
    })
  })
})

describe("backoff", () => {
  test("doubles from 30s and caps at 30m", () => {
    expect(nextBackoff(1)).toBe(30_000)
    expect(nextBackoff(2)).toBe(60_000)
    expect(nextBackoff(3)).toBe(120_000)
    expect(nextBackoff(20)).toBe(BACKOFF_CEILING_MS)
  })

  test("jitter stays inside the 25% bound", () => {
    const base = nextBackoff(2)
    expect(jitter(base, () => 0)).toBe(base)
    expect(jitter(base, () => 1)).toBe(base * 1.25)
    for (const sample of [0.1, 0.5, 0.9]) {
      const value = jitteredBackoff(2, () => sample)
      expect(value).toBeGreaterThanOrEqual(base)
      expect(value).toBeLessThanOrEqual(base * 1.25)
    }
  })
})

describe("budget", () => {
  const base = {
    budget: DEFAULT_BUDGET,
    wallclockOrigin: 1_000,
    consumed: emptyCounters(),
  }

  test("a fresh run is inside its budget", () => {
    expect(exceedsBudget(base, 1_000)).toBeNull()
  })

  test("trips each dimension", () => {
    expect(
      exceedsBudget({ ...base, consumed: { ...emptyCounters(), iterations: 200 } }, 1_000),
    ).toBe("iterations")
    expect(exceedsBudget({ ...base, wallclockOrigin: 0 }, DEFAULT_BUDGET.wallclock)).toBe("wallclock")
    expect(
      exceedsBudget(
        { ...base, budget: { ...DEFAULT_BUDGET, tokens: 10 }, consumed: { ...emptyCounters(), tokens: 10 } },
        1_000,
      ),
    ).toBe("tokens")
    expect(
      exceedsBudget({ ...base, consumed: { ...emptyCounters(), consecutive_errors: 3 } }, 1_000),
    ).toBe("consecutive_errors")
  })

  test("counters have one source each", () => {
    let counters = emptyCounters()
    counters = countDispatch(counters)
    counters = countTokens(counters, undefined)
    expect(counters.iterations).toBe(1)
    expect(counters.tokens).toBe(0)
    counters = countTokens(counters, 42)
    expect(counters.tokens).toBe(42)
    counters = countFailure(counters)
    counters = countFailure(counters)
    expect(counters.consecutive_errors).toBe(2)
    counters = countVerified(counters)
    expect(counters.consecutive_errors).toBe(0)
  })
})

describe("runtime failure handling", () => {
  test("circuit-open is a run-level wait that consumes no attempt", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.failCreate = "CircuitOpenError: request-concurrency-queue: provider circuit open after repeated stalls"
    await tick(runDir, deps)

    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("pending")
    expect(state.run.status).toBe("running")
    expect(state.providerBackoffCount).toBe(1)
    expect(state.steps.s1.attempts).toBe(0)
    const wait = (state.steps.s1.backoffUntil ?? 0) - clock.now()
    expect(wait).toBeGreaterThanOrEqual(30_000)
    expect(wait).toBeLessThanOrEqual(30_000 * 1.25)

    clock.advance(1_000)
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(0)

    const until = state.steps.s1.backoffUntil ?? 0
    ;(deps.clock as FakeClock).value = until + 1
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(1)
    expect(state.steps.s1.attempts).toBe(1)
    expect(state.steps.s1.retries).toBe(0)
    expect(state.steps.s1.status).toBe("dispatched")
  })

  test("an API-key binding failure backs off without retrying or skipping", async () => {
    const message =
      "This API key is currently in use from another IP address. Free again from 2026-12-26 11:33 (Europe/Berlin)"
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md on_error retry(2) skip
`)
    child.reply = () => ({ status: "failed", summary: message })
    await tick(runDir, deps)
    await tick(runDir, deps)

    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("pending")
    expect(state.steps.s1.retries).toBe(0)
    expect(state.steps.s1.backoffUntil ?? 0).toBeGreaterThan(clock.now())
    expect(state.run.status).toBe("running")
    expect(state.consumed.consecutive_errors).toBe(0)

    // Before the deadline no dispatch happens; past it the step re-dispatches.
    clock.advance(1_000)
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)
    const until = state.steps.s1.backoffUntil ?? 0
    ;(deps.clock as FakeClock).value = until + 1
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(2)
    expect(state.steps.s1.status).toBe("dispatched")
  })

  test("three consecutive API-key binding failures keep the run running and re-dispatch", async () => {
    const message =
      "This API key is currently in use from another IP address. Free again from 2026-12-26 11:33 (Europe/Berlin)"
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md on_error retry(2) skip
`)
    child.reply = () => ({ status: "failed", summary: message })

    for (let round = 1; round <= 3; round++) {
      const before = readState(runDir) as RunState
      if (round > 1) {
        ;(deps.clock as FakeClock).value = (before.steps.s1.backoffUntil ?? 0) + 1
      }
      await tick(runDir, deps)
      await tick(runDir, deps)
      const state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("pending")
      expect(state.steps.s1.retries).toBe(0)
      expect(state.consumed.consecutive_errors).toBe(0)
      expect(state.run.status).toBe("running")
      expect(state.run.stopReason).toBeUndefined()
    }

    let state = readState(runDir) as RunState
    const until = state.steps.s1.backoffUntil ?? 0
    ;(deps.clock as FakeClock).value = until + 1
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(4)
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.run.status).toBe("running")
  })

  test("the provider backoff counter resets after a verified step", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.failCreate = "request-concurrency-queue: no slot within 5000ms"
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.providerBackoffCount).toBe(1)
    // Clear the wait and let the step verify.
    child.failCreate = null
    const until = state.steps.s1.backoffUntil ?? 0
    ;(deps.clock as FakeClock).value = until + 1
    await tick(runDir, deps)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.providerBackoffCount).toBe(0)
  })

  test("a budget stop pauses at a clean boundary and a resume re-arms it", async () => {
    const { runDir, deps, child } = await boot(`macro budgeted
budget iterations=1
step implement tasks/alpha.md
step implement tasks/beta.md
`)
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.run.status).toBe("paused")
    expect(state.run.stopReason).toBe("budget")
    expect(state.consumed.iterations).toBe(1)
    expect(child.dispatches).toHaveLength(1)

    writeJsonAtomic(join(runDir, "control"), { verb: "resume", at: new Date().toISOString() })
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.run.stopReason).toBeUndefined()
    expect(state.consumed.iterations).toBe(1)
    expect(child.dispatches).toHaveLength(2)
  })

  test("a return's tokens accumulate into the run state", async () => {
    const { runDir, deps, child } = await boot(`macro tokens
step implement tasks/alpha.md
`)
    child.reply = () => ({ status: "ok", summary: "ok", tokens: 5 })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.consumed.tokens).toBe(5)
  })

  test("a context-limit rejection recovers with a fresh, compacted brief", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.failCreate = "session context limit exceeded"
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("pending")
    expect(state.steps.s1.recoverFresh).toBe(true)

    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(1)
    expect(child.dispatches[0].text).toContain("compacted brief")
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.recoverFresh).toBe(false)
  })

  test("the tick-time agent check fails the step as a driver error", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    // The run was created without the check; a tick after the agent list
    // changed still refuses the unknown agent through the tick-time guard.
    const ticking = { ...deps, agentExists: async () => false }
    await tick(runDir, ticking)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(child.dispatches).toHaveLength(0)
    const failed = readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((entry) => entry.event === "dispatch_failed")
    expect(failed?.class).toBe("driver_error")
  })

  test("a spawn rejection is a driver error, not a retried child failure", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md on_error retry(3)
`)
    child.failCreate = "agent: Missing key 'build'"
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(state.steps.s1.retries).toBe(0)
    expect(state.steps.s1.attempts).toBe(0)
    expect(child.dispatches).toHaveLength(0)
    expect(state.run.status).toBe("stopped")
  })

  test("a job left running with no mailbox file is not marked done", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.reply = () => null
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.run.status).toBe("running")
  })

  test("on_error stop halts at the failing step", async () => {
    const { runDir, deps, child } = await boot(`macro two
step implement tasks/alpha.md on_error stop
step implement tasks/beta.md
`)
    child.reply = () => ({ status: "failed", summary: "boom" })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    expect(child.dispatches).toHaveLength(1)
  })
})

describe("question-bearing return policy", () => {
  test("a failed question-bearing return on an on_error skip step skips the item and never parks", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md on_error skip
`)
    child.reply = () => ({
      status: "failed",
      summary: "blocked",
      question: { text: "Pick one" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("skipped")
    expect(state.run.status).not.toBe("awaiting_operator")
    expect(child.dispatches).toHaveLength(1)
  })

  test("an ok question-bearing return on an on_error skip step skips the item and never parks", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md on_error skip
`)
    child.reply = () => ({
      status: "ok",
      summary: "need a decision",
      question: { text: "Pick one" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("skipped")
    expect(state.run.status).not.toBe("awaiting_operator")
    expect(child.dispatches).toHaveLength(1)
  })

  test("a failed question-bearing return on a retry(2) skip step skips without retrying or parking", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md on_error retry(2) skip
`)
    child.reply = () => ({
      status: "failed",
      summary: "blocked",
      question: { text: "Pick one" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    clock.advance(60_000)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("skipped")
    expect(state.steps.s1.retries).toBe(0)
    expect(state.run.status).not.toBe("awaiting_operator")
    expect(child.dispatches).toHaveLength(1)
  })

  test("a question-bearing return on an on_error escalate step keeps parking", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md on_error escalate
`)
    child.reply = () => ({
      status: "failed",
      summary: "blocked",
      question: { text: "Pick one" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("parked")
    expect(state.run.status).toBe("awaiting_operator")
  })

  test("a question-bearing return on an on_error stop step parks for a human answer", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md on_error stop
`)
    child.reply = () => ({
      status: "failed",
      summary: "blocked",
      question: { text: "Pick one" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("parked")
    expect(state.run.status).toBe("awaiting_operator")
  })

  test("a question-bearing return on a bare retry(n) step parks because its base policy is stop", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md on_error retry(2)
`)
    child.reply = () => ({
      status: "failed",
      summary: "blocked",
      question: { text: "Pick one" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    clock.advance(60_000)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("parked")
    expect(state.steps.s1.retries).toBe(0)
    expect(state.run.status).toBe("awaiting_operator")
    expect(child.dispatches).toHaveLength(1)
  })

  test("a question-bearing return on a skip step in a lane skips the later steps of that item", async () => {
    const repo = tempRepo({
      "a.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
    })
    const { runDir, deps, child } = await boot(`macro lane
foreach tasks(status=open) as task
  step implement $task on_error skip
  step commit $task on_error stop
end
`, repo)
    child.reply = () => ({
      status: "failed",
      summary: "blocked",
      question: { text: "Pick one" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps["s2@t1"].status).toBe("skipped")
    expect(state.steps["s3@t1"].status).toBe("skipped")
    expect(state.run.status).not.toBe("awaiting_operator")
    expect(child.dispatches).toHaveLength(1)
  })

  test("a question-bearing return on a skip step in a do iteration abandons the iteration", async () => {
    const repo = tempRepo({
      "a.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
    })
    const { runDir, deps, child } = await boot(`macro live
do tasks(status=open) as task
  step implement $task on_error skip
  step commit $task on_error stop
until no_work_left
`, repo)
    child.reply = () => ({
      status: "failed",
      summary: "blocked",
      question: { text: "Pick one" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    const records = Object.values(state.steps)
    expect(records.some((record) => record.status === "skipped")).toBe(true)
    expect(records.some((record) => record.status === "parked")).toBe(false)
    expect(state.run.status).not.toBe("awaiting_operator")
    const implement = state.instances.find((instance) => instance.verb === "implement")
    expect(implement).toBeDefined()
    expect(state.steps[implement?.id ?? ""].status).toBe("skipped")
    const commit = state.instances.find((instance) => instance.verb === "commit")
    expect(commit).toBeDefined()
    expect(state.steps[commit?.id ?? ""].status).toBe("skipped")
  })
})

describe("settle-path failure counting", () => {
  test("a settle-path run_backoff backs off without incrementing consecutive_errors", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.reply = () => ({
      status: "failed",
      summary: "request-concurrency-queue: no slot within 5000ms",
    })
    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("pending")
    expect(state.steps.s1.backoffUntil ?? 0).toBeGreaterThan(clock.now())
    expect(state.providerBackoffCount).toBe(1)
    expect(state.consumed.consecutive_errors).toBe(0)
    expect(state.run.status).toBe("running")
  })

  test("a settle-path run_backoff logs the step and updated providerBackoffCount", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.reply = () => ({
      status: "failed",
      summary: "request-concurrency-queue: no slot within 5000ms",
    })
    await tick(runDir, deps)
    await tick(runDir, deps)

    const backoffs = readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === "run_backoff")
    expect(backoffs).toHaveLength(1)
    expect(backoffs[0]).toMatchObject({ event: "run_backoff", step: "s1", count: 1 })
  })

  test("the dispatch-path run_backoff event keeps its shape", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.failCreate = "request-concurrency-queue: no slot within 5000ms"
    await tick(runDir, deps)

    const backoffs = readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === "run_backoff")
    expect(backoffs).toHaveLength(1)
    expect(backoffs[0]).toMatchObject({ event: "run_backoff", step: "s1", count: 1 })
  })

  test("a settle-path recover_fresh does not increment consecutive_errors", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.reply = () => ({ status: "failed", summary: "session context limit exceeded" })
    await tick(runDir, deps)
    await tick(runDir, deps)

    // recover_fresh has no backoff deadline, so the same tick settles it and
    // re-dispatches with a compacted brief.
    const state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).toContain("compacted brief")
    expect(state.consumed.consecutive_errors).toBe(0)
    expect(state.run.status).toBe("running")
  })

  test("an ordinary settle-path failure still increments consecutive_errors", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.reply = () => ({ status: "failed", summary: "boom" })
    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.consumed.consecutive_errors).toBe(1)
  })

  test("retry, escalate, and skip keep their counting", async () => {
    const retry = await boot(`macro one
step implement tasks/alpha.md on_error retry(2)
`)
    retry.child.reply = () => ({ status: "failed", summary: "boom" })
    await tick(retry.runDir, retry.deps)
    await tick(retry.runDir, retry.deps)
    expect((readState(retry.runDir) as RunState).steps.s1.status).toBe("pending")
    expect((readState(retry.runDir) as RunState).steps.s1.retries).toBe(1)
    expect((readState(retry.runDir) as RunState).consumed.consecutive_errors).toBe(1)

    const escalate = await boot(`macro one
step implement tasks/alpha.md on_error escalate
`)
    escalate.child.reply = () => ({ status: "failed", summary: "boom" })
    await tick(escalate.runDir, escalate.deps)
    await tick(escalate.runDir, escalate.deps)
    expect((readState(escalate.runDir) as RunState).run.status).toBe("awaiting_operator")
    expect((readState(escalate.runDir) as RunState).consumed.consecutive_errors).toBe(1)

    const skip = await boot(`macro one
step implement tasks/alpha.md on_error skip
`)
    skip.child.reply = () => ({ status: "failed", summary: "boom" })
    await tick(skip.runDir, skip.deps)
    await tick(skip.runDir, skip.deps)
    expect((readState(skip.runDir) as RunState).steps.s1.status).toBe("skipped")
    expect((readState(skip.runDir) as RunState).consumed.consecutive_errors).toBe(0)
  })

  for (const classification of [
    "request-concurrency-queue: no slot within 5000ms",
    "session context limit exceeded",
  ]) {
    test(`a fold failure still counts when classified as ${classification}`, async () => {
      const { runDir, deps } = await boot(`macro one
step implement tasks/alpha.md
`)
      const seeded = readState(runDir) as RunState
      const record = seeded.steps.s1
      record.status = "failed"
      record.returnStatus = "failed"
      record.summary = "fold failed"
      record.foldStatus = "failed"
      record.classifierInput = classification
      record.owedAction = "failure"
      record.settledActionApplied = false
      writeState(runDir, seeded)

      await tick(runDir, deps)

      const state = readState(runDir) as RunState
      expect(state.run.status).toBe("stopped")
      expect(state.consumed.consecutive_errors).toBe(1)
    })
  }

  test("repeated provider backoff to the ceiling does not pause on consecutive_errors", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.reply = () => ({
      status: "failed",
      summary: "request-concurrency-queue: no slot within 5000ms",
    })

    for (let round = 1; round <= 7; round++) {
      let state = readState(runDir) as RunState
      if (round > 1) {
        ;(deps.clock as FakeClock).value = (state.steps.s1.backoffUntil ?? 0) + 1
      }
      await tick(runDir, deps)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.providerBackoffCount).toBe(round)
      expect(state.consumed.consecutive_errors).toBe(0)
      expect(state.run.status).toBe("running")
      expect(state.run.stopReason).toBeUndefined()
    }
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("pending")
    const finalBackoff = (state.steps.s1.backoffUntil ?? 0) - clock.now()
    expect(finalBackoff).toBeGreaterThanOrEqual(BACKOFF_CEILING_MS)
    expect(finalBackoff).toBeLessThanOrEqual(BACKOFF_CEILING_MS * 1.25)
  })
})

describe("backoff restart", () => {
  test("a restart keeps the persisted backoff deadline and retry count", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md on_error retry(2)
`)
    child.reply = () => ({ status: "failed", summary: "tool aborted" })
    await tick(runDir, deps)
    await tick(runDir, deps)

    let state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    const until = state.steps.s1.backoffUntil ?? 0
    expect(until).toBeGreaterThan(clock.now())

    // A restart before the deadline must not retry early.
    const restarted = makeDeps(new FakeClock(clock.now()), child)
    await tick(runDir, restarted)
    state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(child.dispatches).toHaveLength(1)

    // Past the deadline it re-dispatches, and the cap still holds.
    ;(restarted.clock as FakeClock).value = until + 1
    await tick(runDir, restarted)
    state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(2)
    expect(state.steps.s1.retries).toBe(1)
  })
})
