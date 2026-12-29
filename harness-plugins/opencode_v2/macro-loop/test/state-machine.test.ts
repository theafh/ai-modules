import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { writeJsonAtomic } from "../src/atomic.js"
import {
  backgroundDecision,
  clearBackgroundMarker,
  readBackgroundMarker,
  writeBackgroundMarker,
} from "../src/background.js"
import { writeControl } from "../src/control.js"
import { writeAnswer } from "../src/inbox.js"
import {
  mailboxAsidePath,
  mailboxCurrentPath,
  mailboxPath,
  readLog,
  readState,
  sessionMailboxPath,
  setBackgroundFlag,
  statePath,
  writeState,
  type RunState,
  type RunStatus,
} from "../src/state.js"
import { STALE_MS } from "../src/registry.js"
import { startRun } from "../src/run.js"
import { isRecordMailboxName, tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"

/** The log's `bound_overrun` events, which a bound kill appends. */
function boundOverrunLines(runDir: string): Array<Record<string, unknown>> {
  return readLog(runDir, 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry.event === "bound_overrun")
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

const SINGLE = `macro one
step implement tasks/alpha.md
`

describe("step state machine", () => {
  test("advances pending -> dispatched -> returned -> verified -> done on evidence", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    await tick(runDir, deps)

    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.run.status).toBe("running")
    expect(child.dispatches).toHaveLength(1)

    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.run.status).toBe("done")

    const events = readLog(runDir, 0).map((line) => JSON.parse(line).event)
    expect(events).toContain("dispatch")
    expect(events).toContain("return")
    expect(events).toContain("verified")
    expect(events).toContain("done")
  })

  test("does not advance on a dispatch call alone", async () => {
    const { runDir, deps } = await boot(SINGLE)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).not.toBe("done")
    expect(state.steps.s1.status).not.toBe("verified")
  })

  test("ignores a mailbox return from another session", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    await tick(runDir, deps)
    const dispatch = child.last()
    if (!dispatch) throw new Error("no dispatch")
    writeJsonAtomic(dispatch.mailboxPath, {
      step: "s1",
      session: "someone-else",
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
  })

  test("keeps the pre-transition state.json when the write path fails", async () => {
    const { runDir } = await boot(SINGLE)
    const before = readFileSync(statePath(runDir))
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(() => writeState(runDir, circular as unknown as RunState)).toThrow()
    expect(readFileSync(statePath(runDir))).toEqual(before)
  })

  test("re-dispatches a lost child once, then fails, honouring the spec bound", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=1s
`)
    child.reply = () => null
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)

    clock.advance(500)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(1)

    clock.advance(1_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(child.dispatches).toHaveLength(2)

    clock.advance(2_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(state.run.status).toBe("stopped")
    expect(child.dispatches).toHaveLength(2)
  })

  describe("idle child without a return", () => {
    function events(runDir: string): Array<Record<string, unknown>> {
      return readLog(runDir, 0).map((line) => JSON.parse(line) as Record<string, unknown>)
    }

    function idle(
      idleAt: number,
      overrides: Partial<{
        outcome: "succeeded" | "failed" | "interrupted" | null
        busyAt: number | null
        background: boolean
        backgroundObserved: boolean
        liveDescendant: boolean | null
        idleError: string | null
      }> = {},
    ) {
      return () => ({
        outcome: overrides.outcome ?? "succeeded",
        idleAt,
        busyAt: overrides.busyAt ?? null,
        background: overrides.background ?? false,
        backgroundObserved: overrides.backgroundObserved ?? true,
        liveDescendant: overrides.liveDescendant === undefined ? false : overrides.liveDescendant,
        idleError: overrides.idleError ?? null,
      })
    }

    function nudges(runDir: string): Array<Record<string, unknown>> {
      return events(runDir).filter((entry) => entry.event === "return_nudged")
    }

    test("an idle child with no return is nudged once, then failed after the next grace", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md on_error skip
`)
      child.reply = () => null
      await tick(runDir, deps)
      const session = child.last()?.sessionID
      if (!session) throw new Error("no dispatch")
      child.stateOf = idle(clock.now())

      // The first grace window sends one nudge and keeps the record in flight.
      clock.advance(61_000)
      await tick(runDir, deps)
      let state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(child.dispatches).toHaveLength(1)
      const sent = nudges(runDir)
      expect(sent).toHaveLength(1)
      expect(sent[0].step).toBe("s1")
      expect(sent[0].attempt).toBe(1)
      expect(sent[0].session).toBe(session)
      expect(events(runDir).some((entry) => entry.event === "return_missing")).toBe(false)

      // The second window is measured from the nudge and fails the record.
      clock.advance(61_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("skipped")
      expect(state.steps.s1.summary).toContain(session)
      expect(state.steps.s1.summary).toContain("succeeded")

      const missing = events(runDir).filter((entry) => entry.event === "return_missing")
      expect(missing).toHaveLength(1)
      expect(missing[0].step).toBe("s1")
      expect(missing[0].attempt).toBe(1)
      expect(missing[0].session).toBe(session)
      expect(missing[0].outcome).toBe("succeeded")
      // One nudge per dispatch, even though the failure took a second window.
      expect(nudges(runDir)).toHaveLength(1)
    })

    test("a nudged attempt is retried after the failure, then stops at the retry cap", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md on_error retry(1) stop
`)
      child.reply = () => null
      await tick(runDir, deps)
      child.stateOf = idle(clock.now())

      // First grace: nudge, no retry yet.
      clock.advance(61_000)
      await tick(runDir, deps)
      let state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(state.steps.s1.retries).toBe(0)
      expect(child.dispatches).toHaveLength(1)

      // Second grace: the failure reaches the retry policy.
      clock.advance(61_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.retries).toBe(1)
      expect(state.steps.s1.status).toBe("pending")
      expect(child.dispatches).toHaveLength(1)

      // Past the retry backoff the step re-dispatches once.
      clock.advance(60_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(child.dispatches).toHaveLength(2)

      // The second attempt gets its own nudge, then reaches the cap.
      child.stateOf = idle(clock.now())
      clock.advance(61_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(nudges(runDir).map((entry) => entry.attempt)).toEqual([1, 2])

      clock.advance(61_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("failed")
      expect(state.run.status).toBe("stopped")
      expect(child.dispatches).toHaveLength(2)
    })

    test("a busy child keeps waiting", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h
`)
      child.reply = () => null
      await tick(runDir, deps)
      const busyAt = clock.now()
      child.stateOf = idle(busyAt - 10_000, { busyAt, outcome: null })

      clock.advance(61_000)
      await tick(runDir, deps)
      const state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
    })

    test("a child with background work keeps waiting until the hook reports it empty", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error skip
`)
      child.reply = () => null
      await tick(runDir, deps)
      const idleAt = clock.now()
      child.stateOf = idle(idleAt, { background: true })

      clock.advance(61_000)
      await tick(runDir, deps)
      let state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(state.steps.s1.background).toBe(true)

      // The empty observation releases the hold; that tick sends the one nudge.
      child.stateOf = idle(idleAt)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.background).toBeUndefined()
      expect(state.steps.s1.status).toBe("dispatched")
      expect(nudges(runDir)).toHaveLength(1)

      clock.advance(61_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("skipped")
    })

    test("a return written during the grace period settles as a normal return", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h
`)
      child.reply = () => null
      await tick(runDir, deps)
      const dispatch = child.last()
      if (!dispatch) throw new Error("no dispatch")
      child.stateOf = idle(clock.now())

      clock.advance(30_000)
      writeJsonAtomic(dispatch.mailboxPath, {
        step: "s1",
        session: dispatch.sessionID,
        status: "ok",
        summary: "late but fine",
        artifacts: [],
      })
      await tick(runDir, deps)
      const state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("done")
      expect(events(runDir).some((entry) => entry.event === "return_missing")).toBe(false)
    })

    test("a resumed run nudges an already-idle child on its first post-grace tick", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h
`)
      child.reply = () => null
      await tick(runDir, deps)
      const idleAt = clock.now()

      const restartedClock = new FakeClock(clock.now() + 61_000)
      const restarted = makeDeps(restartedClock, child)
      child.stateOf = idle(idleAt)
      await tick(runDir, restarted)
      let state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(nudges(runDir)).toHaveLength(1)
      expect(child.dispatches).toHaveLength(1)

      restartedClock.advance(61_000)
      await tick(runDir, restarted)
      state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("failed")
      expect(child.dispatches).toHaveLength(1)
    })

    test("setBackgroundFlag sets and clears the dispatched record's flag", () => {
      const state = {
        steps: {
          s1: {
            id: "s1",
            status: "dispatched",
            attempts: 1,
            retries: 0,
            sessionID: "child-1",
            returnPath: "x",
          },
        },
      } as unknown as RunState
      setBackgroundFlag(state, "child-1", true)
      expect(state.steps.s1.background).toBe(true)
      setBackgroundFlag(state, "child-1", false)
      expect(state.steps.s1.background).toBeUndefined()
    })

    test("a persisted background flag holds until the hook reports an empty list", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error skip
`)
      child.reply = () => null
      await tick(runDir, deps)
      const idleAt = clock.now()
      let state = readState(runDir) as RunState
      state.steps.s1.background = true
      writeState(runDir, state)
      child.stateOf = idle(idleAt, { backgroundObserved: false })

      clock.advance(61_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(state.steps.s1.background).toBe(true)
      expect(nudges(runDir)).toHaveLength(0)

      child.stateOf = idle(idleAt)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.background).toBeUndefined()
      expect(state.steps.s1.status).toBe("dispatched")
      expect(nudges(runDir)).toHaveLength(1)

      clock.advance(61_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("skipped")
    })

    test("a cross-location marker holds the step until the file is removed", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error skip
`)
      child.reply = () => null
      await tick(runDir, deps)
      const session = child.last()?.sessionID
      if (!session) throw new Error("no dispatch")
      const idleAt = clock.now()
      writeBackgroundMarker(runDir, session)

      // The seam reads the real marker through the exported decision with an
      // empty hook set and no live descendant, so a hand-set flag cannot pass.
      child.stateOf = (sessionID: string) => {
        const marker = readBackgroundMarker(runDir, sessionID)
        const decision = backgroundDecision({
          hookBackground: false,
          hookObserved: false,
          live: false,
          marker,
        })
        return {
          outcome: "succeeded",
          idleAt,
          busyAt: null,
          background: decision.background,
          backgroundObserved: decision.backgroundObserved,
          liveDescendant: false,
          idleError: null,
        }
      }

      clock.advance(61_000)
      await tick(runDir, deps)
      let state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(state.steps.s1.background).toBe(true)
      expect(nudges(runDir)).toHaveLength(0)

      // Removing the marker releases the hold; that tick sends the one nudge.
      clearBackgroundMarker(runDir, session)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.background).toBeUndefined()
      expect(state.steps.s1.status).toBe("dispatched")
      expect(nudges(runDir)).toHaveLength(1)

      clock.advance(61_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("skipped")
      expect(
        readLog(runDir, 0)
          .map((line) => JSON.parse(line) as { event?: string; step?: string })
          .some((entry) => entry.event === "return_missing" && entry.step === "s1"),
      ).toBe(true)
    })

    test("the child can answer the nudge with a valid return and settle without a re-dispatch", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h
`)
      // The dispatch turn withholds; the nudge turn writes the return.
      child.reply = (context) =>
        context.text.includes("no live subagent")
          ? { status: "ok", summary: "returned on the nudge" }
          : null
      await tick(runDir, deps)
      child.stateOf = idle(clock.now())

      clock.advance(61_000)
      await tick(runDir, deps)
      // The nudge turn wrote the return; the next tick adopts it.
      await tick(runDir, deps)

      const state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("done")
      expect(child.dispatches).toHaveLength(1)
      expect(child.prompts).toHaveLength(2)
      const nudge = child.prompts[1].text
      expect(nudge).toContain("Step id: s1")
      expect(nudge).toContain(
        sessionMailboxPath(runDir, "s1", child.dispatches[0].sessionID, 1),
      )
      expect(nudge).not.toContain(mailboxPath(runDir, "s1"))
      expect(events(runDir).some((entry) => entry.event === "return_missing")).toBe(false)
    })

    test("an unreadable session tree holds the step instead of nudging it", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h
`)
      child.reply = () => null
      await tick(runDir, deps)
      child.stateOf = idle(clock.now(), { liveDescendant: null })

      clock.advance(61_000)
      await tick(runDir, deps)
      const state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(nudges(runDir)).toHaveLength(0)
      expect(child.prompts).toHaveLength(1)
      expect(events(runDir).some((entry) => entry.event === "return_missing")).toBe(false)
    })

    test("a live subagent keeps the step waiting without a nudge", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h
`)
      child.reply = () => null
      await tick(runDir, deps)
      child.stateOf = idle(clock.now(), { liveDescendant: true })

      clock.advance(61_000)
      await tick(runDir, deps)
      const state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(nudges(runDir)).toHaveLength(0)
      expect(child.prompts).toHaveLength(1)
    })

    test("a child waiting on the host question prompt is not nudged", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h
`)
      child.reply = () => null
      await tick(runDir, deps)
      child.stateOf = idle(clock.now())
      child.pendingQuestion = true

      clock.advance(61_000)
      await tick(runDir, deps)
      const state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(nudges(runDir)).toHaveLength(0)
      expect(child.prompts).toHaveLength(1)
    })

    test("a paused run does not nudge its idle child", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h
`)
      child.reply = () => null
      await tick(runDir, deps)
      child.stateOf = idle(clock.now())
      writeControl(runDir, "pause", clock.now())
      await tick(runDir, deps)

      clock.advance(61_000)
      await tick(runDir, deps)
      const state = readState(runDir) as RunState
      expect(state.run.status).toBe("paused")
      expect(state.steps.s1.status).toBe("dispatched")
      expect(nudges(runDir)).toHaveLength(0)
      expect(child.prompts).toHaveLength(1)
    })

    test("a nudge names only the two facts the liveness read supports", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h
`)
      child.reply = () => null
      await tick(runDir, deps)
      // The idle hook never reported this child, so its shells are unknown; the
      // nudge must still rest on the definite empty tree alone.
      child.stateOf = idle(clock.now(), { backgroundObserved: false })

      clock.advance(61_000)
      await tick(runDir, deps)
      expect(nudges(runDir)).toHaveLength(1)
      const text = child.prompts[1].text
      expect(text).toContain("no live subagent")
      expect(text).toContain("no background work held")
      expect(text.toLowerCase()).not.toContain("shell")
      expect(text).toContain("do not redo any work")
    })

    test("a nudge whose prompt throws fails the step through its on_error policy", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error retry(1) stop
`)
      child.reply = () => null
      child.usageOf = () => 77
      await tick(runDir, deps)
      child.stateOf = idle(clock.now())

      clock.advance(61_000)
      child.failPrompt = "session is gone"
      await tick(runDir, deps)

      let state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("pending")
      expect(state.steps.s1.retries).toBe(1)
      expect(state.steps.s1.tokens).toBe(77)
      expect(state.spentTokens).toBe(77)
      expect(events(runDir).some((entry) => entry.event === "nudge_failed")).toBe(true)
      expect(nudges(runDir)).toHaveLength(0)

      // The retry re-dispatches; the failed attempt never sent a nudge.
      clock.advance(60_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(child.dispatches).toHaveLength(2)
      expect(nudges(runDir)).toHaveLength(0)
    })

    test("a lost return classifies from the child's idle error text", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error retry(1) skip
`)
      child.reply = () => null
      await tick(runDir, deps)
      child.stateOf = idle(clock.now(), {
        idleError: "request-concurrency-queue: no slot within 5000ms",
      })

      clock.advance(61_000)
      await tick(runDir, deps)
      clock.advance(61_000)
      await tick(runDir, deps)

      const state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("pending")
      expect(state.steps.s1.retries).toBe(0)
      expect(state.providerBackoffCount).toBe(1)
      expect(state.steps.s1.backoffUntil).toBeGreaterThan(clock.now())
      expect(state.run.status).toBe("running")
      expect(state.steps.s1.summary).toContain("went idle with outcome")
      expect(state.steps.s1.classifierInput).toBe(
        "request-concurrency-queue: no slot within 5000ms",
      )
    })

    test("an idle-failed child with a non-policy idle error is failed without a nudge", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error retry(1) skip
`)
      child.reply = () => null
      await tick(runDir, deps)
      child.stateOf = idle(clock.now(), {
        outcome: "failed",
        idleError: "request-concurrency-queue: no slot within 5000ms",
      })

      // The first post-grace tick settles the step through failMissingReturn
      // instead of restarting the rejected turn with a nudge.
      clock.advance(61_000)
      await tick(runDir, deps)

      const state = readState(runDir) as RunState
      expect(nudges(runDir)).toHaveLength(0)
      expect(child.prompts).toHaveLength(1)
      expect(state.steps.s1.status).toBe("pending")
      expect(state.steps.s1.retries).toBe(0)
      expect(state.providerBackoffCount).toBe(1)
      expect(state.steps.s1.backoffUntil).toBeGreaterThan(clock.now())
      expect(state.steps.s1.classifierInput).toBe(
        "request-concurrency-queue: no slot within 5000ms",
      )
      const missing = events(runDir).filter((entry) => entry.event === "return_missing")
      expect(missing).toHaveLength(1)
      expect(missing[0].outcome).toBe("failed")
    })

    test("an idle-failed child with no idle error still gets one nudge", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error skip
`)
      child.reply = () => null
      await tick(runDir, deps)
      child.stateOf = idle(clock.now(), { outcome: "failed", idleError: null })

      clock.advance(61_000)
      await tick(runDir, deps)
      let state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(nudges(runDir)).toHaveLength(1)
      expect(events(runDir).some((entry) => entry.event === "return_missing")).toBe(false)

      clock.advance(61_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("skipped")
      expect(events(runDir).filter((entry) => entry.event === "return_missing")).toHaveLength(1)
    })

    test("an idle-failed child with a policy-classified idle error still gets one nudge", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error skip
`)
      child.reply = () => null
      await tick(runDir, deps)
      child.stateOf = idle(clock.now(), {
        outcome: "failed",
        idleError: "an unrecognised provider failure",
      })

      clock.advance(61_000)
      await tick(runDir, deps)
      let state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(nudges(runDir)).toHaveLength(1)
      expect(events(runDir).some((entry) => entry.event === "return_missing")).toBe(false)

      clock.advance(61_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("skipped")
      expect(events(runDir).filter((entry) => entry.event === "return_missing")).toHaveLength(1)
    })

    test("a lost return without idle error text keeps the generic classification path", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error retry(1) skip
`)
      child.reply = () => null
      await tick(runDir, deps)
      child.stateOf = idle(clock.now())

      clock.advance(61_000)
      await tick(runDir, deps)
      clock.advance(61_000)
      await tick(runDir, deps)

      const state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("pending")
      expect(state.steps.s1.retries).toBe(1)
      expect(state.providerBackoffCount).toBe(0)
      expect(state.steps.s1.classifierInput).toBeUndefined()
      expect(state.steps.s1.backoffUntil).toBeGreaterThan(clock.now())
    })

    test("a retried record's later non-lost-return failure classifies from its own summary", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error retry(1) skip
`)
      child.reply = () => null
      await tick(runDir, deps)
      child.stateOf = idle(clock.now(), {
        idleError: "request-concurrency-queue: no slot within 5000ms",
      })
      clock.advance(61_000)
      await tick(runDir, deps)
      clock.advance(61_000)
      await tick(runDir, deps)

      let state = readState(runDir) as RunState
      expect(state.providerBackoffCount).toBe(1)
      const until = state.steps.s1.backoffUntil ?? 0
      child.reply = () => ({ status: "failed", summary: "some unrelated provider failure" })
      ;(deps.clock as FakeClock).value = until + 1
      await tick(runDir, deps)
      await tick(runDir, deps)

      state = readState(runDir) as RunState
      expect(state.steps.s1.retries).toBe(1)
      expect(state.providerBackoffCount).toBe(1)
      expect(state.steps.s1.summary).toBe("some unrelated provider failure")
    })

    test("a retried record's dispatch-time failure classifies from its own message", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error retry(1) skip
`)
      child.reply = () => null
      await tick(runDir, deps)
      child.stateOf = idle(clock.now(), {
        idleError: "request-concurrency-queue: no slot within 5000ms",
      })
      clock.advance(61_000)
      await tick(runDir, deps)
      clock.advance(61_000)
      await tick(runDir, deps)

      let state = readState(runDir) as RunState
      expect(state.providerBackoffCount).toBe(1)
      const until = state.steps.s1.backoffUntil ?? 0
      child.failCreate = "some unrelated provider failure"
      ;(deps.clock as FakeClock).value = until + 1
      await tick(runDir, deps)

      state = readState(runDir) as RunState
      expect(state.steps.s1.retries).toBe(1)
      expect(state.providerBackoffCount).toBe(1)
      expect(state.steps.s1.summary).toContain("some unrelated provider failure")
    })

    test("an adopted late failed return classifies from its own summary", async () => {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error retry(1) skip
`)
      child.reply = () => null
      await tick(runDir, deps)
      const dispatch = child.last()
      if (!dispatch) throw new Error("no dispatch")
      child.stateOf = idle(clock.now(), {
        idleError: "request-concurrency-queue: no slot within 5000ms",
      })
      clock.advance(61_000)
      await tick(runDir, deps)
      clock.advance(61_000)
      await tick(runDir, deps)

      let state = readState(runDir) as RunState
      expect(state.providerBackoffCount).toBe(1)
      expect(state.steps.s1.lostReturn).toBe(true)
      const until = state.steps.s1.backoffUntil ?? 0
      writeJsonAtomic(dispatch.mailboxPath, {
        step: "s1",
        session: dispatch.sessionID,
        status: "failed",
        summary: "some unrelated provider failure",
        artifacts: [],
      })
      ;(deps.clock as FakeClock).value = until + 1
      await tick(runDir, deps)

      state = readState(runDir) as RunState
      expect(state.steps.s1.retries).toBe(1)
      expect(state.providerBackoffCount).toBe(1)
      expect(state.steps.s1.summary).toBe("some unrelated provider failure")
      expect(child.dispatches).toHaveLength(1)
    })
  })

  describe("a late return after a lost-return failure", () => {
    function events(runDir: string): Array<Record<string, unknown>> {
      return readLog(runDir, 0).map((line) => JSON.parse(line) as Record<string, unknown>)
    }

    async function failFirstAttempt() {
      const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md on_error retry(1) stop
`)
      child.reply = () => null
      await tick(runDir, deps)
      const dispatch = child.last()
      if (!dispatch) throw new Error("no dispatch")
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
      // First grace nudges; the second grace produces the lost-return failure.
      clock.advance(61_000)
      await tick(runDir, deps)
      clock.advance(61_000)
      await tick(runDir, deps)
      const failed = readState(runDir) as RunState
      expect(failed.steps.s1.status).toBe("pending")
      expect(failed.steps.s1.retries).toBe(1)
      return { runDir, deps, child, clock, dispatch }
    }

    test("adopts attempt 1's late return instead of re-dispatching", async () => {
      const { runDir, deps, child, clock, dispatch } = await failFirstAttempt()
      expect(dispatch.mailboxPath).toBe(sessionMailboxPath(runDir, "s1", dispatch.sessionID, 1))
      writeJsonAtomic(dispatch.mailboxPath, {
        step: "s1",
        session: dispatch.sessionID,
        status: "ok",
        summary: "late but finished",
        artifacts: [],
      })

      // Past the retry backoff the pending step would normally re-dispatch.
      clock.advance(60_000)
      await tick(runDir, deps)

      const state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("done")
      expect(state.steps.s1.summary).toBe("late but finished")
      expect(state.consumed.consecutive_errors).toBe(0)
      expect(child.dispatches).toHaveLength(1)

      const log = events(runDir)
      expect(
        log.filter((entry) => entry.event === "dispatch" && entry.attempt === 2),
      ).toHaveLength(0)
      expect(
        log.filter((entry) => entry.event === "return" && entry.step === "s1" && entry.attempt === 1),
      ).toHaveLength(1)
      expect(
        log.filter((entry) => entry.event === "done" && entry.step === "s1"),
      ).toHaveLength(1)
    })

    test("moves a canonical mailbox from another session aside before the retry", async () => {
      const { runDir, deps, child, clock, dispatch } = await failFirstAttempt()
      writeJsonAtomic(mailboxPath(runDir, "s1"), {
        step: "s1",
        session: "someone-else",
        status: "ok",
        summary: "not this attempt",
        artifacts: [],
      })

      clock.advance(60_000)
      await tick(runDir, deps)

      const state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
      expect(state.steps.s1.sessionID).not.toBe(dispatch.sessionID)
      expect(state.steps.s1.summary).toBeUndefined()
      expect(child.dispatches).toHaveLength(2)
      expect(existsSync(join(runDir, "mailbox", "s1.aside-attempt-1.json"))).toBe(true)
    })
  })

  test("a failed return follows the policy and never reaches done", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    child.reply = () => ({ status: "failed", summary: "boom" })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
  })

  test("a fail_fast log record carries the class and no child message text", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    const raw = 'No tool named "secret_tool" with args {"path":"/home/x"}'
    child.failCreate = raw
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.stopReason).toBe("fail_fast")
    const record = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .find((entry) => entry.event === "fail_fast")
    expect(record).toBeDefined()
    expect(record.class).toBe("fail_fast")
    expect(record.message).toBeUndefined()
    expect(JSON.stringify(record)).not.toContain("secret_tool")
  })

  test("a routed question prompt carries the child-supplied context", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    child.reply = () => ({
      status: "ok",
      summary: "needs a decision",
      question: { text: "Which one?", context: "TASK_CONTEXT_MARKER" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect(child.originPrompts).toHaveLength(1)
    expect(child.originPrompts[0].text).toContain("TASK_CONTEXT_MARKER")
  })

  test("dispatches a fresh session per step with a complete brief", async () => {
    const { runDir, deps, child } = await boot(`macro two
step select
step commit
`)
    child.reply = () => ({ status: "ok", summary: "ok" })
    await tick(runDir, deps)
    await tick(runDir, deps)
    await tick(runDir, deps)

    expect(child.dispatches).toHaveLength(2)
    const [first, second] = child.dispatches
    expect(first.sessionID).not.toBe(second.sessionID)
    expect(first.text).toContain("Step id: s1")
    expect(first.text).toContain("Verb: select")
    expect(first.text).toContain("skill: task_select")
    expect(first.text).toContain("needs_operator_decision")
    expect(first.text).toContain(sessionMailboxPath(runDir, "s1", first.sessionID, 1))
    expect(first.text).not.toContain(mailboxPath(runDir, "s1"))
    expect(first.text).toContain("Return contract")
    expect(second.text).toContain("nothing to commit")

    const state = readState(runDir) as RunState
    expect(state.steps.s1.sessionID).toBe(first.sessionID)
    expect(state.steps.s2.sessionID).toBe(second.sessionID)
  })

  test("an ask step parks without a child; a checkpoint writes and advances", async () => {
    const { runDir, deps, child } = await boot(`macro asker
ask "Which task first?"
checkpoint
step implement tasks/alpha.md
`)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps.s1.status).toBe("parked")
    expect(child.dispatches).toHaveLength(0)

    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(0)
  })

  test("a checkpoint step writes its file and advances without a child", async () => {
    const { runDir, deps, child } = await boot(`macro check
checkpoint
step implement tasks/alpha.md
`)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(child.dispatches).toHaveLength(1)
    expect(child.dispatches[0].stepId).toBe("s2")
  })

  test("advances from the mailbox after a compaction, not from a transcript", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatch = child.last()
    if (!dispatch) throw new Error("no dispatch")
    // A compaction happened; the child writes its mailbox after it.
    writeJsonAtomic(dispatch.mailboxPath, {
      step: "s1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
  })

  test("two ticks over unchanged state dispatch no second child", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    child.reply = () => null
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)
  })

  test("a finished run records run.result and a per-item outcome", async () => {
    const { runDir, deps } = await boot(SINGLE)
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.result).toBe("done")
    const outcomes = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((record) => record.event === "outcome")
    expect(outcomes.length).toBeGreaterThan(0)
    expect(outcomes[0].status).toBe("done")
  })

  test("an operator stop abandons the in-flight step and never advances", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatch = child.last()
    if (!dispatch) throw new Error("no dispatch")
    writeJsonAtomic(join(runDir, "control"), { verb: "stop", at: new Date().toISOString() })
    await tick(runDir, deps)

    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.steps.s1.status).toBe("abandoned")

    writeJsonAtomic(dispatch.mailboxPath, {
      step: "s1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("abandoned")
    expect(state.run.status).toBe("stopped")
  })

  test("an operator stop stores the logged stop tokens on the step record", async () => {
    const { runDir, deps, child, clock } = await boot(SINGLE)
    child.reply = () => null
    child.usageOf = () => 55
    await tick(runDir, deps)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    const stopped = readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((entry) => entry.event === "stop" && entry.step === "s1")
    expect(stopped?.tokens).toBe(55)
    expect(state.steps.s1.tokens).toBe(stopped?.tokens as number)
    expect(state.spentTokens).toBe(55)
  })

  test("a dispatch failure stores the logged dispatch_failed tokens on the step record", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    child.usageOf = () => 25
    child.failPrompt = "some unrelated provider failure"
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    const failed = readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((entry) => entry.event === "dispatch_failed" && entry.step === "s1")
    expect(failed?.tokens).toBe(25)
    expect(state.steps.s1.tokens).toBe(failed?.tokens as number)
    expect(state.spentTokens).toBe(25)
  })

  test("a bound-overrun retry stores the logged bound_overrun tokens on the step record", async () => {
    const { runDir, deps, child, clock } = await boot(`macro overrun
step implement tasks/alpha.md bound=1s
`)
    child.reply = () => null
    child.usageOf = () => 40
    await tick(runDir, deps)
    clock.advance(1_500)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    const overrun = boundOverrunLines(runDir)[0]
    expect(overrun.tokens).toBe(40)
    expect(state.steps.s1.tokens).toBe(overrun.tokens as number)
    expect(state.spentTokens).toBe(40)
  })

  test("a terminal bound overrun stores the logged bound_overrun tokens on the step record", async () => {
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
    const lines = boundOverrunLines(runDir)
    expect(lines).toHaveLength(2)
    const terminal = lines[1]
    expect(terminal.tokens).toBe(30)
    expect(state.steps.s1.tokens).toBe(terminal.tokens as number)
  })

  test("spentTokens counts each overrun session once across retry and terminal failure", async () => {
    const { runDir, deps, child, clock } = await boot(`macro overrun
step implement tasks/alpha.md bound=1s
`)
    child.reply = () => null
    child.usageOf = (sessionID) => (sessionID === "child-1" ? 30 : 20)
    await tick(runDir, deps)
    clock.advance(1_500)
    await tick(runDir, deps)
    clock.advance(1_500)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    const lines = boundOverrunLines(runDir)
    expect(lines.map((line) => line.tokens)).toEqual([30, 20])
    expect(state.spentTokens).toBe(50)
    expect(state.consumed.tokens).toBe(50)
  })
})

describe("abandoned child interrupt outcome", () => {
  function events(runDir: string): Array<Record<string, unknown>> {
    return readLog(runDir, 0).map((line) => JSON.parse(line) as Record<string, unknown>)
  }

  function interruptLines(runDir: string): Array<Record<string, unknown>> {
    return events(runDir).filter((entry) => entry.event === "child_interrupt")
  }

  function stoppedChild(at: number) {
    return {
      outcome: "interrupted" as const,
      idleAt: at,
      busyAt: at,
      background: false,
      backgroundObserved: true,
      liveDescendant: false,
      idleError: null,
    }
  }

  function busyChild(at: number) {
    return {
      outcome: null,
      idleAt: null,
      busyAt: at,
      background: false,
      backgroundObserved: true,
      liveDescendant: false,
      idleError: null,
    }
  }

  test("an operator stop interrupts the child before archiving and logs its stopped outcome", async () => {
    const { runDir, deps, child, clock } = await boot(SINGLE)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatch = child.last()
    if (!dispatch) throw new Error("no dispatch")
    child.stateOf = () => stoppedChild(clock.now())
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)

    const line = interruptLines(runDir).find((entry) => entry.session === dispatch.sessionID)
    expect(line).toMatchObject({
      event: "child_interrupt",
      session: dispatch.sessionID,
      step: "s1",
      outcome: "stopped",
    })
    expect(child.interrupted).toContain(dispatch.sessionID)
    const interruptedAt = child.callOrder.indexOf(`interrupt:${dispatch.sessionID}`)
    const archivedAt = child.callOrder.indexOf(`archive:${dispatch.sessionID}`)
    expect(interruptedAt).toBeGreaterThanOrEqual(0)
    expect(archivedAt).toBeGreaterThan(interruptedAt)
  })

  test("a failing interrupt, a still-busy read, and a null read are logged as not stopped", async () => {
    const cases: Array<{
      name: string
      setup: (child: FakeChild, clock: FakeClock) => void
      outcome: string
      error?: string
    }> = [
      {
        name: "interrupt throws",
        setup: (child, clock) => {
          child.interruptError = "host refused interrupt"
          child.stateOf = () => stoppedChild(clock.now())
        },
        outcome: "interrupt_failed",
        error: "host refused interrupt",
      },
      {
        name: "session stays busy",
        setup: (child, clock) => {
          child.stateOf = () => busyChild(clock.now())
        },
        outcome: "still_busy",
      },
      {
        name: "state read is null",
        setup: (child) => {
          child.stateOf = () => null
        },
        outcome: "unverifiable",
      },
    ]
    for (const scenario of cases) {
      const { runDir, deps, child, clock } = await boot(SINGLE)
      child.reply = () => null
      await tick(runDir, deps)
      const dispatch = child.last()
      if (!dispatch) throw new Error("no dispatch")
      scenario.setup(child, clock)
      writeControl(runDir, "stop", clock.now())
      await tick(runDir, deps)

      const lines = interruptLines(runDir).filter((entry) => entry.session === dispatch.sessionID)
      expect({ name: scenario.name, count: lines.length }).toEqual({ name: scenario.name, count: 1 })
      expect({ name: scenario.name, outcome: lines[0]?.outcome }).toEqual({
        name: scenario.name,
        outcome: scenario.outcome,
      })
      if (scenario.error !== undefined) {
        expect(lines[0]?.error).toBe(scenario.error)
      }
      // The archive still proceeds even when the interrupt is unconfirmed.
      expect(child.archived.map((entry) => entry.sessionID)).toContain(dispatch.sessionID)
    }
  })

  test("a later return from the abandoned session is not accepted into the stopped run", async () => {
    const { runDir, deps, child, clock } = await boot(SINGLE)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatch = child.last()
    if (!dispatch) throw new Error("no dispatch")
    child.stateOf = () => stoppedChild(clock.now())
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)

    writeJsonAtomic(dispatch.mailboxPath, {
      step: "s1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "late return",
      artifacts: [],
    })
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.steps.s1.status).toBe("abandoned")
  })
})

describe("bound clock exclusions", () => {
  const BOUNDED = `macro one
step implement tasks/alpha.md bound=1s
`

  test("an operator pause stops the bound clock and a resume restarts it", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)

    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("paused")

    clock.advance(60_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(boundOverrunLines(runDir)).toHaveLength(0)

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps.s1.status).toBe("dispatched")

    // The remaining bound is measured from the resume, not from the dispatch.
    clock.advance(2_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(boundOverrunLines(runDir)).toHaveLength(1)
  })

  test("a pause control consumed on a non-running run logs one pause_ignored and changes no status", async () => {
    const nonRunning: Record<Exclude<RunStatus, "running">, true> = {
      paused: true,
      awaiting_operator: true,
      stopped: true,
      failed: true,
      done: true,
    }
    for (const status of Object.keys(nonRunning) as Array<Exclude<RunStatus, "running">>) {
      const { runDir, deps, clock } = await boot(SINGLE)
      const state = readState(runDir) as RunState
      state.run.status = status
      writeState(runDir, state)
      writeControl(runDir, "pause", clock.now())
      await tick(runDir, deps)
      expect({ status, after: (readState(runDir) as RunState).run.status }).toEqual({
        status,
        after: status,
      })
      const ignored = readLog(runDir, 0)
        .map((line) => JSON.parse(line) as { event?: string; status?: string })
        .filter((entry) => entry.event === "pause_ignored")
        .map((entry) => ({ event: entry.event, status: entry.status }))
      expect({ status, ignored }).toEqual({ status, ignored: [{ event: "pause_ignored", status }] })
    }
  })

  test("a pending child question pauses the bound until the reply lands", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)

    child.pendingQuestion = true
    clock.advance(500)
    await tick(runDir, deps)
    clock.advance(30_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(boundOverrunLines(runDir)).toHaveLength(0)

    // The tick that observes the cleared question closes the interval, so the
    // remaining bound is measured from that tick.
    child.pendingQuestion = false
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.boundPausedAt).toBeUndefined()

    clock.advance(2_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(boundOverrunLines(runDir)).toHaveLength(1)
  })

  test("an operator pause overlapping a child question is excluded once", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=10s
`)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatchedAt = (readState(runDir) as RunState).steps.s1.dispatchedAt as number

    // Pause for two seconds.
    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    clock.advance(2_000)

    // The child asks while the run is still paused, and the resume must not
    // close an interval the live question still needs.
    child.pendingQuestion = true
    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps.s1.boundPausedAt).toBe(dispatchedAt)

    // Three more waiting seconds, then the reply: the union is counted once.
    clock.advance(3_000)
    child.pendingQuestion = false
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.boundPausedAt).toBeUndefined()
    expect(state.steps.s1.boundPausedMs).toBe(5_000)
    expect(boundOverrunLines(runDir)).toHaveLength(0)
  })

  test("a budget pause does not charge its wait to an in-flight step's bound", async () => {
    const repo = tempRepo({
      "a.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
      "b.md": "---\nstatus: open\ndescription: b\n---\n\n# B\n",
    })
    const { runDir, deps, child, clock } = await boot(`macro pool
budget iterations=1
foreach tasks(status=open) as task parallel 2
  step implement $task bound=1s
end
`, repo)
    child.reply = () => null
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    expect(state.run.stopReason).toBe("budget")
    expect(state.steps["s2@t1"].status).toBe("dispatched")

    clock.advance(60_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps["s2@t1"].status).toBe("dispatched")
    expect(boundOverrunLines(runDir)).toHaveLength(0)

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps["s2@t1"].status).toBe("dispatched")
    expect(state.steps["s2@t1"].boundPausedMs).toBe(60_000)
    expect(boundOverrunLines(runDir)).toHaveLength(0)
  })

  test("a re-dispatch after a bound_overrun starts a fresh bound", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)

    clock.advance(1_500)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(child.dispatches).toHaveLength(2)
    expect(state.steps.s1.dispatchedAt).toBe(clock.now())
    expect(state.steps.s1.boundPausedMs).toBe(0)

    // The second attempt gets the full bound rather than the first attempt's age.
    clock.advance(900)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(boundOverrunLines(runDir)).toHaveLength(1)

    clock.advance(200)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(boundOverrunLines(runDir)).toHaveLength(2)
  })

  test("a normally running step with no pause, question, or question method still dies at its bound", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)

    clock.advance(1_001)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(boundOverrunLines(runDir)).toHaveLength(1)

    // A spawner that does not model the question seam reads as no question.
    const bare = await boot(BOUNDED)
    bare.child.reply = () => null
    bare.deps.spawner.questionPending = undefined
    await tick(bare.runDir, bare.deps)
    bare.clock.advance(1_001)
    await tick(bare.runDir, bare.deps)
    const bareState = readState(bare.runDir) as RunState
    expect(bareState.steps.s1.retries).toBe(1)
    expect(boundOverrunLines(bare.runDir)).toHaveLength(1)
  })

  test("a first-observed question opens at the last tick, so a sub-tick bound never fires on the ask", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatchedAt = (readState(runDir) as RunState).steps.s1.dispatchedAt as number
    const lastTickAt = (readState(runDir) as RunState).run.lastTickAt as number

    child.pendingQuestion = true
    // No tick between the ask and this one, and the jump clears both the 1s
    // bound and the plugin's 30s tick interval; the interval opens at the
    // previous tick instead of here.
    clock.advance(35_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.boundPausedAt).toBe(lastTickAt)
    expect(state.steps.s1.boundPausedAt).not.toBe(clock.now())
    expect(state.steps.s1.boundPausedAt).toBe(dispatchedAt)
    expect(boundOverrunLines(runDir)).toHaveLength(0)

    child.pendingQuestion = false
    await tick(runDir, deps)
    clock.advance(2_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(boundOverrunLines(runDir)).toHaveLength(1)
  })
})

describe("stall gap exclusion", () => {
  const BOUNDED = `macro one
step implement tasks/alpha.md bound=1s
`

  /** The log's `stall_gap` events, one per ticker outage longer than `STALE_MS`. */
  function stallLines(runDir: string): Array<Record<string, unknown>> {
    return readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === "stall_gap")
  }

  test("a ticker outage longer than the stale window neither kills the step nor counts as consumed time", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    child.stateOf = () => ({
      outcome: null,
      idleAt: null,
      busyAt: clock.now(),
      background: false,
      backgroundObserved: false,
      liveDescendant: true,
      idleError: null,
    })
    await tick(runDir, deps)
    const dispatchedAt = (readState(runDir) as RunState).steps.s1.dispatchedAt as number

    // Five minutes with no tick clears both the 1s bound and the two-minute
    // stale window; the gap is excluded instead of killing the live step.
    clock.advance(5 * 60_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(boundOverrunLines(runDir)).toHaveLength(0)
    expect(state.steps.s1.boundPausedMs).toBe(clock.now() - dispatchedAt)
    expect(state.steps.s1.boundPausedAt).toBeUndefined()

    // The exclusion shortens the kill by the gap rather than disabling it: the
    // next 1s of active time still runs the bound out.
    clock.advance(1_500)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(boundOverrunLines(runDir)).toHaveLength(1)
  })

  test("a tick interval shorter than the stale window leaves the bound unchanged", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=5m
`)
    child.reply = () => null
    await tick(runDir, deps)
    const before = (readState(runDir) as RunState).steps.s1.boundPausedMs

    clock.advance(30_000)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.boundPausedMs).toBe(before)
    expect(stallLines(runDir)).toHaveLength(0)
    expect(boundOverrunLines(runDir)).toHaveLength(0)
  })

  test("a pause spanning a stall gap banks one interval from the last observed tick", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatched = readState(runDir) as RunState
    const lastTickAt = dispatched.run.lastTickAt as number

    // The pause lands half a second after the dispatch tick, so the pause
    // instant and the last observed tick are distinct.
    clock.advance(500)
    const pauseAt = clock.now()
    writeControl(runDir, "pause", clock.now())
    clock.advance(5 * 60_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    expect(state.steps.s1.status).toBe("dispatched")
    expect(boundOverrunLines(runDir)).toHaveLength(0)
    // The gap opened at the last observed tick, and the pause kept that one
    // interval open instead of charging a second one from the pause instant.
    expect(state.steps.s1.boundPausedAt).toBe(lastTickAt)
    expect(state.steps.s1.boundPausedAt).not.toBe(pauseAt)

    clock.advance(60_000)
    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.boundPausedMs).toBe(clock.now() - lastTickAt)
    expect(boundOverrunLines(runDir)).toHaveLength(0)
  })

  test("the stall_gap line carries the gap in milliseconds and each record it opened", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)

    clock.advance(5 * 60_000)
    await tick(runDir, deps)
    const lines = stallLines(runDir)
    expect(lines).toHaveLength(1)
    expect(lines[0].gapMs).toBe(5 * 60_000)
    expect(lines[0].steps).toEqual(["s1"])
  })

  test("stall_gap records whether the prior tick was in flight, slow, or the runtime was suspended", async () => {
    const causes: unknown[] = []

    // Suspended: the marker is clear and the prior tick's duration is at or
    // below the stale window, so the runtime did not tick during the gap.
    {
      const { runDir, deps, child, clock } = await boot(BOUNDED)
      child.reply = () => null
      await tick(runDir, deps)
      clock.advance(STALE_MS + 1)
      await tick(runDir, deps)
      const lines = stallLines(runDir)
      expect(lines).toHaveLength(1)
      expect(lines[0].gapCause).toBe("suspended")
      causes.push(lines[0].gapCause)
    }

    // Slow: the clock advances past the stale window while the tick is in
    // flight, so its recorded duration exceeds STALE_MS.
    {
      const { runDir, deps, child, clock } = await boot(BOUNDED)
      child.reply = () => {
        clock.advance(STALE_MS + 1)
        return null
      }
      await tick(runDir, deps)
      child.reply = () => null
      await tick(runDir, deps)
      const lines = stallLines(runDir)
      expect(lines).toHaveLength(1)
      expect(lines[0].gapCause).toBe("slow")
      causes.push(lines[0].gapCause)
    }

    // In-flight: a real tick persists its marker before it completes, and a
    // marker left set as a crashed tick would leaves the next gap in-flight.
    {
      const { runDir, deps, child, clock } = await boot(BOUNDED)
      let persistedInFlight: boolean | undefined
      child.reply = () => {
        persistedInFlight = readState(runDir)?.run.tickInFlight
        return null
      }
      await tick(runDir, deps)
      expect(persistedInFlight).toBe(true)
      const crashed = readState(runDir) as RunState
      expect(crashed.run.tickInFlight).toBeUndefined()
      crashed.run.tickInFlight = true
      writeState(runDir, crashed)
      clock.advance(STALE_MS + 1)
      await tick(runDir, deps)
      const lines = stallLines(runDir)
      expect(lines).toHaveLength(1)
      expect(lines[0].gapCause).toBe("in-flight")
      causes.push(lines[0].gapCause)
    }

    // A constant gapCause across the three scenarios fails here.
    expect(new Set(causes).size).toBe(3)
  })

  test("a child question observed after a stall gap opens at the last tick and banks once", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)
    const lastTickAt = (readState(runDir) as RunState).run.lastTickAt as number

    child.pendingQuestion = true
    clock.advance(5 * 60_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.boundPausedAt).toBe(lastTickAt)
    const lines = stallLines(runDir)
    expect(lines).toHaveLength(1)
    expect(lines[0].steps).toEqual(["s1"])
    expect(boundOverrunLines(runDir)).toHaveLength(0)

    child.pendingQuestion = false
    clock.advance(30_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.boundPausedAt).toBeUndefined()
    // The gap and the question are one interval from the last observed tick.
    expect(state.steps.s1.boundPausedMs).toBe(clock.now() - lastTickAt)
    expect(boundOverrunLines(runDir)).toHaveLength(0)
  })

  test("an unreadable child after a stall gap waits out its re-armed bound", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    child.stateOf = () => null
    await tick(runDir, deps)
    const dispatchedAt = (readState(runDir) as RunState).steps.s1.dispatchedAt as number

    clock.advance(5 * 60_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.retries).toBe(0)
    expect(state.steps.s1.boundPausedMs).toBe(clock.now() - dispatchedAt)
    expect(boundOverrunLines(runDir)).toHaveLength(0)

    // The lost-return branch cannot fire without a child state, so the step
    // waits out its re-armed bound instead of failing on the resume tick.
    clock.advance(2_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(boundOverrunLines(runDir)).toHaveLength(1)
  })

  test("a gap opens no earlier than the record's dispatch, so no pre-dispatch stretch is banked", async () => {
    const { runDir, deps, child, clock } = await boot(BOUNDED)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatched = readState(runDir) as RunState
    const dispatchedAt = dispatched.steps.s1.dispatchedAt as number

    // The tick that dispatched the record wrote it and died before its final
    // `lastTickAt` write, so the stored last tick precedes the dispatch.
    dispatched.run.lastTickAt = dispatchedAt - 30_000
    writeState(runDir, dispatched)

    clock.advance(5 * 60_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.boundPausedMs).toBe(clock.now() - dispatchedAt)
    expect(boundOverrunLines(runDir)).toHaveLength(0)

    // The clamp leaves the bound armed: 2s of active time past its 1s bound
    // still kills the step.
    clock.advance(2_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(boundOverrunLines(runDir)).toHaveLength(1)
  })
})

describe("startRun", () => {
  test("writes spec.json and state.json with the run's identity and budget", async () => {
    const { runDir, spec, runId } = await boot(`macro identified
budget iterations=7 reminder_minutes=12
step implement tasks/alpha.md
`)
    const stored = JSON.parse(readFileSync(join(runDir, "spec.json"), "utf8"))
    expect(stored.sourceHash).toBe(spec.sourceHash)
    expect(stored.name).toBe("identified")

    const state = readState(runDir) as RunState
    expect(state.run.id).toBe(runId)
    expect(state.run.childAgent).toBe("build")
    expect(state.origin.sessionID).toBe("origin-1")
    expect(state.budget.reminder_minutes).toBe(12)
    expect(state.budgetOrigin).toBe(Date.parse(state.run.startedAt))
  })

  test("writes .macro-loop/.gitignore so run state never enters a commit", async () => {
    const repo = tempRepo()
    execFileSync("git", ["init", "-q"], { cwd: repo })
    const { runDir } = await boot(SINGLE, repo)
    expect(readFileSync(join(repo, ".macro-loop", ".gitignore"), "utf8")).toBe("*\n")
    const ignored = execFileSync("git", ["check-ignore", "-q", statePath(runDir)], {
      cwd: repo,
      stdio: "pipe",
    })
    expect(ignored.length).toBe(0)
  })

  test("an unknown agent is refused before any run directory or seed commit exists", async () => {
    // A dirty fixture: the task file is uncommitted, so a seed commit would
    // carry it and move HEAD. The refusal must leave both facts untouched.
    const repo = tempRepo({ "a.md": "x" })
    const head = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
    const deps = { ...makeDeps(new FakeClock(), new FakeChild()), agentExists: async () => false }
    const specPath = writeSpec(repo, SINGLE)

    await expect(
      startRun({ specPath, repo, agent: "bulid", originSessionID: "origin-1", deps }),
    ).rejects.toThrow(/unknown agent 'bulid'/)

    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
    expect(
      execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    ).toBe(head)
    expect(
      execFileSync("git", ["-C", repo, "status", "--porcelain", "--untracked-files=all"], {
        encoding: "utf8",
      }),
    ).toContain("tasks/a.md")
  })

  test("a known agent still creates the run when agentExists is present", async () => {
    const repo = tempRepo()
    const deps = { ...makeDeps(new FakeClock(), new FakeChild()), agentExists: async () => true }
    const specPath = writeSpec(repo, SINGLE)

    const started = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    const state = readState(started.runDir) as RunState
    expect(state.run.id).toBe(started.runId)
  })

  test("materializes the work set and the instance sequence once", async () => {
    const repo = tempRepo({
      "one_task.md": "---\nstatus: open\nscope: demo\ndescription: one\n---\n\n# One\n",
      "two_task.md": "---\nstatus: open\nscope: demo\ndescription: two\n---\n\n# Two\n",
    })
    const { runDir } = await boot(`macro walk
foreach files(glob=tasks/*.md) as task
  step implement $task
end
`, repo)
    const state = readState(runDir) as RunState
    expect(state.run.workSet.map((item) => item.id)).toEqual([
      "tasks/one_task.md",
      "tasks/two_task.md",
    ])
    expect(state.instances.map((instance) => instance.id)).toEqual(["s2@t1", "s2@t2"])
  })
})

describe("foreach and repeat walks", () => {
  test("a foreach walk dispatches one child per work item under its own id", async () => {
    const repo = tempRepo({
      "a_task.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
      "b_task.md": "---\nstatus: open\ndescription: b\n---\n\n# B\n",
    })
    const { runDir, deps, child } = await boot(`macro walk
foreach files(glob=tasks/*.md) as task
  step implement $task
end
`, repo)
    for (let i = 0; i < 6; i++) await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@t1", "s2@t2"])
    expect(child.dispatches[0].text).toContain("tasks/a_task.md")
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
  })

  test("a post-finish brief renders the archived task path instead of the missing pre-archive path", async () => {
    const repo = tempRepo({
      "a_task.md": "---\nstatus: implemented\ndescription: a\n---\n\n# A\n",
    })
    const { runDir, deps, child } = await boot(`macro archive
foreach files(glob=tasks/*.md) as task
  step finish
  step implement $task
end
`, repo)
    child.reply = (context) => {
      if (context.text.includes("Verb: finish")) {
        mkdirSync(join(context.directory, "tasks", "archive"), { recursive: true })
        renameSync(
          join(context.directory, "tasks", "a_task.md"),
          join(context.directory, "tasks", "archive", "a_task.md"),
        )
      }
      return { status: "ok", summary: "ok" }
    }
    for (let i = 0; i < 8; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[0].text).toContain("Verb: finish")
    const brief = child.dispatches[1].text
    expect(brief).toContain("Verb: implement")
    const lines = brief.split("\n")
    const workLine = lines.find((line) => line.startsWith("Work item:")) ?? ""
    const argsLine = lines.find((line) => line.startsWith("Arguments:")) ?? ""
    expect(workLine).toContain("tasks/archive/a_task.md")
    expect(workLine).not.toContain("tasks/a_task.md")
    expect(argsLine).toContain("tasks/archive/a_task.md")
    expect(argsLine).not.toContain("tasks/a_task.md")
    expect(brief).not.toContain("tasks/a_task.md")
  })

  test("a repeat's second round dispatches under a new id and round one never blocks", async () => {
    const { runDir, deps, child } = await boot(`macro loop
repeat max_rounds=3 on_unmet stop
  step audit
until audit_stamped
`)
    const summaries = ["pending review", "audited"]
    child.reply = (context) => ({
      status: "ok",
      summary: summaries[context.index] ?? "pending review",
    })
    for (let i = 0; i < 6; i++) await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@r1", "s2@r2"])
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
  })

  test("an unmet round with rounds left is decided and releases the next one", async () => {
    const { runDir, deps, child } = await boot(`macro loop
repeat max_rounds=3 on_unmet stop
  step audit
until audit_stamped
`)
    child.reply = (context) =>
      context.index === 0
        ? { status: "ok", summary: "pending review" }
        : { status: "ok", summary: "audited" }
    for (let i = 0; i < 6; i++) await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@r1", "s2@r2"])
    // Round one is decided as unmet before round two dispatches; the met round
    // two then decides the remainder as skipped.
    expect(state.decidedRounds).toEqual(["s1|#1", "s1|#2", "s1|#3"])
    expect(state.steps["s2@r3"].status).toBe("skipped")
  })

  test("max_rounds applies on_unmet when until never holds", async () => {
    const { runDir, deps, child } = await boot(`macro loop
repeat max_rounds=2 on_unmet stop
  step audit
until audit_stamped
`)
    child.reply = () => ({ status: "ok", summary: "pending review" })
    for (let i = 0; i < 8; i++) await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(2)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
  })

  test("a loop-level abandon leaves the work item and never runs its later steps", async () => {
    const repo = tempRepo({
      "a_task.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
      "b_task.md": "---\nstatus: open\ndescription: b\n---\n\n# B\n",
    })
    const { runDir, deps, child } = await boot(`macro backlog
foreach files(glob=tasks/*.md) as task
  repeat max_rounds=2 on_unmet abandon
    step audit
  until audit_stamped
  step finish
  step push
end
`, repo)
    child.reply = (context) => {
      if (context.text.includes("Verb: audit")) return { status: "ok", summary: "pending review" }
      return { status: "ok", summary: "ok" }
    }
    for (let i = 0; i < 12; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    // Each item runs its two audit rounds, then leaves without finish or push.
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual([
      "s3@t1.r1",
      "s3@t1.r2",
      "s3@t2.r1",
      "s3@t2.r2",
    ])
    expect(child.dispatches.every((dispatch) => dispatch.text.includes("Verb: audit"))).toBe(true)
  })

  test("a repeat outside any work item falls back to exiting the loop on abandon", async () => {
    const { runDir, deps, child } = await boot(`macro loop
repeat max_rounds=2 on_unmet abandon
  step audit
until audit_stamped
step push
`)
    child.reply = (context) => {
      if (context.text.includes("Verb: audit")) return { status: "ok", summary: "pending review" }
      return { status: "ok", summary: "ok" }
    }
    for (let i = 0; i < 8; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@r1", "s2@r2", "s3"])
  })

  test("a skipped final round evaluates on_unmet and stops before the step after the repeat", async () => {
    const { runDir, deps, child } = await boot(`macro loop
repeat max_rounds=2 on_unmet stop
  step audit on_error skip
until audit_stamped
step push
`)
    child.reply = () => ({ status: "failed", summary: "boom" })
    for (let i = 0; i < 8; i++) await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@r1", "s2@r2"])
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
  })

  test("a checkpoint final round evaluates on_unmet and stops before the step after the repeat", async () => {
    const { runDir, deps, child } = await boot(`macro loop
repeat max_rounds=2 on_unmet stop
  step audit on_error skip
  checkpoint note
until audit_stamped
step push
`)
    child.reply = () => ({ status: "failed", summary: "boom" })
    for (let i = 0; i < 10; i++) await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@r1", "s2@r2"])
    const checkpoints = state.instances.filter((instance) => instance.verb === "checkpoint")
    expect(checkpoints).toHaveLength(2)
    for (const instance of checkpoints) {
      expect(state.steps[instance.id]?.status).toBe("done")
    }
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
  })

  test("an answered ask final round evaluates on_unmet and stops before the step after the repeat", async () => {
    const { runDir, deps, child } = await boot(`macro loop
repeat max_rounds=2 on_unmet stop
  step audit on_error skip
  ask "ok?"
until audit_stamped
step push
`)
    child.reply = () => ({ status: "failed", summary: "boom" })
    let answers = 0
    for (let i = 0; i < 20; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "stopped" || current.run.status === "done") break
      if (current.run.status === "awaiting_operator") {
        const parked = Object.values(current.steps).find((record) => record.status === "parked")
        if (!parked) throw new Error("awaiting_operator with no parked step")
        writeAnswer(runDir, {
          id: parked.id,
          answer: "ok",
          by: "operator",
          at: new Date().toISOString(),
        })
        answers += 1
      }
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    expect(answers).toBe(2)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@r1", "s2@r2"])
    const asks = state.instances.filter((instance) => instance.verb === "ask")
    for (const instance of asks) {
      expect(state.steps[instance.id]?.status).toBe("done")
    }
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
  })

  test("select exclusion skips an item with an unresolved operator decision", async () => {
    const { runDir, deps, child } = await boot(`macro pick
step select on_error skip
step implement tasks/alpha.md
`)
    child.reply = (context) =>
      context.index === 0
        ? { status: "failed", summary: "needs_operator_decision" }
        : { status: "ok", summary: "ok" }
    for (let i = 0; i < 4; i++) await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s1", "s2"])
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("skipped")
    expect(state.run.status).toBe("done")
  })
})

describe("finding regressions", () => {
  test("finding 1: a re-park waits for a fresh answer while the consumed answer stays durable", async () => {
    const { runDir, deps, child, clock } = await boot(SINGLE)
    child.reply = () => ({
      status: "ok",
      summary: "need a decision",
      question: { text: "Continue?" },
    })

    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("parked")

    clock.advance(1000)
    writeAnswer(runDir, {
      id: "s1",
      answer: "first",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)

    clock.advance(1000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("parked")

    // The durable first answer predates this question; it must not settle it.
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("parked")

    clock.advance(1000)
    writeAnswer(runDir, {
      id: "s1",
      answer: "second",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(3)
    expect(child.dispatches[2].text).toContain("second")
  })

  test("an outer repeat runs its whole round, nested repeat included, before its until decides", async () => {
    const { runDir, deps, child } = await boot(`macro nested
repeat max_rounds=2 on_unmet stop
  step audit on_error skip
  repeat max_rounds=2 on_unmet skip
    step review on_error skip
  until review_clean
until audit_stamped
step push
`)
    child.reply = (context) => {
      if (context.text.includes("Verb: audit")) return { status: "ok", summary: "audited" }
      if (context.text.includes("Verb: review")) {
        return {
          status: "ok",
          summary: context.stepId.endsWith(".r1") ? "needs work" : "clean",
        }
      }
      return { status: "ok", summary: "ok" }
    }
    for (let i = 0; i < 20; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    // The outer round ends after its nested repeat's last round, so the review
    // runs before `audit_stamped` exits the outer repeat; no round 2 follows.
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual([
      "s2@r1",
      "s4@r1.r1",
      "s4@r1.r2",
      "s5",
    ])
  })

  test("the brief of an audit inside a repeat names the summary token the predicate reads", async () => {
    const { runDir, deps, child } = await boot(`macro loop
repeat max_rounds=2 on_unmet stop
  step audit on_error skip
until audit_stamped
`)
    await tick(runDir, deps)
    expect(child.dispatches[0].text).toContain('summary must begin with "audited"')
  })

  test("the return contract's question example carries the complete return fields", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    await tick(runDir, deps)
    const example = child.dispatches[0].text
      .split("\n")
      .find((line) => line.includes('"question":'))
    expect(example).toBeDefined()
    for (const field of ['"step":', '"session":', '"status":', '"summary":']) {
      expect(example).toContain(field)
    }
  })

  test("an unattended macro argument's no-questions instruction takes precedence in the bound rule and return contract", async () => {
    const { runDir, deps, child } = await boot(`macro unattended
step implement "This run is unattended: never ask the operator a question. When blocked, return status failed with a concrete summary naming the blocker." bound=1h on_error skip
`)
    await tick(runDir, deps)
    const text = child.dispatches[0].text
    const lines = text.split("\n")
    const argsLine = lines.find((line) => line.startsWith("Arguments:")) ?? ""
    const boundLine = lines.find((line) => line.startsWith("Bound rule:")) ?? ""
    const contractStart = text.indexOf("Return contract:")
    expect(contractStart).toBeGreaterThanOrEqual(0)
    const contract = text.slice(contractStart)
    const precedence =
      "A step's own instruction forbidding questions, such as an unattended macro argument, takes precedence over the question invitation."
    expect(argsLine).toContain("never ask the operator a question")
    expect(boundLine).toContain(precedence)
    expect(contract).toContain(precedence)
    expect(contract).toContain('Include "question"')
  })

  test("a skipped step abandons the rest of its work item", async () => {
    const repo = tempRepo({
      "a.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
      "b.md": "---\nstatus: open\ndescription: b\n---\n\n# B\n",
    })
    const { runDir, deps, child } = await boot(
      `macro afk
foreach tasks(status=open) as task
  step implement on_error skip
  step commit on_error stop
  step audit on_error stop
  step push on_error stop
end
`,
      repo,
    )
    child.reply = (context) =>
      context.text.includes("Verb: implement") && context.text.includes("a.md")
        ? { status: "failed", summary: "cannot implement" }
        : { status: "ok", summary: "ok" }
    for (let i = 0; i < 30; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    const ids = child.dispatches.map((dispatch) => dispatch.stepId)
    // The first item's commit, audit, and push never run; the second item's do.
    expect(ids).toEqual(["s2@t1", "s2@t2", "s3@t2", "s4@t2", "s5@t2"])
  })

  test("an unmet-repeat escalation ends the repeat when answered", async () => {
    const { runDir, deps, child, clock } = await boot(`macro esc
repeat max_rounds=1 on_unmet escalate
  step audit on_error skip
until audit_stamped
step push
`)
    child.reply = (context) =>
      context.text.includes("Verb: audit")
        ? { status: "ok", summary: "pending" }
        : { status: "ok", summary: "ok" }
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")

    clock.advance(1000)
    writeAnswer(runDir, {
      id: state.instances.find((instance) => instance.verb === "audit")!.id,
      answer: "continue anyway",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    await tick(runDir, deps)
    for (let i = 0; i < 10; i++) {
      state = readState(runDir) as RunState
      if (state.run.status === "done" || state.run.status === "stopped") break
      await tick(runDir, deps)
    }
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    const auditDispatches = child.dispatches.filter((dispatch) => dispatch.stepId.startsWith("s2"))
    expect(auditDispatches).toHaveLength(1)
  })

  test("a nested foreach resolves each $name against its own frame", async () => {
    const repo = tempRepo({
      "one.md": "---\nstatus: open\ndescription: one\n---\n\n# One\n",
    })
    mkdirSync(join(repo, "specs"), { recursive: true })
    writeFileSync(join(repo, "specs", "a.md"), "# A\n")
    const { runDir, deps, child } = await boot(
      `macro nested-vars
foreach tasks(status=open) as task
  foreach files(glob=specs/*.md) as f
    step implement $task $f
  end
end
`,
      repo,
    )
    await tick(runDir, deps)
    const text = child.dispatches[0].text
    expect(text).toContain("Arguments: one specs/a.md")
    expect(text).toContain("Work item: specs/a.md")
  })

  test("a rejected prompt interrupts the session it created", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    child.failPrompt = "provider rejected the prompt"
    await tick(runDir, deps)
    expect(child.interrupted).toEqual(["child-1"])
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
  })

  test("a skip jump stays inside its own foreach instance", async () => {
    const repo = tempRepo({
      "a.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
      "b.md": "---\nstatus: open\ndescription: b\n---\n\n# B\n",
    })
    const { runDir, deps, child } = await boot(
      `macro two-loops
foreach tasks(status=open) as task
  step select on_error skip
  step implement on_error stop
end
step push on_error stop
foreach tasks(status=open) as task
  step select on_error skip
  step implement on_error stop
end
`,
      repo,
    )
    child.reply = (context) =>
      context.text.includes("Verb: select") && context.text.includes("a.md")
        ? { status: "failed", summary: "needs_operator_decision" }
        : { status: "ok", summary: "ok" }
    for (let i = 0; i < 40; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    // Item a is skipped in each loop only: the other item, the top-level push,
    // and the second loop's item a all still run.
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual([
      "s2@t1",
      "s2@t2",
      "s3@t2",
      "s4",
      "s6@t1",
      "s6@t2",
      "s7@t2",
    ])
  })

  test("an inner repeat exiting early lets the outer until decide", async () => {
    const { runDir, deps, child } = await boot(`macro nested-only
repeat max_rounds=2 on_unmet stop
  repeat max_rounds=2 on_unmet stop
    step review on_error stop
  until review_clean
until review_clean
step push
`)
    child.reply = () => ({ status: "ok", summary: "clean" })
    for (let i = 0; i < 20; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    // The inner repeat's clean review satisfies the outer until, so the outer
    // repeat does not run a second round.
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@r1.r1", "s4"])
  })

  test("an exhausted retry(n) falls back to the named skip policy", async () => {
    const repo = tempRepo({
      "a.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
      "b.md": "---\nstatus: open\ndescription: b\n---\n\n# B\n",
    })
    const { runDir, deps, child, clock } = await boot(
      `macro compound
foreach tasks(status=open) as task
  step custom task_auto_check on_error retry(2) skip
  step implement on_error stop
end
`,
      repo,
    )
    child.reply = (context) =>
      context.text.includes("task_auto_check") && context.text.includes("a.md")
        ? { status: "failed", summary: "task is not ready" }
        : { status: "ok", summary: "ok" }
    for (let i = 0; i < 40; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      clock.advance(60_000)
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    const ids = child.dispatches.map((dispatch) => dispatch.stepId)
    // Item a retries twice, then skips its implement; item b runs normally.
    expect(ids.filter((id) => id === "s2@t1")).toHaveLength(3)
    expect(ids).not.toContain("s3@t1")
    expect(ids).toContain("s3@t2")
  })

  test("a negated summary does not satisfy a prose predicate", async () => {
    const { runDir, deps, child } = await boot(`macro review-loop
repeat max_rounds=2 on_unmet stop
  step review on_error stop
until review_clean
step push
`)
    child.reply = (context) =>
      context.text.includes("Verb: review")
        ? { status: "ok", summary: "review not clean: 3 bugs found" }
        : { status: "ok", summary: "ok" }
    for (let i = 0; i < 20; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    // The repeat never exits on "not clean", so it exhausts its rounds and stops.
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
    expect(child.dispatches.filter((d) => d.stepId.startsWith("s2"))).toHaveLength(2)
  })

  test("status_is reads the summary and the brief names the token", async () => {
    const { runDir, deps, child } = await boot(`macro status-loop
repeat max_rounds=2 on_unmet stop
  step audit on_error stop
until status_is(ready)
step push
`)
    child.reply = (context) =>
      context.text.includes("Verb: audit")
        ? { status: "ok", summary: "READY" }
        : { status: "ok", summary: "ok" }
    await tick(runDir, deps)
    expect(child.dispatches[0].text).toContain('must be exactly "ready"')
    for (let i = 0; i < 20; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    expect(child.dispatches.map((d) => d.stepId)).toEqual(["s2@r1", "s3"])
  })

  test("status_is reads the round's last step return, not the first", async () => {
    const { runDir, deps, child } = await boot(`macro status-last
repeat max_rounds=2 on_unmet stop
  step review on_error stop
  step commit on_error stop
until status_is(ready)
step push
`)
    child.reply = (context) => {
      if (context.text.includes("Verb: review")) return { status: "ok", summary: "ready" }
      if (context.text.includes("Verb: commit")) return { status: "ok", summary: "nothing to commit" }
      return { status: "ok", summary: "ok" }
    }
    await tick(runDir, deps)
    await tick(runDir, deps)
    // Only the round's last step carries the status_is token; the review keeps
    // its own rule.
    const reviewBrief = child.dispatches.find((d) => d.text.includes("Verb: review"))?.text ?? ""
    const commitBrief = child.dispatches.find((d) => d.text.includes("Verb: commit"))?.text ?? ""
    expect(reviewBrief).not.toContain('must be exactly "ready"')
    expect(reviewBrief).not.toContain("passing review summary begins")
    expect(commitBrief).toContain('must be exactly "ready"')

    for (let i = 0; i < 20; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    // The review's "ready" is not the round's last return, so the repeat never
    // exits and stops on its unmet policy.
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
  })
})

describe("shipped backlog spec", () => {
  test("a re-run resumes an implemented item through the repeat's audit", async () => {
    const repo = tempRepo({
      "implemented_task.md":
        "---\nstatus: implemented\ndescription: half-finished\n---\n\n# Implemented\n",
      "open_task.md": "---\nstatus: open\ndescription: untouched\n---\n\n# Open\n",
    })
    const spec = readFileSync(
      join(import.meta.dir, "..", "specs", "stacked-task-loop.macro"),
      "utf8",
    )
    const { runDir, deps, child } = await boot(spec, repo)
    child.reply = (context) => {
      if (context.text.includes("Verb: implement")) return { status: "ok", summary: "implemented" }
      if (context.text.includes("Verb: audit")) return { status: "ok", summary: "audited: no gaps" }
      if (context.text.includes("Verb: review")) return { status: "ok", summary: "clean" }
      if (context.text.includes("Verb: commit")) {
        return { status: "ok", summary: "nothing to commit" }
      }
      return { status: "ok", summary: "ok" }
    }
    for (let i = 0; i < 200; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")

    // t1 is the implemented item: the implemented block's select is s2@t1.
    const selectBrief = child.dispatches.find((dispatch) => dispatch.stepId === "s2@t1")?.text ?? ""
    expect(selectBrief).toContain("implemented_task")
    expect(selectBrief).toContain(
      "select the yielded item whatever its status, including implemented and audited",
    )

    const implemented = state.instances.filter(
      (instance) => instance.workItem?.path === "tasks/implemented_task.md",
    )
    expect(implemented.some((instance) => instance.verb === "implement")).toBe(false)
    const dispatchedItemIds = implemented
      .map((instance) => instance.id)
      .filter((id) => (state.steps[id]?.attempts ?? 0) > 0)
    expect(dispatchedItemIds.length).toBeGreaterThan(0)

    // The repeat's audit ran for this item instead of the item being skipped.
    const auditInstance = implemented.find(
      (instance) => instance.verb === "audit" && (state.steps[instance.id]?.attempts ?? 0) > 0,
    )
    expect(auditInstance).toBeDefined()
    if (auditInstance) expect(state.steps[auditInstance.id]?.status).toBe("done")
    const finishInstance = implemented.find(
      (instance) => instance.verb === "finish" && (state.steps[instance.id]?.attempts ?? 0) > 0,
    )
    expect(finishInstance).toBeDefined()

    for (const id of dispatchedItemIds) {
      expect(["skipped", "abandoned"]).not.toContain(state.steps[id]?.status)
    }
  })

  test("an implemented item whose audit finds gaps is abandoned and not finished unaudited", async () => {
    const repo = tempRepo({
      "implemented_task.md":
        "---\nstatus: implemented\ndescription: half-finished\n---\n\n# Implemented\n",
    })
    const spec = readFileSync(
      join(import.meta.dir, "..", "specs", "stacked-task-loop.macro"),
      "utf8",
    )
    const { runDir, deps, child } = await boot(spec, repo)
    child.reply = (context) => {
      if (context.text.includes("Verb: audit")) {
        return { status: "failed", summary: "audit found gaps" }
      }
      if (context.text.includes("Verb: review")) return { status: "ok", summary: "clean" }
      if (context.text.includes("Verb: commit")) {
        return { status: "ok", summary: "nothing to commit" }
      }
      return { status: "ok", summary: "ok" }
    }
    for (let i = 0; i < 200; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    const implemented = state.instances.filter(
      (instance) => instance.workItem?.path === "tasks/implemented_task.md",
    )
    expect(implemented.some((instance) => instance.verb === "implement")).toBe(false)
    const auditInstance = implemented.find(
      (instance) => instance.verb === "audit" && (state.steps[instance.id]?.attempts ?? 0) > 0,
    )
    expect(auditInstance).toBeDefined()
    const finishInstance = implemented.find((instance) => instance.verb === "finish")
    expect(finishInstance).toBeDefined()
    if (finishInstance) expect(state.steps[finishInstance.id]?.attempts ?? 0).toBe(0)
    expect(child.dispatches.some((dispatch) => dispatch.text.includes("Verb: finish"))).toBe(false)
  })

  test("a checked task is selected and audited by the stacked loop", async () => {
    const repo = tempRepo({
      "checked_task.md":
        "---\nstatus: checked\ndescription: ready for audit\n---\n\n# Checked\n",
    })
    const spec = readFileSync(
      join(import.meta.dir, "..", "specs", "stacked-task-loop.macro"),
      "utf8",
    )
    const { runDir, deps, child } = await boot(spec, repo)
    child.reply = (context) => {
      if (context.text.includes("Verb: audit")) return { status: "ok", summary: "audited: no gaps" }
      if (context.text.includes("Verb: review")) return { status: "ok", summary: "clean" }
      if (context.text.includes("Verb: commit")) {
        return { status: "ok", summary: "nothing to commit" }
      }
      return { status: "ok", summary: "ok" }
    }
    for (let i = 0; i < 200; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    const select = child.dispatches.find(
      (dispatch) =>
        dispatch.text.includes("Verb: select") && dispatch.text.includes("checked_task"),
    )
    expect(select).toBeDefined()
    const checked = state.instances.filter(
      (instance) => instance.workItem?.path === "tasks/checked_task.md",
    )
    const auditInstance = checked.find(
      (instance) => instance.verb === "audit" && (state.steps[instance.id]?.attempts ?? 0) > 0,
    )
    expect(auditInstance).toBeDefined()
  })

  test("an audited task is selected and finished by the stacked loop", async () => {
    const repo = tempRepo({
      "audited_task.md":
        "---\nstatus: audited\ndescription: ready to finish\n---\n\n# Audited\n",
    })
    const spec = readFileSync(
      join(import.meta.dir, "..", "specs", "stacked-task-loop.macro"),
      "utf8",
    )
    const { runDir, deps, child } = await boot(spec, repo)
    child.reply = (context) => {
      if (context.text.includes("Verb: audit")) {
        return { status: "ok", summary: "audited: full task compliance" }
      }
      if (context.text.includes("Verb: review")) return { status: "ok", summary: "clean" }
      if (context.text.includes("Verb: commit")) {
        return { status: "ok", summary: "nothing to commit" }
      }
      return { status: "ok", summary: "ok" }
    }
    for (let i = 0; i < 200; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "done" || current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    const audited = state.instances.filter(
      (instance) => instance.workItem?.path === "tasks/audited_task.md",
    )
    expect(audited.some((instance) => instance.verb === "implement")).toBe(false)
    const finishInstance = audited.find(
      (instance) => instance.verb === "finish" && (state.steps[instance.id]?.attempts ?? 0) > 0,
    )
    expect(finishInstance).toBeDefined()
  })
})

describe("misnamed mailbox returns", () => {
  function entries(runDir: string): Array<Record<string, unknown>> {
    return readLog(runDir, 0).map((line) => JSON.parse(line) as Record<string, unknown>)
  }

  function canonical(runDir: string, stepId = "s1"): string {
    return mailboxPath(runDir, stepId, 1)
  }

  function misnamed(mailboxPath: string, name: string): string {
    return join(dirname(mailboxPath), name)
  }

  /** Dispatch the single step, withholding the fake child's return. */
  async function dispatchOnly() {
    const booted = await boot(SINGLE)
    booted.child.reply = () => null
    await tick(booted.runDir, booted.deps)
    const dispatch = booted.child.last()
    if (!dispatch) throw new Error("no dispatch")
    return { ...booted, dispatch }
  }

  test("adopts a valid return written to a misnamed file", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    child.replyPath = (context) => misnamed(context.mailboxPath, "s1@misnamed.json")
    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(existsSync(canonical(runDir))).toBe(true)
    const adopted = entries(runDir).find((entry) => entry.event === "return_adopted")
    expect(adopted?.step).toBe("s1")
    expect(adopted?.session).toBe("child-1")
    expect(adopted?.source).toBe("s1@misnamed.json")
  })

  test("ignores a misnamed return from a different session", async () => {
    const { runDir, deps, dispatch } = await dispatchOnly()
    writeJsonAtomic(misnamed(dispatch.mailboxPath, "s1-wrong-session.json"), {
      step: "s1",
      session: "someone-else",
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(existsSync(canonical(runDir))).toBe(false)
  })

  test("refuses a canonical return whose step names another step", async () => {
    const { runDir, deps, dispatch } = await dispatchOnly()
    writeJsonAtomic(dispatch.mailboxPath, {
      step: "s2",
      session: dispatch.sessionID,
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
  })

  test("reads an unparseable canonical return as no return", async () => {
    const { runDir, deps, dispatch } = await dispatchOnly()
    mkdirSync(dirname(dispatch.mailboxPath), { recursive: true })
    writeFileSync(dispatch.mailboxPath, "{not json")
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
  })

  test("leaves a prior attempt's aside file in place and never settles from it", async () => {
    const { runDir, deps, dispatch } = await dispatchOnly()
    const aside = join(dirname(dispatch.mailboxPath), "s1.1.json")
    writeJsonAtomic(aside, {
      step: "s1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "prior attempt",
      artifacts: [],
      tokens: 5,
    })
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(existsSync(aside)).toBe(true)
    expect(existsSync(canonical(runDir))).toBe(false)
    expect(state.spentTokens).toBe(0)
  })

  test("ticks without throwing when mailbox/ does not exist", async () => {
    const { runDir, deps } = await dispatchOnly()
    rmSync(join(runDir, "mailbox"), { recursive: true, force: true })

    let threw = false
    try {
      await tick(runDir, deps)
    } catch {
      threw = true
    }
    expect(threw).toBe(false)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
  })

  test("refuses a canonical return whose status is outside ok/failed", async () => {
    const { runDir, deps, dispatch } = await dispatchOnly()
    writeJsonAtomic(dispatch.mailboxPath, {
      step: "s1",
      session: dispatch.sessionID,
      status: "weird",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
  })

  test("refuses a canonical return with a missing or non-string summary", async () => {
    for (const summary of [undefined, 42]) {
      const { runDir, deps, dispatch } = await dispatchOnly()
      writeJsonAtomic(dispatch.mailboxPath, {
        step: "s1",
        session: dispatch.sessionID,
        status: "ok",
        artifacts: [],
        ...(summary === undefined ? {} : { summary }),
      })
      await tick(runDir, deps)

      const state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("dispatched")
    }
  })

  test("ignores a misnamed return whose session matches but step names another step", async () => {
    const { runDir, deps, dispatch } = await dispatchOnly()
    writeJsonAtomic(misnamed(dispatch.mailboxPath, "s2@misnamed.json"), {
      step: "s2",
      session: dispatch.sessionID,
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(existsSync(canonical(runDir))).toBe(false)
  })

  test("adopts past a rejected canonical file and counts the prior attempt's self-report", async () => {
    const { runDir, deps, dispatch } = await dispatchOnly()
    writeJsonAtomic(canonical(runDir), {
      step: "s1",
      session: "child-0",
      status: "ok",
      summary: "late prior attempt",
      artifacts: [],
      tokens: 30,
    })
    writeJsonAtomic(misnamed(dispatch.mailboxPath, "s1@late.json"), {
      step: "s1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "adopted",
      artifacts: [],
      tokens: 12,
    })
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.spentTokens).toBe(42)
    const saved = JSON.parse(readFileSync(canonical(runDir), "utf8")) as Record<string, unknown>
    expect(saved.summary).toBe("adopted")
    expect(saved.session).toBe(dispatch.sessionID)
  })

  test("ignores a misnamed return whose status is outside ok/failed", async () => {
    const { runDir, deps, dispatch } = await dispatchOnly()
    writeJsonAtomic(misnamed(dispatch.mailboxPath, "s1@weird.json"), {
      step: "s1",
      session: dispatch.sessionID,
      status: "weird",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(existsSync(canonical(runDir))).toBe(false)
  })

  test("counts the adopted return, not a rejected canonical file from the same session", async () => {
    const { runDir, deps, dispatch } = await dispatchOnly()
    writeJsonAtomic(canonical(runDir), {
      step: "s1",
      session: dispatch.sessionID,
      status: "weird",
      summary: "rejected",
      artifacts: [],
      tokens: 40,
    })
    writeJsonAtomic(misnamed(dispatch.mailboxPath, "s1@adopted.json"), {
      step: "s1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "adopted",
      artifacts: [],
      tokens: 9,
    })
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.spentTokens).toBe(9)
    const saved = JSON.parse(readFileSync(canonical(runDir), "utf8")) as Record<string, unknown>
    expect(saved.summary).toBe("adopted")
  })
})

describe("operator stop adopts a written return", () => {
  function logEvents(runDir: string, name: string): Array<Record<string, unknown>> {
    return readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === name)
  }

  test("a valid return already on disk settles the step done and is never re-dispatched", async () => {
    const { runDir, deps, child, clock } = await boot(SINGLE)
    await tick(runDir, deps)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(child.dispatches).toHaveLength(1)
    expect(logEvents(runDir, "return")).toHaveLength(1)
  })

  test("an adopted stop logs one run-level stop event and no record holds both abandoned and a return", async () => {
    const { runDir, deps, clock } = await boot(SINGLE)
    await tick(runDir, deps)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    const stops = logEvents(runDir, "stop")
    expect(stops).toHaveLength(1)
    expect(stops[0]).toMatchObject({ event: "stop", reason: "operator" })
    expect(stops[0].step).toBeUndefined()
    const returnedSteps = logEvents(runDir, "return").map((entry) => entry.step)
    for (const record of Object.values(state.steps)) {
      expect(record.status === "abandoned" && returnedSteps.includes(record.id)).toBe(false)
      expect(record.status === "abandoned" && record.returnStatus !== undefined).toBe(false)
    }
  })

  test("a question-bearing return parks on stop and re-dispatches with the answer after resume", async () => {
    const { repo, runId, runDir, deps, child, clock } = await boot(SINGLE)
    child.reply = () => ({
      status: "ok",
      summary: "need a decision",
      question: { text: "Pick one" },
    })
    await tick(runDir, deps)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("parked")
    expect(state.run.status).toBe("awaiting_operator")

    const service = makeService(deps, repo)
    clock.advance(1_000)
    expect(service.answer({ run: runId, step: "s1", text: "path b", repo })).toEqual({ ok: true })
    expect(await service.resume({ run: runId, repo })).toEqual({ ok: true })
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).toContain("Operator answer to your earlier question: path b")
  })

  test("a mixed stop re-dispatches the answered step and the no-return sibling with no operator stopReason", async () => {
    const repo = tempRepo({
      "a.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
      "b.md": "---\nstatus: open\ndescription: b\n---\n\n# B\n",
    })
    const { runId, runDir, deps, child, clock } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    child.reply = (context) =>
      context.stepId === "s2@t1"
        ? { status: "ok", summary: "need a decision", question: { text: "Pick one" } }
        : null
    await tick(runDir, deps)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps["s2@t1"].status).toBe("parked")
    expect(state.steps["s2@t2"].status).toBe("abandoned")

    const service = makeService(deps, repo)
    clock.advance(1_000)
    expect(service.answer({ run: runId, step: "s2@t1", text: "go", repo })).toEqual({ ok: true })
    expect(await service.resume({ run: runId, repo })).toEqual({ ok: true })
    state = readState(runDir) as RunState
    expect(state.steps["s2@t1"].status).toBe("dispatched")
    expect(state.steps["s2@t2"].status).toBe("dispatched")
    const snapshot = service.status({ run: runId, repo }) as { stopReason?: string }
    expect(snapshot.stopReason).not.toBe("operator")
  })

  test("a failed return on stop runs on_error stop instead of settling done", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md on_error stop
`)
    child.reply = () => ({ status: "failed", summary: "boom" })
    await tick(runDir, deps)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(state.steps.s1.settledActionApplied).toBe(true)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    const perStep = logEvents(runDir, "stop").filter((entry) => entry.step === "s1")
    expect(perStep).toHaveLength(1)
    expect(perStep[0].reason).toBe("on_error")
  })

  test("an answered adopted stop clears the consecutive-error streak before dispatch", async () => {
    const { repo, runId, runDir, deps, child, clock } = await boot(`macro capped
budget consecutive_errors=1
step implement tasks/alpha.md
`)
    child.reply = () => ({
      status: "ok",
      summary: "need a decision",
      question: { text: "Pick one" },
    })
    await tick(runDir, deps)
    const loaded = readState(runDir) as RunState
    writeState(runDir, {
      ...loaded,
      consumed: { ...loaded.consumed, consecutive_errors: 1 },
    })
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.consumed.consecutive_errors).toBe(1)

    const service = makeService(deps, repo)
    clock.advance(1_000)
    expect(service.answer({ run: runId, step: "s1", text: "go", repo })).toEqual({ ok: true })
    expect(await service.resume({ run: runId, repo })).toEqual({ ok: true })
    state = readState(runDir) as RunState
    expect(state.consumed.consecutive_errors).toBe(0)
    expect(state.run.status).toBe("running")
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches[1].text).toContain("Operator answer to your earlier question: go")
  })

  test("an answered adopted stop grants a do loop at max_rounds its resume round", async () => {
    const repo = tempRepo({
      "a.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n",
      "b.md": "---\nstatus: open\ndescription: b\n---\n\n# B\n",
    })
    const { runId, runDir, deps, child, clock } = await boot(
      `macro doloop
do tasks(status=open) as task max_rounds=1 on_unmet stop
  step implement $task
until no_work_left
`,
      repo,
    )
    let first = true
    child.reply = () => {
      if (first) {
        first = false
        return { status: "ok", summary: "need a decision", question: { text: "Pick one" } }
      }
      return { status: "ok", summary: "ok" }
    }
    await tick(runDir, deps)
    const bodyStepId = child.dispatches[0]?.stepId ?? ""
    expect(bodyStepId).not.toBe("")
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    const placeholderId = state.instances.find((instance) => instance.verb === "do")?.id ?? ""
    expect(state.steps[bodyStepId].status).toBe("parked")
    expect(state.doLoops?.[placeholderId].iterations).toBe(1)

    const service = makeService(deps, repo)
    clock.advance(1_000)
    expect(service.answer({ run: runId, step: bodyStepId, text: "go", repo })).toEqual({
      ok: true,
    })
    expect(await service.resume({ run: runId, repo })).toEqual({ ok: true })
    state = readState(runDir) as RunState
    expect(logEvents(runDir, "do_resume_round")).toHaveLength(1)
    expect(state.steps[bodyStepId].status).toBe("dispatched")

    for (let i = 0; i < 8; i++) {
      clock.advance(1_000)
      await tick(runDir, deps)
      state = readState(runDir) as RunState
      if (state.run.status === "done") break
    }
    expect(state.doLoops?.[placeholderId].iterations).toBe(2)
    expect(logEvents(runDir, "do_unmet")).toHaveLength(0)
  })

  test("a policy-stop abandoned record stays abandoned and keeps its stopReason on answered resume", async () => {
    const { repo, runId, runDir, deps, clock } = await boot(`macro two
step implement tasks/alpha.md on_error stop
step implement tasks/beta.md
`)
    const base = readState(runDir) as RunState
    writeAnswer(runDir, {
      id: "s2",
      answer: "go",
      by: "operator",
      at: new Date(clock.now() + 1_000).toISOString(),
    })
    writeState(runDir, {
      ...base,
      run: { ...base.run, status: "awaiting_operator", stopReason: "on_error" },
      steps: {
        ...base.steps,
        s1: { ...base.steps.s1, status: "abandoned" },
        s2: { ...base.steps.s2, status: "parked", preParkStatus: "running" },
      },
    })
    const service = makeService(deps, repo)
    expect(await service.resume({ run: runId, repo })).toEqual({ ok: true })
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("abandoned")
    expect(state.run.stopReason).toBe("on_error")
  })
})

describe("prompt step", () => {
  function events(runDir: string, name: string): Array<Record<string, unknown>> {
    return readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === name)
  }

  test("dispatches in the step repository, logs verb prompt without the instruction, and completes on a mailbox return", async () => {
    const instruction = "run these evals and fix test issues"
    const { repo, runDir, deps, child } = await boot(`macro one
step prompt "${instruction}"
`)
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)
    const dispatch = child.dispatches[0]
    expect(dispatch.directory).toBe(repo)
    expect(dispatch.text).toContain(`Instruction: ${instruction}`)
    const dispatchLine = events(runDir, "dispatch")[0]
    expect(dispatchLine?.verb).toBe("prompt")
    expect(JSON.stringify(dispatchLine)).not.toContain(instruction)

    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.steps.s1.returnStatus).toBe("ok")
  })

  test("runs a prompt step in its lane worktree", async () => {
    const repo = tempRepo({ "a.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n" })
    const { runDir, deps, child } = await boot(`macro lane
foreach tasks(status=open) as task
  step prompt "work on $task"
end
`, repo)
    await tick(runDir, deps)
    const dispatch = child.dispatches[0]
    expect(dispatch).toBeDefined()
    expect(dispatch?.directory).not.toBe(repo)
    expect(dispatch?.directory).toContain("lanes/")
    expect(dispatch?.text).toContain("Lane branch: macro-lane/")
  })

  test("a failed prompt return applies on_error skip and the next step runs", async () => {
    const { runDir, deps, child } = await boot(`macro skip
step prompt "first instruction" on_error skip
step implement tasks/alpha.md
`)
    child.reply = (context) =>
      context.stepId === "s1"
        ? { status: "failed", summary: "boom" }
        : { status: "ok", summary: "ok" }
    for (let i = 0; i < 4; i++) await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("skipped")
    expect(state.steps.s2.status).toBe("done")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s1", "s2"])
  })

  test("on_error retry(n) re-dispatches a failed prompt return after its backoff", async () => {
    const { runDir, deps, child, clock } = await boot(`macro retry
step prompt "do the work" on_error retry(1)
`)
    child.reply = () => ({ status: "failed", summary: "boom" })
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(child.dispatches).toHaveLength(1)
    const until = state.steps.s1.backoffUntil ?? 0
    expect(until).toBeGreaterThan(clock.now())

    clock.advance(until - clock.now() + 1)
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(2)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(state.run.status).toBe("stopped")
  })

  test("a prompt step honours its bound and retries like any verb", async () => {
    const { runDir, deps, child, clock } = await boot(`macro bounded
step prompt "do the work" bound=1s
`)
    child.reply = () => null
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)

    clock.advance(1_500)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.retries).toBe(1)
    expect(child.dispatches).toHaveLength(2)

    clock.advance(2_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(state.run.status).toBe("stopped")
  })

  test("accounts against the run budget: dispatch increments iterations and measured tokens add to consumed.tokens", async () => {
    const { runDir, deps, child } = await boot(`macro tokens
step prompt "count my tokens"
`)
    child.usageOf = () => 42
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.consumed.iterations).toBe(1)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.consumed.tokens).toBe(42)
    expect(state.steps.s1.status).toBe("done")
  })

  test("a prompt step under budget iterations=1 pauses the run with stop reason budget", async () => {
    const { runDir, deps, child } = await boot(`macro budgeted
budget iterations=1
step prompt "first instruction"
step prompt "second instruction"
`)
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.run.status).toBe("paused")
    expect(state.run.stopReason).toBe("budget")
    expect(state.consumed.iterations).toBe(1)
    expect(child.dispatches).toHaveLength(1)
  })

  test("a prompt step returning a question parks and answers through the existing path", async () => {
    const { repo, runId, runDir, deps, child, clock } = await boot(`macro one
step prompt "ask if needed"
`)
    child.reply = () => ({
      status: "ok",
      summary: "need a decision",
      question: { text: "Pick one" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("parked")
    expect(state.run.status).toBe("awaiting_operator")

    const service = makeService(deps, repo)
    clock.advance(1_000)
    expect(service.answer({ run: runId, step: "s1", text: "path b", repo })).toEqual({ ok: true })
    expect(await service.resume({ run: runId, repo })).toEqual({ ok: true })
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).toContain("Operator answer to your earlier question: path b")
  })
})

describe("attempt-scoped mailbox naming", () => {
  function readPointer(runDir: string, stepId = "s1"): Record<string, unknown> | null {
    const path = mailboxCurrentPath(runDir, stepId)
    if (!existsSync(path)) return null
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
  }

  test("dispatch writes the current pointer and settle removes it", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    child.reply = () => null
    await tick(runDir, deps)
    expect(readPointer(runDir)).toEqual({
      attempt: 1,
      path: "mailbox/s1.attempt-1.json",
    })
    expect(existsSync(mailboxPath(runDir, "s1", 1))).toBe(false)

    const dispatched = child.last()
    if (!dispatched) throw new Error("no dispatch")
    // The brief's attempt-scoped fallback path is adopted to the canonical
    // path, and settling the step removes the pointer.
    writeJsonAtomic(dispatched.mailboxPath, {
      step: "s1",
      session: dispatched.sessionID,
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(readPointer(runDir)).toBeNull()
  })

  test("a failed dispatch leaves no current pointer", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    child.failPrompt = "some unrelated provider failure"
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(readPointer(runDir)).toBeNull()
  })

  test("a bound-overrun retry left pending removes the current pointer", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
budget iterations=1
step implement tasks/alpha.md bound=1s
`)
    child.reply = () => null
    await tick(runDir, deps)
    expect(readPointer(runDir)).toEqual({ attempt: 1, path: "mailbox/s1.attempt-1.json" })

    clock.advance(1_500)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("pending")
    expect(state.steps.s1.retries).toBe(1)
    expect(state.run.status).toBe("paused")
    expect(readPointer(runDir)).toBeNull()
  })

  test("a stop removes the current pointer", async () => {
    const { runDir, deps, child, clock } = await boot(SINGLE)
    child.reply = () => null
    await tick(runDir, deps)
    expect(readPointer(runDir)).not.toBeNull()
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("abandoned")
    expect(readPointer(runDir)).toBeNull()
  })

  test("a resume tick rewrites a missing current pointer for a still-dispatched step", async () => {
    const { runDir, deps, child, clock } = await boot(SINGLE)
    child.reply = () => null
    await tick(runDir, deps)
    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    rmSync(mailboxCurrentPath(runDir, "s1"))
    expect(readPointer(runDir)).toBeNull()

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(readPointer(runDir)).toEqual({ attempt: 1, path: "mailbox/s1.attempt-1.json" })
  })

  test("a retry moves prior attempt files aside under the writer's attempt name", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=1s
`)
    child.reply = () => null
    await tick(runDir, deps)
    const stale = {
      step: "s1",
      session: "stale-session",
      status: "ok",
      summary: "stale",
      artifacts: [],
    }
    writeJsonAtomic(mailboxPath(runDir, "s1", 1), stale)
    writeJsonAtomic(sessionMailboxPath(runDir, "s1", "child-1", 1), stale)

    clock.advance(1_500)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.attempts).toBe(2)
    expect(existsSync(mailboxPath(runDir, "s1", 1))).toBe(false)
    expect(existsSync(sessionMailboxPath(runDir, "s1", "child-1", 1))).toBe(false)
    const canonicalAside = mailboxAsidePath(runDir, "s1", 1)
    const sessionAside = mailboxAsidePath(runDir, "s1", 1, "child-1")
    expect(existsSync(canonicalAside)).toBe(true)
    expect(existsSync(sessionAside)).toBe(true)
    expect(JSON.parse(readFileSync(canonicalAside, "utf8"))).toEqual(stale)
    expect(JSON.parse(readFileSync(sessionAside, "utf8"))).toEqual(stale)
    expect(readPointer(runDir)).toEqual({ attempt: 2, path: "mailbox/s1.attempt-2.json" })
  })

  test("a same-tick retry clears the prior pointer before moving its files aside", async () => {
    const { runDir, deps, child, clock } = await boot(`macro one
step implement tasks/alpha.md bound=1s
`)
    child.reply = () => null
    await tick(runDir, deps)
    expect(readPointer(runDir)).toEqual({ attempt: 1, path: "mailbox/s1.attempt-1.json" })
    writeJsonAtomic(mailboxPath(runDir, "s1", 1), {
      step: "s1",
      session: "someone-else",
      status: "ok",
      summary: "not this attempt",
      artifacts: [],
    })

    let pointerDuringRetryPrompt = true
    let asideDuringRetryPrompt = false
    const originalPrompt = child.prompt.bind(child)
    child.prompt = async (input) => {
      if (child.dispatches.length === 2) {
        pointerDuringRetryPrompt = existsSync(mailboxCurrentPath(runDir, "s1"))
        asideDuringRetryPrompt = existsSync(mailboxAsidePath(runDir, "s1", 1))
      }
      return originalPrompt(input)
    }

    clock.advance(1_500)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.attempts).toBe(2)
    expect(pointerDuringRetryPrompt).toBe(false)
    expect(asideDuringRetryPrompt).toBe(true)
    expect(readPointer(runDir)).toEqual({ attempt: 2, path: "mailbox/s1.attempt-2.json" })
  })

  test("a legacy attemptless canonical file still adopts", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    await tick(runDir, deps)
    const dispatch = child.last()
    if (!dispatch) throw new Error("no dispatch")
    writeJsonAtomic(mailboxPath(runDir, "s1"), {
      step: "s1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "legacy return",
      artifacts: [],
      tokens: 9,
    })
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.steps.s1.summary).toBe("legacy return")
  })

  test("an attempt-scoped aside file is skipped by adoption and never settles the step", async () => {
    const { runDir, deps, child } = await boot(SINGLE)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatch = child.last()
    if (!dispatch) throw new Error("no dispatch")
    const aside = mailboxAsidePath(runDir, "s1", 1)
    writeJsonAtomic(aside, {
      step: "s1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "prior attempt aside",
      artifacts: [],
      tokens: 5,
    })
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(existsSync(aside)).toBe(true)
    expect(state.spentTokens).toBe(0)
  })

  test("the read-side mailbox name check recognizes attempt, pointer, aside, and resolver names", () => {
    expect(isRecordMailboxName("s1.json", "s1")).toBe(true)
    expect(isRecordMailboxName("s1.1.json", "s1")).toBe(true)
    expect(isRecordMailboxName("s1.attempt-2.json", "s1")).toBe(true)
    expect(isRecordMailboxName("s1.current.json", "s1")).toBe(true)
    expect(isRecordMailboxName("s1.aside-attempt-1.json", "s1")).toBe(true)
    expect(isRecordMailboxName("s1.aside-attempt-1.2.json", "s1")).toBe(true)
    expect(isRecordMailboxName("s1.aside-attempt-1.session-child-1.json", "s1")).toBe(true)
    expect(isRecordMailboxName("s1.fold-resolver.json", "s1.fold-resolver")).toBe(true)
    expect(isRecordMailboxName("s1.aside-fold-resolver.json", "s1.fold-resolver")).toBe(true)
    expect(isRecordMailboxName("s1.aside-fold-resolver.2.json", "s1.fold-resolver")).toBe(true)
    expect(isRecordMailboxName("s1.attempt-1.session-child-1.json", "s1")).toBe(false)
  })
})
