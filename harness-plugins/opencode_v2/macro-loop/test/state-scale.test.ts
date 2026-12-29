import { describe, expect, spyOn, test } from "bun:test"
import * as nodeFs from "node:fs"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { findAbandonedSession } from "../src/abandoned.js"
import { writeJsonAtomic } from "../src/atomic.js"
import { findRunDirForSession } from "../src/background.js"
import { findReturnTarget } from "../src/index.js"
import { startRun } from "../src/run.js"
import {
  readSessionIndex,
  sessionsIndexPath,
  syncSessionIndex,
} from "../src/sessions.js"
import {
  mailboxPath,
  readLog,
  readState,
  specSnapshotPath,
  statePath,
  writeState,
  type RunState,
  type StepRecord,
} from "../src/state.js"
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
  return { repo, clock, child, deps, specPath, ...started }
}

function events(runDir: string): Array<Record<string, unknown>> {
  return readLog(runDir, 0).map((line) => JSON.parse(line) as Record<string, unknown>)
}

function rawState(runDir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(statePath(runDir), "utf8")) as Record<string, unknown>
}

async function tickUntil(
  runDir: string,
  deps: ReturnType<typeof makeDeps>,
  done: (state: RunState) => boolean,
): Promise<RunState> {
  for (let index = 0; index < 10; index += 1) {
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    if (done(state)) return state
  }
  throw new Error("condition not reached")
}

/** One planned run whose work set is `count` files under `t/`. */
async function bootPlanned(count: number) {
  // A plain (non-git) repo skips lane worktrees, keeping the fixture fast while
  // exercising the same planned-instance serialization.
  const repo = mkdtempSync(join(tmpdir(), "macro-loop-planned-"))
  mkdirSync(join(repo, "t"), { recursive: true })
  for (let index = 0; index < count; index += 1) {
    writeFileSync(join(repo, "t", `f${String(index).padStart(4, "0")}.md`), "# item\n")
  }
  const source = `macro big
foreach files(glob="t/*.md") as item
  step implement $item
end
`
  return boot(source, repo)
}

describe("lazy state serialization", () => {
  test("3888 planned instances stay under 1 MiB and add a compact entry per planned instance", async () => {
    const big = await bootPlanned(3888)
    const small = await bootPlanned(1000)

    // Execute the same small fixed number of steps in both fixtures so the
    // serialized documents differ only in planned-instance count.
    await tick(big.runDir, big.deps)
    await tick(big.runDir, big.deps)
    await tick(small.runDir, small.deps)
    await tick(small.runDir, small.deps)

    const bigBytes = statSync(statePath(big.runDir)).size
    const smallBytes = statSync(statePath(small.runDir)).size
    expect(bigBytes).toBeLessThan(1024 * 1024)
    const perAdded = (bigBytes - smallBytes) / (3888 - 1000)
    expect(perAdded).toBeLessThan(300)

    const raw = rawState(big.runDir) as {
      instances: Array<Record<string, unknown>>
      steps: Record<string, StepRecord>
    }
    const executed = Object.keys(raw.steps).length
    expect(executed).toBeGreaterThan(0)
    expect(executed).toBeLessThanOrEqual(3)

    // A pending default record is omitted on disk and rematerialized on read.
    const pendingInstance = raw.instances.find((instance) => raw.steps[String(instance.id)] === undefined)
    if (!pendingInstance) throw new Error("no pending instance")
    expect(pendingInstance.args).toBeUndefined()
    expect(pendingInstance.verb).toBeUndefined()
    expect(pendingInstance.workItem).toBeUndefined()
    expect(pendingInstance.foreachVar).toBeUndefined()
    expect(pendingInstance.roundStartIndex).toBeUndefined()

    const state = readState(big.runDir) as RunState
    const hydrated = state.instances.find((instance) => instance.id === pendingInstance.id)
    if (!hydrated) throw new Error("instance not hydrated")
    expect(state.steps[hydrated.id]?.status).toBe("pending")
    expect(hydrated.verb).toBe("implement")
    expect(hydrated.args).toEqual(["$item"])
    expect(hydrated.workItem).not.toBeNull()
    expect(hydrated.foreachs?.length).toBe(1)
    expect(hydrated.foreachVar).toBe("item")
    expect(hydrated.frames).toHaveLength(1)
    expect(hydrated.roundStartIndex).toBe(-1)

    // Each instance pins the immutable snapshot its args resolve from.
    expect(typeof hydrated.argsSpecHash).toBe("string")
    expect(existsSync(specSnapshotPath(big.runDir, hydrated.argsSpecHash as string))).toBe(true)
    const snapshot = JSON.parse(
      readFileSync(specSnapshotPath(big.runDir, hydrated.argsSpecHash as string), "utf8"),
    ) as { body: unknown }
    expect(JSON.stringify(snapshot)).toContain("t/*.md")
  })

  test("a planned do placeholder references its body through the pinned snapshot", async () => {
    const repo = mkdtempSync(join(tmpdir(), "macro-loop-do-"))
    mkdirSync(join(repo, "t"), { recursive: true })
    for (let index = 0; index < 5; index += 1) {
      writeFileSync(join(repo, "t", `f${index}.md`), "# item\n")
    }
    const { runDir } = await boot(
      `macro bigdo
foreach files(glob="t/*.md") as item
  do tasks(status=open) as t
    step implement $t
  until no_work_left
end
`,
      repo,
    )
    const raw = rawState(runDir) as { instances: Array<Record<string, unknown>> }
    expect(raw.instances).toHaveLength(5)
    for (const instance of raw.instances) {
      const frame = instance.do as Record<string, unknown> | undefined
      expect(frame).toBeDefined()
      expect(frame?.body).toBeUndefined()
    }
    expect(JSON.stringify(raw)).not.toContain("$t")

    const state = readState(runDir) as RunState
    for (const instance of state.instances) {
      expect(instance.do?.body).toHaveLength(1)
      expect(instance.do?.selector).toEqual({ kind: "tasks", args: { status: "open" } })
    }
  })

  test("a do placeholder inside a foreach round-trips null bindings and stays swappable", async () => {
    const repo = tempRepo({ "a.md": "# a\n", "b.md": "# b\n" })
    const source = `macro nested
foreach files(glob="tasks/*.md") as item
  do files(glob="tasks/*.md") as inner
    step implement $inner
  until no_work_left
end
`
    const { runDir, deps, child } = await boot(source, repo)
    const raw = rawState(runDir) as { instances: Array<Record<string, unknown>> }
    const state = readState(runDir) as RunState
    const placeholder = state.instances.find((instance) => instance.verb === "do")
    if (!placeholder) throw new Error("no do placeholder")
    const rawPlaceholder = raw.instances.find((instance) => instance.id === placeholder.id)
    if (!rawPlaceholder) throw new Error("no raw do placeholder")
    expect(rawPlaceholder.workItem).toBeNull()
    expect(rawPlaceholder.foreachVar).toBeNull()
    expect(rawPlaceholder.foreachNodeId).toBeNull()
    expect(placeholder.workItem).toBeNull()
    expect(placeholder.foreachVar).toBeNull()
    expect(placeholder.foreachNodeId).toBeNull()

    // Keep the iteration child in flight so the placeholder is frozen, then
    // append a trailing step; the reload must apply rather than reject.
    child.reply = () => null
    await tick(runDir, deps)
    await tick(runDir, deps)
    writeSpec(repo, `${source}step implement tasks/tail.md\n`)
    await tick(runDir, deps)
    expect(events(runDir).some((entry) => entry.event === "hot_swap_rejected")).toBe(false)
    expect(events(runDir).some((entry) => entry.event === "hot_swap")).toBe(true)
  })

  test("an existing full state file still loads and resumes", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    const loaded = readState(runDir) as RunState
    // Rewrite as a pre-compaction document: version 1, full inline instances,
    // full pending records, and no snapshot pin.
    loaded.version = 1
    loaded.instances = loaded.instances.map((instance) => {
      const { argsSpecHash: _pin, ...rest } = instance
      return rest
    })
    writeFileSync(statePath(runDir), JSON.stringify(loaded))
    await tick(runDir, deps)
    const resumed = readState(runDir) as RunState
    expect(resumed.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(1)
    expect(child.dispatches[0].text).toContain("tasks/alpha.md")
  })
})

describe("spec snapshot pins", () => {
  test("prompt args are referenced by pin, a frozen args edit is refused, and a pending edit resets", async () => {
    const { repo, runDir, deps, child } = await boot(`macro two
step implement tasks/alpha.md
step implement tasks/beta.md
`)
    const raw = rawState(runDir) as { instances: Array<Record<string, unknown>> }
    for (const instance of raw.instances) {
      expect(instance.args).toBeUndefined()
      expect(typeof instance.argsSpecHash).toBe("string")
      expect(existsSync(specSnapshotPath(runDir, instance.argsSpecHash as string))).toBe(true)
    }
    const oldPin = raw.instances[0].argsSpecHash as string
    expect(JSON.stringify(raw.instances)).not.toContain("tasks/alpha.md")

    // Withhold the return so s1 stays in flight while the pending s2 is edited.
    child.reply = () => null
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)

    // Editing only the pending step applies and resets its record against the
    // new snapshot while the frozen s1 keeps its own pin.
    writeSpec(repo, `macro two
step implement tasks/alpha.md
step implement tasks/delta.md
`)
    await tick(runDir, deps)
    let swapped = readState(runDir) as RunState
    expect(events(runDir).some((entry) => entry.event === "hot_swap")).toBe(true)
    expect(swapped.steps.s1.status).toBe("dispatched")
    expect(swapped.steps.s2.attempts).toBe(0)
    expect(swapped.instances[0].args).toEqual(["tasks/alpha.md"])
    expect(swapped.instances[0].argsSpecHash).toBe(oldPin)
    expect(swapped.instances[1].args).toEqual(["tasks/delta.md"])
    expect(swapped.instances[1].argsSpecHash).not.toBe(oldPin)
    expect(existsSync(specSnapshotPath(runDir, swapped.instances[1].argsSpecHash as string))).toBe(true)

    // A frozen step's args edit is refused as a whole.
    writeSpec(repo, `macro two
step implement tasks/gamma.md
step implement tasks/delta.md
`)
    await tick(runDir, deps)
    expect(
      events(runDir).some(
        (entry) => entry.event === "hot_swap_rejected" && entry.reason === "frozen",
      ),
    ).toBe(true)
    swapped = readState(runDir) as RunState
    expect(swapped.instances[0].args).toEqual(["tasks/alpha.md"])
    expect(swapped.instances[1].args).toEqual(["tasks/delta.md"])

    // Let s1 return so s2 dispatches with the edited pending args.
    child.reply = () => ({ status: "ok", summary: "ok" })
    const dispatch = child.last()
    if (!dispatch) throw new Error("no dispatch")
    writeJsonAtomic(mailboxPath(runDir, "s1"), {
      step: "s1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)
    expect(child.dispatches[1].text).toContain("tasks/delta.md")
  })
})

describe("per-attempt return payloads", () => {
  test("long summary and findings resolve through an immutable payload file", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    const summary = "s".repeat(1500)
    const findings = "f".repeat(1400)
    child.reply = () => ({ status: "ok", summary, findings })
    const state = await tickUntil(runDir, deps, (candidate) => candidate.steps.s1.status === "done")
    expect(state.steps.s1.summary).toBe(summary)
    expect(state.steps.s1.findings).toBe(findings)

    const raw = rawState(runDir) as { steps: Record<string, StepRecord> }
    const record = raw.steps.s1
    expect(record.summary?.length).toBeLessThanOrEqual(256)
    expect(record.findings?.length).toBeLessThanOrEqual(256)
    expect(record.summaryPayload).toBe(join("payloads", "s1.attempt-1.json"))
    expect(record.findingsPayload).toBe(record.summaryPayload)
    expect(record.summaryPayload?.startsWith("mailbox")).toBe(false)
    expect(existsSync(join(runDir, record.summaryPayload as string))).toBe(true)
    const payload = JSON.parse(
      readFileSync(join(runDir, record.summaryPayload as string), "utf8"),
    ) as Record<string, unknown>
    expect(payload.summary).toBe(summary)
    expect(payload.findings).toBe(findings)

    const reloaded = readState(runDir) as RunState
    expect(reloaded.steps.s1.summary).toBe(summary)
    expect(reloaded.steps.s1.findings).toBe(findings)
  })

  test("short text and a runtime-generated summary stay inline in full", async () => {
    const shortRun = await boot(`macro one
step implement tasks/alpha.md
`)
    shortRun.child.reply = () => ({ status: "ok", summary: "short summary", findings: "short gaps" })
    await tickUntil(
      shortRun.runDir,
      shortRun.deps,
      (candidate) => candidate.steps.s1.status === "done",
    )
    const shortRaw = rawState(shortRun.runDir) as { steps: Record<string, StepRecord> }
    expect(shortRaw.steps.s1.summary).toBe("short summary")
    expect(shortRaw.steps.s1.findings).toBe("short gaps")
    expect(shortRaw.steps.s1.summaryPayload).toBeUndefined()
    expect(existsSync(join(shortRun.runDir, "payloads"))).toBe(false)

    const errorRun = await boot(`macro one
step implement tasks/alpha.md
`)
    const longError = `dispatch failed: ${"e".repeat(1500)}`
    errorRun.child.failCreate = longError
    await tickUntil(
      errorRun.runDir,
      errorRun.deps,
      (candidate) => candidate.steps.s1.status === "failed",
    )
    const errorRaw = rawState(errorRun.runDir) as { steps: Record<string, StepRecord> }
    expect(errorRaw.steps.s1.summary).toBe(`Error: ${longError}`)
    expect(errorRaw.steps.s1.summaryPayload).toBeUndefined()
    expect(existsSync(join(errorRun.runDir, "payloads"))).toBe(false)
  })
})

describe("session index", () => {
  function baseState(runDir: string, steps: Record<string, StepRecord>): RunState {
    return {
      version: 2,
      run: {
        id: "run-x",
        status: "running",
        startedAt: "2026-12-01T00:00:00.000Z",
        childAgent: "build",
        repo: runDir,
        specPath: "spec.macro",
        workSet: [],
        workSets: {},
        paramValues: {},
        isGit: false,
      },
      origin: { sessionID: null },
      budget: {
        iterations: 200,
        wallclock: 28_800_000,
        tokens: null,
        consecutive_errors: 3,
        reminder_minutes: 30,
      },
      budgetOrigin: 0,
      consumed: { iterations: 0, tokens: 0, consecutive_errors: 0 },
      spentTokens: 0,
      providerBackoffCount: 0,
      decidedRounds: [],
      instances: [],
      steps,
    }
  }

  function record(runDir: string, id: string, sessionID: string, status: StepRecord["status"]): StepRecord {
    return {
      id,
      status,
      attempts: 1,
      retries: 0,
      sessionID,
      returnPath: mailboxPath(runDir, id),
    }
  }

  function writeRun(
    root: string,
    name: string,
    steps: Record<string, StepRecord>,
    options: { index?: Record<string, { runDir: string; step: string }>; abandoned?: Array<{ sessionID: string; step: string }> } = {},
  ): string {
    const runDir = join(root, name)
    mkdirSync(runDir, { recursive: true })
    const state = baseState(runDir, steps)
    if (options.abandoned !== undefined) state.abandonedSessions = options.abandoned
    writeJsonAtomic(statePath(runDir), state)
    if (options.index !== undefined) writeJsonAtomic(sessionsIndexPath(runDir), options.index)
    return runDir
  }

  test("dispatch writes the index entry and settlement clears it while keeping the file", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    await tick(runDir, deps)
    const sessionID = child.last()?.sessionID
    if (!sessionID) throw new Error("no dispatch")
    expect(readSessionIndex(runDir)?.[sessionID]).toEqual({ runDir, step: "s1" })

    await tickUntil(runDir, deps, (candidate) => candidate.steps.s1.status === "done")
    expect(existsSync(sessionsIndexPath(runDir))).toBe(true)
    const settled = readSessionIndex(runDir)
    expect(settled).not.toBeNull()
    expect(settled?.[sessionID]).toBeUndefined()
  })

  test("a present index with no entry owns no session and reads no state", () => {
    const root = mkdtempSync(join(tmpdir(), "macro-loop-index-"))
    const runDir = join(root, "run-a")
    mkdirSync(runDir, { recursive: true })
    const state = baseState(runDir, { s1: record(runDir, "s1", "sess-1", "dispatched") })
    writeJsonAtomic(statePath(runDir), state)
    writeJsonAtomic(sessionsIndexPath(runDir), {})
    expect(findRunDirForSession([root], "sess-1")).toBeNull()
    const service = { runDirs: () => [runDir] }
    expect(findReturnTarget(tempRepo(), service, "sess-1")).toBeNull()
  })

  test("findReturnTarget reads no state for a present index with no entry", () => {
    const repo = tempRepo()
    const runDir = join(repo, ".macro-loop", "run-a")
    mkdirSync(runDir, { recursive: true })
    const state = baseState(runDir, { s1: record(runDir, "s1", "sess-1", "dispatched") })
    writeJsonAtomic(statePath(runDir), state)
    writeJsonAtomic(sessionsIndexPath(runDir), {})
    const deps = makeDeps(new FakeClock(), new FakeChild())
    const service = makeService(deps, repo)
    service.adoptSupervised?.(runDir)

    const stateReads: string[] = []
    const original = nodeFs.readFileSync
    const spy = spyOn(nodeFs, "readFileSync").mockImplementation(((path: never, ...rest: never[]) => {
      if (String(path) === statePath(runDir)) stateReads.push(String(path))
      return (original as (...args: never[]) => unknown)(path, ...rest)
    }) as never)
    try {
      expect(findReturnTarget(repo, service, "sess-1")).toBeNull()
    } finally {
      spy.mockRestore()
    }
    expect(stateReads).toEqual([])
  })

  test("an absent index falls back to scanning state", () => {
    const root = mkdtempSync(join(tmpdir(), "macro-loop-index-"))
    const runDir = join(root, "run-b")
    mkdirSync(runDir, { recursive: true })
    const state = baseState(runDir, { s1: record(runDir, "s1", "sess-2", "dispatched") })
    writeJsonAtomic(statePath(runDir), state)
    expect(findRunDirForSession([root], "sess-2")).toBe(runDir)
    const service = { runDirs: () => [runDir] }
    expect(findReturnTarget(tempRepo(), service, "sess-2")).toEqual({
      runDir,
      step: "s1",
      returnPath: mailboxPath(runDir, "s1", 1),
      attempt: 1,
    })
  })

  test("an invalid index entry is scanned through the run's own state", () => {
    const root = mkdtempSync(join(tmpdir(), "macro-loop-index-"))
    const runDir = join(root, "run-c")
    mkdirSync(runDir, { recursive: true })
    const state = baseState(runDir, {
      s1: record(runDir, "s1", "other-session", "dispatched"),
      s2: record(runDir, "s2", "sess-3", "dispatched"),
    })
    writeJsonAtomic(statePath(runDir), state)
    writeJsonAtomic(sessionsIndexPath(runDir), { "sess-3": { runDir, step: "s1" } })
    expect(findRunDirForSession([root], "sess-3")).toBe(runDir)
    const service = { runDirs: () => [runDir] }
    expect(findReturnTarget(tempRepo(), service, "sess-3")).toEqual({
      runDir,
      step: "s2",
      returnPath: mailboxPath(runDir, "s2", 1),
      attempt: 1,
    })
  })

  test("abandoned lookup skips a valid live entry and scans when the index yields none", () => {
    const liveRoot = mkdtempSync(join(tmpdir(), "macro-loop-index-"))
    const liveRun = join(liveRoot, "run-live")
    mkdirSync(liveRun, { recursive: true })
    const liveState = baseState(liveRun, { s1: record(liveRun, "s1", "sess-live", "dispatched") })
    liveState.abandonedSessions = [{ sessionID: "sess-live", step: "s1" }]
    writeJsonAtomic(statePath(liveRun), liveState)
    writeJsonAtomic(sessionsIndexPath(liveRun), { "sess-live": { runDir: liveRun, step: "s1" } })

    const root = mkdtempSync(join(tmpdir(), "macro-loop-index-"))
    const abandonedRun = join(root, "run-abandoned")
    mkdirSync(abandonedRun, { recursive: true })
    const abandonedState = baseState(abandonedRun, {})
    abandonedState.abandonedSessions = [{ sessionID: "sess-live", step: "s9" }]
    writeJsonAtomic(statePath(abandonedRun), abandonedState)

    // The valid index entry proves live dispatched work, so the lookup moves on.
    expect(findAbandonedSession([liveRoot], "sess-live")).toBeNull()
    expect(findAbandonedSession([liveRoot, root], "sess-live")?.runDir).toBe(abandonedRun)

    // A present index holding no entry still scans abandonedSessions.
    const settledRun = join(root, "run-settled")
    mkdirSync(settledRun, { recursive: true })
    const settledState = baseState(settledRun, {})
    settledState.abandonedSessions = [{ sessionID: "sess-gone", step: "s7" }]
    writeJsonAtomic(statePath(settledRun), settledState)
    writeJsonAtomic(sessionsIndexPath(settledRun), {})
    const owner = findAbandonedSession([root], "sess-gone")
    expect(owner?.runDir).toBe(settledRun)
    expect(owner?.step).toBe("s7")
  })

  test("abandoned lookup falls back to scanning when the index entry is invalid", () => {
    const root = mkdtempSync(join(tmpdir(), "macro-loop-index-"))
    const runDir = join(root, "run-invalid")
    mkdirSync(runDir, { recursive: true })
    const state = baseState(runDir, {
      s1: record(runDir, "s1", "someone-else", "dispatched"),
    })
    state.abandonedSessions = [{ sessionID: "sess-invalid", step: "s4" }]
    writeJsonAtomic(statePath(runDir), state)
    writeJsonAtomic(sessionsIndexPath(runDir), {
      "sess-invalid": { runDir, step: "s1" },
    })
    const owner = findAbandonedSession([root], "sess-invalid")
    expect(owner?.runDir).toBe(runDir)
    expect(owner?.step).toBe("s4")
  })

  test("a fold resolver return resolves through the index and resolution clears its entry", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.reply = () => null
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    const resolverStep = "s1.fold-resolver"
    state.steps.s1.status = "returned"
    state.steps.s1.foldResolver = {
      status: "pending",
      step: "s1",
      lane: "",
      resolverStep,
      target: state.run.repo,
      branch: "main",
      commits: [],
      paths: [],
      preHead: "0000000000000000000000000000000000000000",
      error: "conflict",
      sessionID: "resolver-1",
      dispatchedAt: deps.clock.now(),
      boundMs: 60_000,
    }
    writeState(runDir, state)
    syncSessionIndex(runDir, state)
    expect(readSessionIndex(runDir)?.["resolver-1"]).toEqual({
      runDir,
      step: resolverStep,
    })

    const service = { runDirs: () => [runDir] }
    expect(findReturnTarget(state.run.repo, service, "resolver-1")).toEqual({
      runDir,
      step: resolverStep,
      returnPath: mailboxPath(runDir, resolverStep),
    })

    writeJsonAtomic(mailboxPath(runDir, resolverStep), {
      step: resolverStep,
      session: "resolver-1",
      status: "failed",
      summary: "cannot resolve",
      artifacts: [],
    })
    await tick(runDir, deps)
    const after = readSessionIndex(runDir)
    expect(after?.["resolver-1"]).toBeUndefined()
    expect((readState(runDir) as RunState).steps.s1.foldResolver?.status).toBe("failed")
  })
})
