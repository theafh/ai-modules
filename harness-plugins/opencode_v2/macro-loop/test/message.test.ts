import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { writeControl } from "../src/control.js"
import { startRun } from "../src/run.js"
import { controlPath, readLog, readState, writeState, type RunState } from "../src/state.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"

const ONE = `macro one
step implement tasks/alpha.md
`

async function boot(repo = tempRepo(), source = ONE, child = new FakeChild()) {
  const clock = new FakeClock()
  const deps = makeDeps(clock, child)
  const specPath = writeSpec(repo, source)
  const started = await startRun({
    specPath,
    repo,
    agent: "build",
    originSessionID: "origin-1",
    deps,
  })
  const service = makeService(deps, repo)
  return { repo, clock, child, deps, service, ...started }
}

function events(runDir: string, name: string): Array<Record<string, unknown>> {
  return readLog(runDir, 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry.event === name)
}

/** Dispatch s1 and withhold its return, so the child stays live and idle. */
async function dispatchLive(child: FakeChild, runDir: string, deps: ReturnType<typeof makeDeps>) {
  child.reply = () => null
  await tick(runDir, deps)
  const state = readState(runDir) as RunState
  return state.steps.s1.sessionID as string
}

describe("the on-demand child message verb", () => {
  test("resolves a dispatched child, writes a message control, and the tick prompts it and logs child_message", async () => {
    const { runId, runDir, child, deps, service } = await boot()
    const session = await dispatchLive(child, runDir, deps)
    const before = child.prompts.length

    const result = service.message({ run: runId, session, text: "please focus on the failing test" })
    expect(result).toEqual({ ok: true })
    const control = JSON.parse(readFileSync(controlPath(runDir), "utf8")) as Record<string, unknown>
    expect(control.verb).toBe("message")
    expect(control.session).toBe(session)
    expect(control.text).toBe("please focus on the failing test")

    await tick(runDir, deps)
    expect(existsSync(controlPath(runDir))).toBe(false)
    expect(child.prompts.slice(before)).toEqual([
      { sessionID: session, text: "please focus on the failing test" },
    ])
    const logged = events(runDir, "child_message")
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatchObject({ step: "s1", session })
    expect(logged[0]).not.toHaveProperty("text")
    expect((readState(runDir) as RunState).steps.s1.status).toBe("dispatched")
  })

  test("refuses an unknown session and a session owned by another run, writing no control", async () => {
    const repo = tempRepo()
    const child = new FakeChild()
    const first = await boot(repo, ONE, child)
    const second = await boot(repo, ONE, child)
    const firstSession = await dispatchLive(first.child, first.runDir, first.deps)
    const secondSession = await dispatchLive(second.child, second.runDir, second.deps)
    expect(firstSession).not.toBe(secondSession)

    const unknown = first.service.message({
      run: first.runId,
      session: "no-such-session",
      text: "hello",
    })
    expect(unknown.ok).toBe(false)
    expect(unknown.error).toContain("unknown session 'no-such-session'")
    expect(existsSync(controlPath(first.runDir))).toBe(false)

    const foreign = first.service.message({
      run: first.runId,
      session: secondSession,
      text: "hello",
    })
    expect(foreign.ok).toBe(false)
    expect(foreign.error).toContain("belongs to run")
    expect(foreign.error).toContain(second.runId)
    expect(existsSync(controlPath(first.runDir))).toBe(false)
  })

  test("accepts a pending fold-conflict resolver and a pending lane-fold resolver as message targets", async () => {
    const first = await boot()
    const state = readState(first.runDir) as RunState
    state.steps.s1.status = "returned"
    state.steps.s1.foldResolver = {
      status: "pending",
      step: "s1",
      lane: "",
      resolverStep: "s1.fold-resolver",
      target: state.run.repo,
      branch: "main",
      commits: [],
      paths: [],
      preHead: "0000000000000000000000000000000000000000",
      error: "conflict",
      sessionID: "resolver-step-1",
      dispatchedAt: first.clock.now(),
      boundMs: 60_000,
    }
    writeState(first.runDir, state)
    expect(
      first.service.message({ run: first.runId, session: "resolver-step-1", text: "resolve it" }),
    ).toEqual({ ok: true })
    expect(
      JSON.parse(readFileSync(controlPath(first.runDir), "utf8")) as Record<string, unknown>,
    ).toMatchObject({ verb: "message", session: "resolver-step-1", text: "resolve it" })

    const second = await boot()
    const laneState = readState(second.runDir) as RunState
    laneState.steps.s1.status = "returned"
    laneState.laneFolds = {
      "s1/t1": {
        lane: "s1/t1",
        failures: 0,
        errorClass: "conflict",
        resolver: {
          status: "pending",
          step: "s1",
          lane: "s1/t1",
          resolverStep: "s1/t1.fold-resolver",
          target: laneState.run.repo,
          branch: "main",
          commits: [],
          paths: [],
          preHead: "0000000000000000000000000000000000000000",
          error: "conflict",
          sessionID: "resolver-lane-1",
          dispatchedAt: second.clock.now(),
          boundMs: 60_000,
        },
      },
    }
    writeState(second.runDir, laneState)
    expect(
      second.service.message({
        run: second.runId,
        session: "resolver-lane-1",
        text: "resolve lane",
      }),
    ).toEqual({ ok: true })
    expect(
      JSON.parse(readFileSync(controlPath(second.runDir), "utf8")) as Record<string, unknown>,
    ).toMatchObject({ verb: "message", session: "resolver-lane-1", text: "resolve lane" })
  })

  test("refuses a session recorded on a non-dispatched step without prompting or logging child_message", async () => {
    for (const status of ["returned", "failed", "parked"] as const) {
      const { runId, runDir, child, deps, service } = await boot()
      const session = await dispatchLive(child, runDir, deps)
      const state = readState(runDir) as RunState
      state.steps.s1.status = status
      writeState(runDir, state)

      const refused = service.message({ run: runId, session, text: "should not send" })
      expect(refused.ok).toBe(false)
      expect(refused.error).toContain(`status '${status}'`)
      expect(refused.error).toContain("not dispatched")
      expect(existsSync(controlPath(runDir))).toBe(false)

      // A control written outside the service is re-validated by the tick and
      // refused too, so no prompt leaves and no child_message event lands.
      const promptsBefore = child.prompts.length
      writeControl(runDir, "message", deps.clock.now(), undefined, {
        session,
        text: "should not send",
      })
      await tick(runDir, deps)
      expect(child.prompts.slice(promptsBefore)).toEqual([])
      expect(events(runDir, "child_message")).toHaveLength(0)
      expect(events(runDir, "child_message_ignored")).toHaveLength(1)
    }
  })

  test("a message while a stop control is pending is refused and the pending stop is still applied", async () => {
    const { runId, runDir, child, deps, service } = await boot()
    const session = await dispatchLive(child, runDir, deps)
    expect(service.stop({ run: runId })).toEqual({ ok: true })
    const pending = JSON.parse(readFileSync(controlPath(runDir), "utf8")) as { verb: string }
    expect(pending.verb).toBe("stop")

    const refused = service.message({ run: runId, session, text: "do not overwrite the stop" })
    expect(refused.ok).toBe(false)
    expect(refused.error).toContain("stop")
    const stillStop = JSON.parse(readFileSync(controlPath(runDir), "utf8")) as { verb: string }
    expect(stillStop.verb).toBe("stop")

    const promptsBefore = child.prompts.length
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("stopped")
    expect(child.prompts.slice(promptsBefore)).toEqual([])
    expect(events(runDir, "child_message")).toHaveLength(0)
    expect(existsSync(controlPath(runDir))).toBe(false)
  })

  test("a prompt throw logs child_message_failed with the step and session and lets the tick continue", async () => {
    const { runId, runDir, child, deps, service } = await boot()
    const session = await dispatchLive(child, runDir, deps)
    expect(service.message({ run: runId, session, text: "wake up" })).toEqual({ ok: true })
    child.failPrompt = "provider rejected the prompt"

    await tick(runDir, deps)
    const failed = events(runDir, "child_message_failed")
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ step: "s1", session })
    expect(events(runDir, "child_message")).toHaveLength(0)
    // The tick still completed its own bookkeeping and kept the child alive.
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.run.status).toBe("running")
  })
})
