import { describe, expect, test } from "bun:test"
import type { MacroService } from "../src/service.js"
import {
  recoveryHintOf,
  type RegistryEntry,
  type RegistryLiveness,
  type RegistryReport,
  type RegistryReportEntry,
} from "../src/registry.js"
import { rpcHandlers } from "../src/rpc.js"
import {
  STATUS_UNAVAILABLE,
  barStateFrom,
  flyoutRows,
  rowFieldsOf,
  summaryFrom,
} from "../src/summary.js"

const NOW = 1_700_000_000_000
const MINUTE = 60_000

/** A complete registry entry, so a test controls liveness directly. */
function entry(over: Partial<RegistryEntry> & { runId: string }): RegistryEntry {
  const { runId, currentWorkItem, ...rest } = over
  return {
    version: 1,
    runId,
    status: "running",
    repo: "/repo",
    repoRoot: "/repo",
    worktree: false,
    runDir: `/repo/.macro-loop/${runId}`,
    specPath: "/repo/run.macro",
    specName: "run",
    agent: "build",
    startedAt: new Date(NOW).toISOString(),
    elapsedMs: 0,
    heartbeatAt: new Date(NOW).toISOString(),
    pid: null,
    originSessionID: null,
    active: true,
    stepIndex: 0,
    totalSteps: 2,
    currentStep: null,
    currentWorkItem: currentWorkItem ?? null,
    openQuestions: [],
    budgets: {
      iterations: { used: 0, total: 10 },
      wallclock: { used: 0, total: null },
      tokens: { used: 0, total: null },
      consecutiveErrors: { used: 0, total: 3 },
    },
    spentTokens: 0,
    source: "registry",
    ...rest,
  }
}

/** One report entry with its read-time liveness label. */
function reportEntry(liveness: RegistryLiveness, over: Partial<RegistryEntry> = {}): RegistryReportEntry {
  return { ...entry({ runId: `run-${liveness}`, ...over }), liveness }
}

function report(entries: RegistryReportEntry[]): RegistryReport {
  return {
    now: NOW,
    mode: "overview",
    total: entries.length,
    active: entries.filter((item) => item.liveness !== "terminal").length,
    stalled: entries.filter((item) => item.liveness === "stalled").length,
    entries,
  }
}

describe("summaryFrom", () => {
  test("a single live run is green with one running", () => {
    expect(summaryFrom(report([reportEntry("live")]))).toEqual({
      health: "green",
      running: 1,
      stalled: 0,
      runs: [{ runId: "run-live", repo: "/repo" }],
      text: "1 running · 0 stalled",
    })
  })

  test("a stalled run is amber and counts as stalled, not running", () => {
    expect(summaryFrom(report([reportEntry("stalled")]))).toEqual({
      health: "amber",
      running: 0,
      stalled: 1,
      runs: [{ runId: "run-stalled", repo: "/repo" }],
      text: "0 running · 1 stalled",
    })
  })

  test("an unregistered run is amber and counts as stalled, so a run with no live owner shows", () => {
    expect(summaryFrom(report([reportEntry("unregistered")]))).toEqual({
      health: "amber",
      running: 0,
      stalled: 1,
      runs: [{ runId: "run-unregistered", repo: "/repo" }],
      text: "0 running · 1 stalled",
    })
  })

  test("no active run is green with a zero count line", () => {
    expect(summaryFrom(report([reportEntry("terminal")]))).toEqual({
      health: "green",
      running: 0,
      stalled: 0,
      runs: [],
      text: "0 running · 0 stalled",
    })
  })

  test("a live run beside a stalled run is amber and counts both", () => {
    expect(summaryFrom(report([reportEntry("live"), reportEntry("stalled")]))).toEqual({
      health: "amber",
      running: 1,
      stalled: 1,
      runs: [
        { runId: "run-live", repo: "/repo" },
        { runId: "run-stalled", repo: "/repo" },
      ],
      text: "1 running · 1 stalled",
    })
  })

  test("each active run keeps its id and repository, and the bar text names them beside the counts", () => {
    const summary = summaryFrom(
      report([
        reportEntry("live", { runId: "run-alpha", repo: "/repos/alpha" }),
        reportEntry("stalled", { runId: "run-beta", repo: "/repos/beta" }),
        reportEntry("terminal", { runId: "run-done", repo: "/repos/done" }),
      ]),
    )

    expect(summary.runs).toEqual([
      { runId: "run-alpha", repo: "/repos/alpha" },
      { runId: "run-beta", repo: "/repos/beta" },
    ])
    const state = barStateFrom(summary)
    expect(state.text).toContain("1 running · 1 stalled")
    expect(state.text).toContain("run-alpha @ /repos/alpha")
    expect(state.text).toContain("run-beta @ /repos/beta")
    expect(state.text).not.toContain("run-done")
  })
})

describe("barStateFrom", () => {
  test("a null summary is a red outage with the unavailable text", () => {
    expect(barStateFrom(null)).toEqual({ health: "red", text: STATUS_UNAVAILABLE })
    expect(STATUS_UNAVAILABLE).toBe("Status unavailable")
  })

  test("a non-null summary passes its own health and text through", () => {
    const summary = {
      health: "amber" as const,
      running: 1,
      stalled: 1,
      runs: [],
      text: "1 running · 1 stalled",
    }

    expect(barStateFrom(summary)).toEqual({ health: "amber", text: "1 running · 1 stalled" })
  })
})

describe("the summary and runs RPC methods", () => {
  /** A stub service whose registry returns one live and one stalled entry. */
  function stubService(): { service: MacroService; report: RegistryReport } {
    const live = reportEntry("live", {
      runId: "run-live",
      repo: "/repo/live",
      heartbeatAt: new Date(NOW).toISOString(),
    })
    const stalled = reportEntry("stalled", {
      runId: "run-stalled",
      repo: "/repo/stalled",
      heartbeatAt: new Date(NOW - 3 * MINUTE).toISOString(),
      pid: null,
    })
    const fixed = report([live, stalled])
    const service = {
      registry: () => fixed,
    } as unknown as MacroService
    return { service, report: fixed }
  }

  test("summary resolves to the bar's counts and health", async () => {
    const { service } = stubService()
    const handlers = rpcHandlers(service)

    await expect(handlers.summary({})).resolves.toEqual({
      health: "amber",
      running: 1,
      stalled: 1,
      runs: [
        { runId: "run-live", repo: "/repo/live" },
        { runId: "run-stalled", repo: "/repo/stalled" },
      ],
      text: "1 running · 1 stalled",
    })
  })

  test("runs resolves to the service report and one hint per run", async () => {
    const { service, report: fixed } = stubService()
    const handlers = rpcHandlers(service)

    const result = (await handlers.runs({})) as {
      report: RegistryReport
      hints: Record<string, string | null>
    }

    expect(result.report).toBe(fixed)
    const stalled = fixed.entries.find((item) => item.runId === "run-stalled")!
    const live = fixed.entries.find((item) => item.runId === "run-live")!
    expect(result.hints["run-stalled"]).toBe(recoveryHintOf(stalled, fixed.now, "tool"))
    expect(result.hints["run-stalled"]).toContain("macro_resume")
    expect(result.hints["run-live"]).toBeNull()
  })

  test("an awaiting-operator run's hint is worded for the tool surface, not the shell", async () => {
    const parked = reportEntry("stalled", {
      runId: "run-parked",
      repo: "/repo/parked",
      status: "awaiting_operator",
      heartbeatAt: new Date(NOW - 3 * MINUTE).toISOString(),
      pid: null,
      openQuestions: ["s2"],
    })
    const service = { registry: () => report([parked]) } as unknown as MacroService
    const handlers = rpcHandlers(service)

    const result = (await handlers.runs({})) as { hints: Record<string, string | null> }
    const hint = result.hints["run-parked"]

    expect(hint).toContain("macro_answer")
    expect(hint).toContain("macro_resume")
    expect(hint).not.toContain("macro answer")
    expect(hint).not.toContain("macro resume")
  })
})

describe("the flyout row fields", () => {
  test("computes verb with elapsed/bound, work item, budgets, tokens, questions, and controls", () => {
    const row = rowFieldsOf(
      reportEntry("live", {
        runId: "run-live",
        repo: "/repo/live",
        currentStep: {
          id: "s1",
          verb: "implement",
          attempts: 1,
          dispatchedAt: new Date(NOW).toISOString(),
          elapsedMs: 5_000,
          boundMs: 60_000,
        },
        currentWorkItem: "alpha",
        spentTokens: 42,
        openQuestions: ["s2"],
        dispatchedSteps: [
          {
            id: "s3",
            verb: "audit",
            dispatchedAt: new Date(NOW).toISOString(),
            elapsedMs: 120_000,
            boundMs: 60_000,
          },
        ],
      }),
      NOW,
      "macro_resume run-live",
    )
    expect(row.verb).toBe("implement 5s/1m")
    expect(row.workItem).toBe("alpha")
    expect(row.budget).toContain("iter 0/10")
    expect(row.budget).toContain("wall 0s/unbounded")
    expect(row.budget).toContain("tok 0/unbounded")
    expect(row.budget).toContain("err 0/3")
    expect(row.tokens).toBe("42 tokens")
    expect(row.question).toBe("1 open question")
    expect(row.label).toBe("running")
    expect(row.terminal).toBe(false)
    expect(row.controls).toEqual({
      pause: true,
      resume: false,
      stop: true,
      requeueStep: "s3",
      answerStep: "s2",
      openQuestions: ["s2"],
    })
  })

  test("keeps iteration K from top-level loopIteration when currentStep is null", () => {
    const paused = reportEntry("stalled", {
      runId: "run-paused",
      status: "paused",
      stepIndex: 1,
      totalSteps: 3,
      loopIteration: 2,
      loopRange: { start: 1, size: 1 },
      currentStep: null,
    })
    const row = rowFieldsOf(paused, NOW, null)
    expect(row.position).toBe("iteration 2 · step 1/1")
    expect(row.verb).toBe("—")
    expect(row.controls.pause).toBe(false)
    expect(row.controls.resume).toBe(true)
  })

  test("labels done and stopped distinctly, with stopReason", () => {
    const done = rowFieldsOf(
      reportEntry("terminal", { runId: "run-done", status: "done", active: false }),
      NOW,
      null,
    )
    const stopped = rowFieldsOf(
      reportEntry("terminal", {
        runId: "run-stopped",
        status: "stopped",
        stopReason: "budget",
        active: false,
      }),
      NOW,
      null,
    )
    expect(done.label).toBe("done")
    expect(stopped.label).toBe("stopped (budget)")
    expect(done.terminal).toBe(true)
    expect(stopped.controls.stop).toBe(false)
    expect(done.controls.resume).toBe(false)
  })

  test("flyoutRows skips terminal stats unless finished runs are included", async () => {
    const seen: string[] = []
    const client = {
      stats: async (input: { run: string }) => {
        seen.push(input.run)
        return { text: "s", summary: `stats ${input.run}` }
      },
    }
    const entries = [
      reportEntry("live", { runId: "run-live" }),
      reportEntry("terminal", { runId: "run-done", status: "done", active: false }),
    ]
    const collapsed = await flyoutRows(client, report(entries), {})
    expect(seen).toEqual(["run-live"])
    expect(collapsed.find((row) => row.runId === "run-done")?.stats).toBe("—")

    seen.length = 0
    const shown = await flyoutRows(client, report(entries), {}, { includeTerminal: true })
    expect(seen).toEqual(["run-live", "run-done"])
    expect(shown.find((row) => row.runId === "run-done")?.stats).toBe("stats run-done")
  })

  test("the runs RPC returns computed row fields beside the report and hints", async () => {
    const entry = reportEntry("live", {
      runId: "run-live",
      repo: "/repo/live",
      currentWorkItem: "beta",
      currentStep: {
        id: "s1",
        verb: "audit",
        attempts: 1,
        dispatchedAt: new Date(NOW).toISOString(),
        elapsedMs: 2_000,
        boundMs: 30_000,
      },
    })
    const fixed = report([entry])
    const service = { registry: () => fixed } as unknown as MacroService
    const handlers = rpcHandlers(service)
    const result = (await handlers.runs({})) as {
      report: RegistryReport
      hints: Record<string, string | null>
      rows: Array<{
        runId: string
        verb: string
        workItem: string
        position: string
        stats: string
      }>
    }
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0].runId).toBe("run-live")
    expect(result.rows[0].verb).toBe("audit 2s/0.5m")
    expect(result.rows[0].workItem).toBe("beta")
    expect(result.rows[0].position).toBe("step 1/2")
    expect(result.rows[0].stats).toBe("—")
  })
})
