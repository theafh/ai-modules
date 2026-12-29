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
import { STATUS_UNAVAILABLE, barStateFrom, summaryFrom } from "../src/summary.js"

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
