import { describe, expect, test } from "bun:test"
import { readState, type RunState } from "../src/state.js"
import { startRun } from "../src/run.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"

const REPEAT = `macro loop
repeat max_rounds=3 on_unmet stop
  step implement
  step commit
  step audit
until audit_stamped
`

async function boot(source = REPEAT) {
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

/** The audit's step id in REPEAT: the third body step, `s4`, in each round. */
const isAudit = (stepId: string) => stepId.startsWith("s4")

describe("carried findings", () => {
  test("the next round's implement brief carries the prior audit's summary and findings", async () => {
    const { runDir, deps, child } = await boot()
    const findings = "Gaps: 1. the description test asserts two disconnected substrings"
    child.reply = (context) => {
      if (!isAudit(context.stepId)) return { status: "ok", summary: "ok" }
      if (context.stepId === "s4@r1") {
        return { status: "ok", summary: "gaps: the proof cannot fail", findings }
      }
      return { status: "ok", summary: "audited" }
    }

    for (let i = 0; i < 8; i++) await tick(runDir, deps)

    const roundTwo = child.dispatches.find((dispatch) => dispatch.stepId === "s2@r2")
    expect(roundTwo).toBeDefined()
    expect(roundTwo?.text).toContain("Prior round: round 1")
    expect(roundTwo?.text).toContain('the audit returning "gaps: the proof cannot fail"')
    expect(roundTwo?.text).toContain("Carried findings from that return:")
    expect(roundTwo?.text).toContain(findings)
  })

  test("a first round carries no prior-round block", async () => {
    const { runDir, deps, child } = await boot()
    await tick(runDir, deps)

    expect(child.dispatches[0]?.stepId).toBe("s2@r1")
    expect(child.dispatches[0]?.text).not.toContain("Prior round:")
  })

  test("a step outside a repeat carries no prior-round block", async () => {
    const { runDir, deps, child } = await boot("macro one\nstep implement\n")
    await tick(runDir, deps)

    expect(child.dispatches[0]?.text).not.toContain("Prior round:")
  })

  test("findings never satisfy the repeat predicate, which still reads the summary", async () => {
    const { runDir, deps, child } = await boot()
    child.reply = (context) =>
      isAudit(context.stepId)
        ? { status: "ok", summary: "gaps: still weak", findings: "audited: all items met" }
        : { status: "ok", summary: "ok" }

    for (let i = 0; i < 12; i++) await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
    expect(child.dispatches.filter((dispatch) => isAudit(dispatch.stepId))).toHaveLength(3)
  })

  test("a findings list persists on the step record across the return", async () => {
    const { runDir, deps, child } = await boot()
    const findings = "Gaps: 1. missing the second-repository proof"
    child.reply = () => ({ status: "ok", summary: "audited", findings })

    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps["s2@r1"]?.findings).toBe(findings)
    expect(state.steps["s2@r1"]?.summary).toBe("audited")
  })
})
