import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { writeJsonAtomic } from "../src/atomic.js"
import { writeControl } from "../src/control.js"
import { answerPath, writeAnswer } from "../src/inbox.js"
import { createService } from "../src/service.js"
import { readLog, readState, positionOf, mailboxPath, runRootOf, writeState, type RunState } from "../src/state.js"
import { startRun } from "../src/run.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"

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

describe("resume", () => {
  test("a restart resumes at the first non-terminal step with no duplicate dispatch", async () => {
    const { runDir, deps, child } = await boot(`macro two
step implement tasks/alpha.md
step implement tasks/beta.md
`)
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.steps.s2.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)

    // A plugin restart rebuilds its deps and ticks the same run directory.
    const restarted = makeDeps(new FakeClock(deps.clock.now()), child)
    await tick(runDir, restarted)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.steps.s2.status).toBe("done")
    expect(child.dispatches).toHaveLength(2)
  })

  test("a dispatched step survives a restart without a second dispatch", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.reply = () => null
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)

    const restarted = makeDeps(new FakeClock(deps.clock.now()), child)
    await tick(runDir, restarted)
    expect(child.dispatches).toHaveLength(1)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
  })

  test("a question left open across a restart excludes the downtime", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=1s
`)
    child.reply = () => null
    await tick(runDir, deps)

    child.pendingQuestion = true
    // The restart shape: a fresh clock advanced past the bound, same child.
    const restartedClock = new FakeClock(clock.now() + 60_000)
    const restarted = makeDeps(restartedClock, child)
    await tick(runDir, restarted)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(boundOverrunLines(runDir)).toHaveLength(0)

    // The tick that observes the reply closes the interval; the remaining bound
    // is measured from there.
    child.pendingQuestion = false
    await tick(runDir, restarted)
    restartedClock.advance(2_000)
    await tick(runDir, restarted)
    state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(boundOverrunLines(runDir)).toHaveLength(1)
  })
})

/** The log's `bound_overrun` events, which a bound kill appends. */
function boundOverrunLines(runDir: string): Array<Record<string, unknown>> {
  return readLog(runDir, 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry.event === "bound_overrun")
}

describe("wind-down", () => {
  test("a stop records HEAD, porcelain status, and changed paths, and leaves the tree untouched", async () => {
    const repo = tempRepo()
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" })
    writeFileSync(join(repo, "tracked.txt"), "clean\n")
    git("add", ".")
    git("commit", "-qm", "base")

    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`, repo)
    // Dirty the tree after `startRun`, because the seed commit would otherwise
    // commit it and leave nothing for the checkpoint to record.
    writeFileSync(join(repo, "tracked.txt"), "dirty\n")
    child.reply = () => null
    await tick(runDir, deps)
    const dispatch = child.last()
    if (!dispatch) throw new Error("no dispatch")

    writeJsonAtomic(join(runDir, "control"), { verb: "stop", at: new Date().toISOString() })
    await tick(runDir, deps)

    const checkpoint = JSON.parse(readFileSync(join(runDir, "checkpoint", "s1.json"), "utf8"))
    expect(checkpoint.step).toBe("s1")
    expect(checkpoint.head).toMatch(/^[0-9a-f]{40}$/)
    expect(checkpoint.porcelain).toContain("tracked.txt")
    expect(checkpoint.changedPaths).toContain("tracked.txt")
    expect(readFileSync(join(repo, "tracked.txt"), "utf8")).toBe("dirty\n")

    // A later return from the abandoned child changes nothing.
    writeJsonAtomic(dispatch.mailboxPath, {
      step: "s1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("abandoned")
    expect(child.dispatches).toHaveLength(1)
  })
})

/** Tick until `stop`, advancing the clock so a backoff clears. */
async function driveToStop(
  runDir: string,
  deps: ReturnType<typeof makeDeps>,
  clock: FakeClock,
  max = 12,
): Promise<RunState> {
  for (let i = 0; i < max; i++) {
    const state = readState(runDir) as RunState
    if (state.run.status === "stopped" || state.run.status === "done") return state
    clock.advance(60_000)
    await tick(runDir, deps)
  }
  return readState(runDir) as RunState
}

describe("resume a stopped run", () => {
  test("an on_error stop re-dispatches the failed step with a cleared retry state", async () => {
    const { runDir, deps, child, clock } = await boot(`macro retry-stop
step implement tasks/alpha.md on_error retry(1) stop
`)
    child.reply = () => ({ status: "failed", summary: "boom" })
    const stopped = await driveToStop(runDir, deps, clock)
    expect(stopped.run.status).toBe("stopped")
    expect(stopped.run.stopReason).toBe("on_error")
    expect(stopped.steps.s1.status).toBe("failed")
    expect(stopped.steps.s1.retries).toBe(1)
    const oldDispatchedAt = stopped.steps.s1.dispatchedAt
    const before = child.dispatches.length

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.retries).toBe(0)
    expect(state.steps.s1.backoffUntil).toBeUndefined()
    expect(state.steps.s1.dispatchedAt).toBeGreaterThan(oldDispatchedAt as number)
    expect(state.steps.s1.attempts).toBe(3)
    expect(child.dispatches).toHaveLength(before + 1)
  })

  test("an on_unmet stop on a done step exits the repeat instead of re-running it", async () => {
    const { runDir, deps, child, clock } = await boot(`macro unmet-done
repeat max_rounds=2 on_unmet stop
  step audit
until audit_stamped
`)
    child.reply = () => ({ status: "ok", summary: "pending review" })
    const stopped = await driveToStop(runDir, deps, clock)
    expect(stopped.run.status).toBe("stopped")
    expect(stopped.run.stopReason).toBe("on_unmet")
    expect(stopped.steps["s2@r2"]?.status).toBe("done")
    const dispatches = child.dispatches.length

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    expect(positionOf(state)).toBe(state.instances.length)
    expect(state.stopAt).toBeUndefined()
    expect(child.dispatches).toHaveLength(dispatches)
  })

  test("an on_unmet stop on a skipped step exits the repeat the same way", async () => {
    const { runDir, deps, child, clock } = await boot(`macro unmet-skipped
repeat max_rounds=2 on_unmet stop
  step audit on_error skip
until audit_stamped
`)
    child.reply = () => ({ status: "failed", summary: "boom" })
    const stopped = await driveToStop(runDir, deps, clock)
    expect(stopped.run.status).toBe("stopped")
    expect(stopped.run.stopReason).toBe("on_unmet")
    expect(stopped.steps["s2@r2"]?.status).toBe("skipped")
    const dispatches = child.dispatches.length

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    expect(positionOf(state)).toBe(state.instances.length)
    expect(state.stopAt).toBeUndefined()
    expect(child.dispatches).toHaveLength(dispatches)
  })

  test("an on_error resume clears stopAt so a later operator stop does not skip a live repeat's round", async () => {
    const { runDir, deps, child, clock } = await boot(`macro stale-stop
repeat max_rounds=2 on_unmet stop
  step audit on_error stop
until audit_stamped
step push
`)
    let auditAttempts = 0
    child.reply = (context) => {
      if (context.text.includes("Verb: audit")) {
        auditAttempts += 1
        if (auditAttempts === 1) return { status: "failed", summary: "boom" }
        if (auditAttempts === 2) return { status: "ok", summary: "pending review" }
        return { status: "ok", summary: "audited" }
      }
      return { status: "ok", summary: "ok" }
    }
    const stopped = await driveToStop(runDir, deps, clock)
    expect(stopped.run.status).toBe("stopped")
    expect(stopped.run.stopReason).toBe("on_error")
    expect(stopped.stopAt).toBe("s2@r1")

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.stopAt).toBeUndefined()
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps["s2@r1"].status).toBe("done")
    expect(state.steps["s2@r2"].status).toBe("dispatched")

    // The operator stop sets no target of its own; without the clear above the
    // resume would find the done `s2@r1` and skip round 2.
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("operator")
    expect(state.stopAt).toBeUndefined()

    writeControl(runDir, "resume", clock.now())
    for (let i = 0; i < 6; i++) {
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      if (state.run.status === "done") break
    }
    expect(state.steps["s2@r2"].status).toBe("done")
    expect(state.steps["s2@r2"].status).not.toBe("skipped")
    expect(state.steps.s3.status).toBe("done")
    expect(state.run.status).toBe("done")
  })

  test("a resumed enclosing abandoning repeat leaves through its own end", async () => {
    const repo = tempRepo({
      "a.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
      "b.md": "---\nstatus: open\ndescription: b\n---\n\n# B\n",
    })
    const { runDir, deps, child, clock } = await boot(`macro nested
repeat max_rounds=1 on_unmet abandon
  do tasks(status=open) as task max_rounds=10
    repeat max_rounds=1 on_unmet stop
      step audit
    until audit_stamped
  until no_work_left
until audit_stamped
step push
`, repo)
    child.reply = (context) => {
      if (context.text.includes("Verb: audit")) return { status: "ok", summary: "gaps remain" }
      return { status: "ok", summary: "ok" }
    }
    const stopped = await driveToStop(runDir, deps, clock)
    expect(stopped.run.status).toBe("stopped")
    expect(stopped.run.stopReason).toBe("on_unmet")

    writeControl(runDir, "resume", clock.now())
    for (let i = 0; i < 12; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done") break
      clock.advance(60_000)
      await tick(runDir, deps)
    }

    const state = readState(runDir) as RunState
    const verbs = child.dispatches.map((dispatch) => /Verb: (\w+)/.exec(dispatch.text)?.[1] ?? "?")
    expect(state.run.status).toBe("done")
    // The enclosing repeat leaves the loop instead of re-auditing item b.
    expect(verbs.filter((verb) => verb === "audit")).toHaveLength(1)
    expect(verbs).toContain("push")
  })

  test("a service resumes a stopped run and still refuses an awaiting_operator run", async () => {
    const { runDir, deps, child, clock, repo, runId } = await boot(
      `macro stopme
step implement tasks/alpha.md
`,
    )
    child.reply = () => null
    await tick(runDir, deps)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("stopped")

    const service = makeService(deps, repo)
    const resumed = await service.resume({ run: runId, repo })
    expect(resumed.ok).toBe(true)
    expect((readState(runDir) as RunState).run.status).toBe("running")

    const asked = await boot(`macro asker
ask "Which task first?"
step implement tasks/alpha.md
`)
    await tick(asked.runDir, asked.deps)
    expect((readState(asked.runDir) as RunState).run.status).toBe("awaiting_operator")
    const refused = await makeService(asked.deps, asked.repo).resume({
      run: asked.runId,
      repo: asked.repo,
    })
    expect(refused.ok).toBe(false)
    expect(refused.error).toContain("awaiting an operator answer")
    expect((readState(asked.runDir) as RunState).run.status).toBe("awaiting_operator")
  })

  test("a stopped resume resets only consecutive_errors; a budget pause re-arms everything", async () => {
    const stoppedRun = await boot(`macro unmet-done
repeat max_rounds=1 on_unmet stop
  step audit
until audit_stamped
`)
    stoppedRun.child.reply = () => ({ status: "ok", summary: "pending review" })
    const stopped = await driveToStop(stoppedRun.runDir, stoppedRun.deps, stoppedRun.clock)
    expect(stopped.run.status).toBe("stopped")
    const origin = 1_234
    writeState(stoppedRun.runDir, {
      ...stopped,
      budgetOrigin: origin,
      consumed: { iterations: 5, tokens: 7, consecutive_errors: 2 },
    })
    writeControl(stoppedRun.runDir, "resume", stoppedRun.clock.now())
    await tick(stoppedRun.runDir, stoppedRun.deps)
    const resumed = readState(stoppedRun.runDir) as RunState
    expect(resumed.consumed).toEqual({ iterations: 5, tokens: 7, consecutive_errors: 0 })
    expect(resumed.budgetOrigin).toBe(origin)

    const pausedRun = await boot(`macro budget
step implement tasks/alpha.md
`)
    pausedRun.child.reply = () => null
    await tick(pausedRun.runDir, pausedRun.deps)
    const paused = readState(pausedRun.runDir) as RunState
    writeState(pausedRun.runDir, {
      ...paused,
      run: { ...paused.run, status: "paused", stopReason: "budget" },
      budgetOrigin: origin,
      consumed: { iterations: 5, tokens: 7, consecutive_errors: 2 },
      // The whole work set is terminal, so the re-armed run completes on resume.
      steps: { ...paused.steps, s1: { ...paused.steps.s1, status: "done" } },
    })
    writeControl(pausedRun.runDir, "resume", pausedRun.clock.now())
    await tick(pausedRun.runDir, pausedRun.deps)
    const rearmed = readState(pausedRun.runDir) as RunState
    expect(rearmed.consumed).toEqual({ iterations: 0, tokens: 0, consecutive_errors: 0 })
    expect(rearmed.budgetOrigin).toBe(pausedRun.clock.now())
    expect(rearmed.run.status).toBe("done")
  })

  test("an operator stop re-dispatches the abandoned step with a cleared retry state", async () => {
    const { runDir, deps, child, clock } = await boot(`macro stopped
step implement tasks/alpha.md
`)
    child.reply = () => null
    await tick(runDir, deps)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    const stopped = readState(runDir) as RunState
    expect(stopped.steps.s1.status).toBe("abandoned")

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.retries).toBe(0)
    expect(state.steps.s1.backoffUntil).toBeUndefined()
    expect(state.steps.s1.attempts).toBe(2)
    expect(child.dispatches).toHaveLength(2)
  })

  test("a stopped resume keeps a finished earlier step and its attempt count", async () => {
    const { runDir, deps, child, clock } = await boot(`macro two
step implement tasks/alpha.md
step implement tasks/beta.md on_error stop
`)
    child.reply = (context) =>
      context.stepId === "s2"
        ? { status: "failed", summary: "boom" }
        : { status: "ok", summary: "ok" }
    const stopped = await driveToStop(runDir, deps, clock)
    expect(stopped.run.status).toBe("stopped")
    expect(stopped.steps.s1.status).toBe("done")
    expect(stopped.steps.s2.status).toBe("failed")
    const firstAttempts = stopped.steps.s1.attempts

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.steps.s1.attempts).toBe(firstAttempts)
    expect(state.steps.s2.status).toBe("dispatched")
  })

  test("a stopped resume appends a resume event after every prior log line", async () => {
    const { runDir, deps, child, clock } = await boot(`macro logged
step implement tasks/alpha.md
`)
    child.reply = () => null
    await tick(runDir, deps)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    const before = readLog(runDir, 0)

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    const after = readLog(runDir, 0)
    expect(after.slice(0, before.length)).toEqual(before)
    const resumedAt = after.findIndex((line) => JSON.parse(line).event === "resume")
    expect(resumedAt).toBeGreaterThanOrEqual(before.length)
  })
})

describe("resume a nested unmet repeat", () => {
  const NESTED = `macro nested-outer-exit
repeat max_rounds=2 on_unmet stop
  step audit
  repeat max_rounds=1 on_unmet stop
    step review
  until review_clean
until audit_stamped
step push
`

  function nestedReplies(auditSummary: string) {
    return (context: { text: string }) => {
      if (context.text.includes("Verb: audit")) return { status: "ok" as const, summary: auditSummary }
      if (context.text.includes("Verb: review")) return { status: "ok" as const, summary: "pending" }
      return { status: "ok" as const, summary: "ok" }
    }
  }

  test("the outer repeat exits at its own end when its until holds", async () => {
    const { runDir, deps, child, clock } = await boot(NESTED)
    child.reply = nestedReplies("audited")
    const stopped = await driveToStop(runDir, deps, clock)
    expect(stopped.run.status).toBe("stopped")
    expect(stopped.steps["s4@r1.r1"]?.status).toBe("done")
    const dispatches = child.dispatches.length

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    expect(child.dispatches).toHaveLength(dispatches + 1)
    expect(child.dispatches[dispatches].stepId).toBe("s5")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s2@r2")
    const resumed = readState(runDir) as RunState
    expect(resumed.steps["s2@r2"]?.status).toBe("skipped")
  })

  test("the outer repeat runs its next round when its until does not hold", async () => {
    const { runDir, deps, child, clock } = await boot(NESTED)
    child.reply = nestedReplies("pending")
    const stopped = await driveToStop(runDir, deps, clock)
    expect(stopped.run.status).toBe("stopped")

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    expect(child.dispatches[child.dispatches.length - 1].stepId).toBe("s2@r2")
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
  })

  function outerUnmet(policy: string): string {
    return `macro nested-outer-unmet
repeat max_rounds=1 on_unmet ${policy}
  step audit
  repeat max_rounds=1 on_unmet stop
    step review
  until review_clean
until audit_stamped
step push
`
  }

  test("an outer repeat at maxRounds applies its own skip policy", async () => {
    const { runDir, deps, child, clock } = await boot(outerUnmet("skip"))
    child.reply = nestedReplies("pending")
    const stopped = await driveToStop(runDir, deps, clock)
    expect(stopped.run.status).toBe("stopped")
    const dispatches = child.dispatches.length

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    expect(child.dispatches[child.dispatches.length - 1].stepId).toBe("s5")
    expect(child.dispatches).toHaveLength(dispatches + 1)
    const unmet = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((entry) => entry.event === "repeat_unmet")
    expect(unmet).toContainEqual(
      expect.objectContaining({ event: "repeat_unmet", repeat: "s1", policy: "skip" }),
    )
  })

  test("an outer repeat at maxRounds parks the deciding step when its policy escalates", async () => {
    const { runDir, deps, child, clock } = await boot(outerUnmet("escalate"))
    child.reply = nestedReplies("pending")
    const stopped = await driveToStop(runDir, deps, clock)
    expect(stopped.run.status).toBe("stopped")

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    const parked = Object.values(state.steps).find((record) => record.status === "parked")
    expect(parked?.id).toBe("s4@r1.r1")
    expect(parked?.settleAs).toBe("done")

    const doneBefore = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((record) => record.event === "done" && record.step === "s4@r1.r1").length
    expect(doneBefore).toBe(1)

    clock.advance(1_000)
    writeAnswer(runDir, {
      id: "s4@r1.r1",
      answer: "continue anyway",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    await tick(runDir, deps)
    const doneAfter = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((record) => record.event === "done" && record.step === "s4@r1.r1").length
    expect(doneAfter).toBe(1)
    state = readState(runDir) as RunState
    expect(state.steps["s4@r1.r1"].status).toBe("done")
    expect(child.dispatches[child.dispatches.length - 1].stepId).toBe("s5")
  })

  test("an outer repeat at maxRounds stops the run when its policy stops", async () => {
    const { runDir, deps, child, clock } = await boot(outerUnmet("stop"))
    child.reply = nestedReplies("pending")
    const stopped = await driveToStop(runDir, deps, clock)
    expect(stopped.run.status).toBe("stopped")
    const before = readLog(runDir, 0).map((line) => JSON.parse(line))
    expect(before).not.toContainEqual(
      expect.objectContaining({ event: "repeat_unmet", repeat: "s1", policy: "stop" }),
    )

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
    // The exit walk re-stopped the outer repeat, so its fresh target survives
    // this resume and no record of the re-stopped round reads skipped.
    expect(state.stopAt).toBe("s4@r1.r1")
    expect(state.steps["s2@r1"]?.status).not.toBe("skipped")
    expect(state.steps["s4@r1.r1"]?.status).not.toBe("skipped")
    const after = readLog(runDir, 0).map((line) => JSON.parse(line))
    expect(after).toContainEqual(
      expect.objectContaining({ event: "repeat_unmet", repeat: "s1", policy: "stop" }),
    )
  })

  test("each enclosing repeat of a three-level nest decides its own round", async () => {
    const { runDir, deps, child, clock } = await boot(`macro three-level
repeat max_rounds=1 on_unmet skip
  repeat max_rounds=1 on_unmet skip
    repeat max_rounds=1 on_unmet stop
      step review
    until review_clean
  until review_clean
until review_clean
step push
`)
    child.reply = () => ({ status: "ok", summary: "pending" })
    const stopped = await driveToStop(runDir, deps, clock)
    expect(stopped.run.status).toBe("stopped")
    expect(stopped.steps["s4@r1.r1.r1"]?.status).toBe("done")
    const dispatches = child.dispatches.length

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    expect(child.dispatches[child.dispatches.length - 1].stepId).toBe("s5")
    expect(child.dispatches).toHaveLength(dispatches + 1)
    const unmet = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((entry) => entry.event === "repeat_unmet")
    expect(unmet).toContainEqual(
      expect.objectContaining({ event: "repeat_unmet", repeat: "s3", policy: "stop" }),
    )
    expect(unmet).toContainEqual(
      expect.objectContaining({ event: "repeat_unmet", repeat: "s2", policy: "skip" }),
    )
    expect(unmet).toContainEqual(
      expect.objectContaining({ event: "repeat_unmet", repeat: "s1", policy: "skip" }),
    )
  })
})

describe("resume adopts an answered parked run", () => {
  const ONE = `macro one
step implement tasks/alpha.md
`

  /** A child that answers with a question on every dispatch. */
  const askEveryTime = () => ({ status: "ok" as const, summary: "need a decision", question: { text: "Pick one" } })

  /** A mailbox return that carries a question, matching the dispatch's session. */
  function parkMailbox(runDir: string, dispatch: { sessionID: string; stepId: string }): void {
    writeJsonAtomic(mailboxPath(runDir, dispatch.stepId), {
      step: dispatch.stepId,
      session: dispatch.sessionID,
      status: "ok",
      summary: "need a decision",
      artifacts: [],
      question: { text: "Pick one" },
    })
  }

  test("a parked run with a recorded answer is adopted and re-dispatches the answered step", async () => {
    const { runDir, deps, child, clock, repo, runId } = await boot(ONE)
    child.reply = askEveryTime
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps.s1.status).toBe("parked")

    clock.advance(1_000)
    writeAnswer(runDir, {
      id: "s1",
      answer: "path b",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    const resumed = await makeService(deps, repo).resume({ run: runId, repo })
    expect(resumed).toEqual({ ok: true })

    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.answered).toBe(true)
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].stepId).toBe("s1")
    expect(child.dispatches[1].text).toContain("Operator answer to your earlier question: path b")
  })

  test("a paused run that parks in flight restores running and re-dispatches on one resume", async () => {
    const { runDir, deps, child, clock, repo, runId } = await boot(ONE)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatch = child.last()
    if (dispatch === undefined) throw new Error("no dispatch")

    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("paused")

    // The paused run's dispatched child returns a question: the park records
    // the `paused` status it interrupted.
    parkMailbox(runDir, { sessionID: dispatch.sessionID, stepId: "s1" })
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps.s1.status).toBe("parked")
    expect(state.steps.s1.preParkStatus).toBe("paused")

    clock.advance(1_000)
    writeAnswer(runDir, {
      id: "s1",
      answer: "path b",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    const resumed = await makeService(deps, repo).resume({ run: runId, repo })
    expect(resumed).toEqual({ ok: true })

    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.preParkStatus).toBeUndefined()
    expect(child.dispatches[1].text).toContain("Operator answer to your earlier question: path b")
  })

  test("an answer older than the current question does not adopt the run", async () => {
    const { runDir, deps, child, clock, repo, runId } = await boot(ONE)
    child.reply = askEveryTime
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s1.status).toBe("parked")

    clock.advance(1_000)
    writeAnswer(runDir, {
      id: "s1",
      answer: "path b",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    // The answer is consumed and the step re-dispatches, then re-parks on a new
    // question created after the answer.
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s1.status).toBe("dispatched")
    clock.advance(1_000)
    await tick(runDir, deps)
    const reparked = readState(runDir) as RunState
    expect(reparked.run.status).toBe("awaiting_operator")
    expect(reparked.steps.s1.status).toBe("parked")

    const resumed = await makeService(deps, repo).resume({ run: runId, repo })
    expect(resumed.ok).toBe(false)
    expect(resumed.error).toContain("use 'macro answer'")
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps.s1.status).toBe("parked")
  })

  test("answering one of two parked steps adopts the run and leaves the other parked", async () => {
    const repo = tempRepo({
      "a.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
      "b.md": "---\nstatus: open\ndescription: b\n---\n\n# B\n",
    })
    const { runDir, deps, child, clock, runId } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task on_error stop
end
`,
      repo,
    )
    child.reply = () => null
    await tick(runDir, deps)
    const first = child.dispatches.find((dispatch) => dispatch.stepId === "s2@t1")
    const second = child.dispatches.find((dispatch) => dispatch.stepId === "s2@t2")
    if (first === undefined || second === undefined) throw new Error("missing dispatch")
    parkMailbox(runDir, first)
    parkMailbox(runDir, second)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps["s2@t1"].status).toBe("parked")
    expect(state.steps["s2@t2"].status).toBe("parked")
    expect(state.run.status).toBe("awaiting_operator")

    clock.advance(1_000)
    writeAnswer(runDir, {
      id: "s2@t2",
      answer: "b first",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    const resumed = await makeService(deps, repo).resume({ run: runId, repo })
    expect(resumed).toEqual({ ok: true })

    state = readState(runDir) as RunState
    expect(state.steps["s2@t2"].answered).toBe(true)
    expect(state.steps["s2@t2"].status).not.toBe("parked")
    expect(state.steps["s2@t1"].status).toBe("parked")
    expect(state.run.status).toBe("awaiting_operator")
  })

  test("a parked run with no recorded answer keeps the refusal and its parked step", async () => {
    const { runDir, deps, child, repo, runId } = await boot(ONE)
    child.reply = askEveryTime
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s1.status).toBe("parked")

    const resumed = await makeService(deps, repo).resume({ run: runId, repo })
    expect(resumed.ok).toBe(false)
    expect(resumed.error).toContain("use 'macro answer'")
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps.s1.status).toBe("parked")
    expect(child.dispatches).toHaveLength(1)
  })

  test("a parked run this process already tracks and whose answer is recorded advances", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, ONE)
    child.reply = askEveryTime
    const service = makeService(deps, repo)
    const { runId } = await service.run({ spec: specPath, agent: "build" })
    const runDir = `${runRootOf(repo)}/${runId}`
    // The dispatch's return carries a question, so the next tick parks it while
    // the service still tracks the run.
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s1.status).toBe("parked")

    clock.advance(1_000)
    writeAnswer(runDir, {
      id: "s1",
      answer: "path b",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    const resumed = await service.resume({ run: runId, repo })
    expect(resumed).toEqual({ ok: true })
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).toContain("Operator answer to your earlier question: path b")
  })
})

describe("stop and resume around a parked record", () => {
  const ONE = `macro one
step implement tasks/alpha.md
`

  /** A mailbox return that carries a question, matching the dispatch's session. */
  function parkMailbox(runDir: string, dispatch: { sessionID: string; stepId: string }): void {
    writeJsonAtomic(mailboxPath(runDir, dispatch.stepId), {
      step: dispatch.stepId,
      session: dispatch.sessionID,
      status: "ok",
      summary: "need a decision",
      artifacts: [],
      question: { text: "Pick one" },
    })
  }

  /** The parsed log entries with the given event name. */
  function events(runDir: string, name: string): Array<Record<string, unknown>> {
    return readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === name)
  }

  test("an operator stop keeps a parked record parked and the resume enters awaiting_operator", async () => {
    const { runDir, deps, child, clock, repo, runId } = await boot(ONE)
    child.reply = () => ({
      status: "ok",
      summary: "need a decision",
      question: { text: "Pick one" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps.s1.status).toBe("parked")

    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.steps.s1.status).toBe("parked")

    const service = makeService(deps, repo)
    expect(await service.resume({ run: runId, repo })).toEqual({ ok: true })
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps.s1.status).toBe("parked")
    expect(child.dispatches).toHaveLength(1)

    clock.advance(1_000)
    expect(service.answer({ run: runId, step: "s1", text: "path b", repo })).toEqual({ ok: true })
    expect(await service.resume({ run: runId, repo })).toEqual({ ok: true })
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).toContain("Operator answer to your earlier question: path b")
  })

  test("a stop tick leaves an answer already on disk in the inbox for a later resume to consume", async () => {
    const { runDir, deps, child, clock, repo, runId } = await boot(ONE)
    child.reply = () => ({
      status: "ok",
      summary: "need a decision",
      question: { text: "Pick one" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps.s1.status).toBe("parked")

    clock.advance(1_000)
    const service = makeService(deps, repo)
    expect(service.answer({ run: runId, step: "s1", text: "path b", repo })).toEqual({ ok: true })
    const answerFile = answerPath(runDir, "s1")
    expect(existsSync(answerFile)).toBe(true)

    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.steps.s1.status).toBe("parked")
    expect(existsSync(answerFile)).toBe(true)
    expect(events(runDir, "answer")).toHaveLength(0)

    expect(await service.resume({ run: runId, repo })).toEqual({ ok: true })
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps.s1.status).toBe("dispatched")
    expect(events(runDir, "answer")).toHaveLength(1)
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).toContain("Operator answer to your earlier question: path b")
  })

  test("a re-pended sibling at a lower index does not hide a parked later lane on stop resume", async () => {
    const repo = tempRepo({
      "a.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
      "b.md": "---\nstatus: open\ndescription: b\n---\n\n# B\n",
    })
    const { runDir, deps, child, clock, repo: runRepo, runId } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task on_error stop
end
`,
      repo,
    )
    child.reply = (context) => {
      if (context.stepId === "s2@t1") return null
      return {
        status: "ok",
        summary: "need a decision",
        question: { text: "Pick one" },
      }
    }
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps["s2@t2"].status).toBe("parked")
    expect(state.steps["s2@t1"].status).toBe("dispatched")

    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.steps["s2@t2"].status).toBe("parked")

    expect(await makeService(deps, runRepo).resume({ run: runId, repo: runRepo })).toEqual({
      ok: true,
    })
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps["s2@t2"].status).toBe("parked")
    expect(state.steps["s2@t1"].status).toBe("pending")
    const siblingIndex = state.instances.findIndex((instance) => instance.id === "s2@t1")
    const parkedIndex = state.instances.findIndex((instance) => instance.id === "s2@t2")
    expect(siblingIndex).toBeLessThan(parkedIndex)
    expect(positionOf(state)).toBe(siblingIndex)
  })

  test("a paused run that parks, stops, and resumes clears preParkStatus so the answer restores running", async () => {
    const { runDir, deps, child, clock, repo, runId } = await boot(ONE)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatch = child.last()
    if (dispatch === undefined) throw new Error("no dispatch")

    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("paused")

    parkMailbox(runDir, { sessionID: dispatch.sessionID, stepId: "s1" })
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps.s1.status).toBe("parked")
    expect(state.steps.s1.preParkStatus).toBe("paused")

    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.steps.s1.status).toBe("parked")

    const service = makeService(deps, repo)
    expect(await service.resume({ run: runId, repo })).toEqual({ ok: true })
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps.s1.status).toBe("parked")
    expect(state.steps.s1.preParkStatus).toBeUndefined()

    clock.advance(1_000)
    expect(service.answer({ run: runId, step: "s1", text: "path b", repo })).toEqual({ ok: true })
    expect(await service.resume({ run: runId, repo })).toEqual({ ok: true })
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.run.status).not.toBe("paused")
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).toContain("Operator answer to your earlier question: path b")
  })

  test("a stopped on_unmet run with a parked record exits the repeat before entering awaiting_operator", async () => {
    const { runDir, deps, child, clock } = await boot(`macro unmet-parked
repeat max_rounds=1 on_unmet stop
  step audit
  step fix
until audit_stamped
step review
`)
    const base = readState(runDir) as RunState
    const repeatInstances = base.instances.filter((instance) => instance.repeat !== null)
    const deciding = repeatInstances[0]
    const remainder = repeatInstances[1]
    const parkedInstance = base.instances.find((instance) => instance.repeat === null)
    if (!deciding || !remainder || !parkedInstance) throw new Error("unexpected expansion")
    const repeatKey = deciding.repeat?.key ?? ""
    expect(repeatKey).not.toBe("")

    writeJsonAtomic(join(runDir, "inbox", `${parkedInstance.id}.question.json`), {
      id: parkedInstance.id,
      step: parkedInstance.id,
      question: "Pick one",
      context: "",
      created: new Date(clock.now()).toISOString(),
    })
    const shaped: RunState = {
      ...base,
      run: { ...base.run, status: "stopped", stopReason: "on_unmet" },
      stopAt: deciding.id,
      exhaustedRepeats: [repeatKey],
      steps: {
        ...base.steps,
        [deciding.id]: { ...base.steps[deciding.id], status: "done", settledActionApplied: true },
        [remainder.id]: { ...base.steps[remainder.id], status: "pending" },
        [parkedInstance.id]: {
          ...base.steps[parkedInstance.id],
          status: "parked",
          preParkStatus: "running",
        },
      },
    }
    writeState(runDir, shaped)

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps[remainder.id].status).toBe("skipped")
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps[parkedInstance.id].status).toBe("parked")
    expect(state.steps[parkedInstance.id].preParkStatus).toBeUndefined()
    expect(child.dispatches).toHaveLength(0)
  })
})
