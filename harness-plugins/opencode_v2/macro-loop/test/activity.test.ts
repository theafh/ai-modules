import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ACTIVITY_EXCERPT_MAX_CHARS,
  ACTIVITY_SUMMARY_LIMIT_BYTES,
  childActivity,
} from "../src/child-state.js"
import type { ChildState, RuntimeDeps } from "../src/deps.js"
import { createRegistry, overlaySnapshot, type RegistryEntry } from "../src/registry.js"
import { startRun } from "../src/run.js"
import { formatSnapshot, snapshotOf } from "../src/snapshot.js"
import {
  newStepRecord,
  readState,
  resetStoppedRecord,
  type ActivitySummary,
  type RunState,
} from "../src/state.js"
import { tick } from "../src/tick.js"
import { writeControl } from "../src/control.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"

/** A child state with the given activity and otherwise held background work. */
function childWithActivity(activity: ActivitySummary, background = true): ChildState {
  return {
    outcome: "succeeded",
    idleAt: null,
    busyAt: null,
    background,
    backgroundObserved: true,
    liveDescendant: false,
    idleError: null,
    activity,
  }
}

async function boot(source: string) {
  const repo = tempRepo()
  const clock = new FakeClock()
  const child = new FakeChild()
  const registryDir = mkdtempSync(join(tmpdir(), "macro-loop-activity-registry-"))
  const deps: RuntimeDeps = { ...makeDeps(clock, child), registry: createRegistry(registryDir) }
  const specPath = writeSpec(repo, source)
  const started = await startRun({
    specPath,
    repo,
    agent: "build",
    originSessionID: "origin-1",
    deps,
  })
  return { repo, clock, child, deps, registryDir, ...started }
}

describe("childActivity summary", () => {
  test("caps an over-cap history with long excerpt, long tool, and control characters", () => {
    const longExcerpt = "x\u0000y\u0001z".repeat(200)
    const longTool = "t\u0002".repeat(1000)
    const history = [
      { type: "assistant", time: { created: 111 }, content: [{ type: "text", text: longExcerpt }] },
      { type: "assistant", time: { created: 222 }, content: [{ type: "tool", name: longTool }] },
    ]
    const activity = childActivity(history)
    expect(activity.at).toBe(222)
    expect(Array.from(activity.excerpt).length).toBeLessThanOrEqual(ACTIVITY_EXCERPT_MAX_CHARS)
    expect(Buffer.byteLength(JSON.stringify(activity), "utf8")).toBeLessThanOrEqual(
      ACTIVITY_SUMMARY_LIMIT_BYTES,
    )
    expect(Object.keys(activity).sort()).toEqual(["at", "excerpt", "tool"])
    expect(typeof activity.tool).toBe("string")
  })

  test("trims only enough excerpt characters to fit the byte cap", () => {
    const text = "\u0000".repeat(ACTIVITY_EXCERPT_MAX_CHARS)
    const activity = childActivity([
      { type: "assistant", time: { created: 1 }, content: [{ type: "text", text }] },
    ])
    expect(activity.excerpt.length).toBeGreaterThan(0)
    expect(activity.excerpt).toBe("\u0000".repeat(activity.excerpt.length))
    expect(Buffer.byteLength(JSON.stringify(activity), "utf8")).toBeLessThanOrEqual(
      ACTIVITY_SUMMARY_LIMIT_BYTES,
    )
    expect(
      Buffer.byteLength(
        JSON.stringify({ ...activity, excerpt: `${activity.excerpt}\u0000` }),
        "utf8",
      ),
    ).toBeGreaterThan(ACTIVITY_SUMMARY_LIMIT_BYTES)
  })

  test("a history with no timestamp, tool, or message text yields the empty summary", () => {
    const history = [
      { type: "idle" },
      { type: "assistant", content: [{ type: "reasoning", text: "hidden reasoning" }] },
      { type: "tool", content: [] },
    ]
    expect(childActivity(history)).toEqual({ at: null, tool: null, excerpt: "" })
    expect(childActivity(null)).toEqual({ at: null, tool: null, excerpt: "" })
  })

  test("history order picks the later shell over a tool part and keeps the latest text", () => {
    const history = [
      {
        type: "assistant",
        time: { created: 100 },
        content: [
          { type: "text", text: "older text" },
          { type: "tool", name: "read", time: { created: 120 } },
        ],
      },
      { type: "shell", time: { created: 200 } },
      { type: "user", time: { created: 300 }, text: "  latest\n user   message " },
      {
        type: "assistant",
        time: { created: 400 },
        content: [
          { type: "reasoning", text: "not shown" },
          { type: "text", text: "   ", time: { created: 500 } },
        ],
      },
    ]
    const activity = childActivity(history)
    expect(activity.at).toBe(500)
    expect(activity.tool).toBe("shell")
    expect(activity.excerpt).toBe("latest user message")
  })

  test("a user message with top-level text and no content array yields that text", () => {
    const history = [
      { type: "assistant", time: { created: 10 }, content: [{ type: "text", text: "older" }] },
      { type: "user", time: { created: 20 }, text: "  answer   with\nno content  " },
    ]
    expect(childActivity(history).excerpt).toBe("answer with no content")
  })
})

describe("persisted child activity", () => {
  test("persists activity at the reconcile read, renders it, and keeps it out of the registry", async () => {
    const { runDir, runId, clock, child, deps, registryDir } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error skip
`)
    child.reply = () => null
    await tick(runDir, deps)
    const activity: ActivitySummary = {
      at: 1_234_567_890,
      tool: "read",
      excerpt: "working on the task",
    }
    child.stateOf = () => childWithActivity(activity)

    clock.advance(61_000)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.activity).toEqual(activity)
    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.currentStep?.activity).toEqual(activity)
    const text = formatSnapshot(snapshot)
    const activityLines = text.split("\n").filter((line) => line.startsWith("activity "))
    expect(activityLines).toEqual([
      `activity at ${new Date(activity.at as number).toISOString()} tool read excerpt working on the task`,
    ])
    const outOfRange = {
      ...snapshot,
      currentStep: {
        ...(snapshot.currentStep as NonNullable<typeof snapshot.currentStep>),
        activity: { ...activity, at: 1e20 },
      },
    }
    expect(formatSnapshot(outOfRange)).toContain(
      "activity at 100000000000000000000 tool read excerpt working on the task",
    )

    const entry = createRegistry(registryDir)
      .read()
      .find((candidate) => candidate.runId === runId) as RegistryEntry
    expect(entry.currentStep).not.toBeNull()
    expect(Object.prototype.hasOwnProperty.call(entry.currentStep, "activity")).toBe(false)
    expect(JSON.stringify(entry)).not.toContain("working on the task")
    const overlaid = overlaySnapshot(entry, state, clock.now())
    expect(Object.prototype.hasOwnProperty.call(overlaid.currentStep, "activity")).toBe(false)
  })

  test("clears activity on retry until the new child's first read", async () => {
    const { runDir, clock, child, deps } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error retry(1) stop
`)
    child.reply = () => null
    await tick(runDir, deps)
    const firstActivity: ActivitySummary = {
      at: 111,
      tool: "bash",
      excerpt: "first attempt work",
    }
    const idleAt = clock.now()
    const idleState = (): ChildState => ({
      outcome: "succeeded",
      idleAt,
      busyAt: null,
      background: false,
      backgroundObserved: true,
      liveDescendant: false,
      idleError: null,
      activity: firstActivity,
    })
    child.stateOf = idleState

    clock.advance(61_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.activity).toEqual(firstActivity)
    expect(snapshotOf(state, runDir, clock.now()).currentStep?.activity).toEqual(firstActivity)

    clock.advance(61_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("pending")
    expect(state.steps.s1.retries).toBe(1)

    clock.advance(60_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.attempts).toBe(2)
    expect(child.dispatches).toHaveLength(2)
    expect(state.steps.s1.activity).toBeUndefined()
    expect(snapshotOf(state, runDir, clock.now()).currentStep?.activity).toBeUndefined()
    expect(formatSnapshot(snapshotOf(state, runDir, clock.now()))).not.toContain("first attempt work")

    const secondActivity: ActivitySummary = {
      at: 222,
      tool: "edit",
      excerpt: "second attempt work",
    }
    child.stateOf = () => childWithActivity(secondActivity)
    clock.advance(61_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.activity).toEqual(secondActivity)
    expect(snapshotOf(state, runDir, clock.now()).currentStep?.activity).toEqual(secondActivity)
  })

  test("clears activity on requeue through resetStoppedRecord before re-dispatch", async () => {
    const { runDir, clock, child, deps } = await boot(`macro one
step implement tasks/alpha.md bound=8h on_error skip
`)
    child.reply = () => null
    await tick(runDir, deps)
    const firstActivity: ActivitySummary = { at: 111, tool: "bash", excerpt: "prior child" }
    child.stateOf = () => childWithActivity(firstActivity)
    clock.advance(61_000)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s1.activity).toEqual(firstActivity)

    writeControl(runDir, "requeue", clock.now(), "s1")
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("pending")
    expect(state.steps.s1.activity).toBeUndefined()
    expect(snapshotOf(state, runDir, clock.now()).currentStep?.activity).toBeUndefined()

    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)
    expect(state.steps.s1.activity).toBeUndefined()
  })

  test("resetStoppedRecord clears a persisted activity summary", () => {
    const record = newStepRecord("/run", "s1")
    record.status = "abandoned"
    record.activity = { at: 1, tool: "read", excerpt: "old" }
    resetStoppedRecord(record)
    expect(record.activity).toBeUndefined()
  })
})
