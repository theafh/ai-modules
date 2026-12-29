import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  STATUS_UNAVAILABLE,
  flyoutRows,
  rowFieldsOf,
  type StatsClient,
  type Summary,
} from "../src/summary.js"
import type { RegistryEntry, RegistryReport, RegistryReportEntry } from "../src/registry.js"

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const guiDir = resolve(packageDir, "gui")

interface UiNode {
  readonly type: string
  readonly props: Record<string, any>
  readonly children: unknown[]
}

/** A minimal UI factory that records the nodes the Psychoscript render builds. */
const fakeUi: Record<string, (...args: any[]) => UiNode> = {
  text: (content: string | number, props: Record<string, any> = {}) => ({
    type: "text",
    props: { ...props, content: String(content) },
    children: [],
  }),
  row: (props: Record<string, any>, children: unknown[] = []) => ({ type: "row", props, children }),
  col: (props: Record<string, any>, children: unknown[] = []) => ({ type: "col", props, children }),
  box: (props: Record<string, any>, children: unknown[] = []) => ({ type: "box", props, children }),
  frame: (props: Record<string, any>, children: unknown[] = []) => ({ type: "frame", props, children }),
  spacer: (props: Record<string, any> = {}) => ({ type: "spacer", props, children: [] }),
  button: (props: Record<string, any>) => ({ type: "button", props, children: [] }),
  dialogHeader: (props: Record<string, any>) => ({ type: "dialogHeader", props, children: [] }),
  field: (props: Record<string, any>) => ({ type: "field", props, children: [] }),
  icon: (name: string, props: Record<string, any> = {}) => ({
    type: "icon",
    props: { ...props, name },
    children: [],
  }),
}

function editor(initial = "") {
  let text = String(initial)
  return {
    Text: () => text,
    SetText: (next: string) => {
      text = String(next)
    },
    Version: () => 0,
    Changed: { Connect: () => ({ Disconnect() {} }) },
    Submitted: { Connect: () => ({ Disconnect() {} }) },
  }
}

function textOf(node: unknown): string {
  if (node === null || node === undefined || node === false) return ""
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(textOf).filter(Boolean).join("\n")
  if (typeof node !== "object") return ""
  const value = node as UiNode
  const own =
    value.props && typeof value.props.content === "string"
      ? [value.props.content]
      : value.props && typeof value.props.text === "string"
        ? [value.props.text]
        : []
  return [...own, textOf(value.children ?? [])].filter(Boolean).join("\n")
}

function findNodes(node: unknown, predicate: (node: UiNode) => boolean): UiNode[] {
  if (node === null || node === undefined || typeof node !== "object") return []
  if (Array.isArray(node)) return node.flatMap((child) => findNodes(child, predicate))
  const value = node as UiNode
  const own = predicate(value) ? [value] : []
  return [...own, ...(value.children ?? []).flatMap((child) => findNodes(child, predicate))]
}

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
    startedAt: new Date(1_700_000_000_000).toISOString(),
    elapsedMs: 0,
    heartbeatAt: new Date(1_700_000_000_000).toISOString(),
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

function reportEntry(
  over: Partial<RegistryEntry> & { runId: string; liveness?: RegistryReportEntry["liveness"] },
): RegistryReportEntry {
  const { liveness = "live", ...rest } = over
  return { ...entry(rest), liveness }
}

function report(entries: RegistryReportEntry[]): RegistryReport {
  return { now: 1_700_000_000_000, mode: "overview", total: entries.length, active: entries.length, stalled: 0, entries }
}

/** A `runs` RPC payload with rows computed by the server's row builder. */
function runsPayload(entries: RegistryReportEntry[], hints: Record<string, string | null> = {}) {
  const built = report(entries)
  return {
    report: built,
    hints,
    rows: built.entries.map((item) => rowFieldsOf(item, built.now, hints[item.runId] ?? null)),
  }
}

function loadGui(
  rpc: (method: string, input: any) => Promise<any> | any,
  options: { onChange?: (trigger: () => void) => void } = {},
) {
  const source = readFileSync(resolve(guiDir, "init.js"), "utf8")
  const module = { exports: {} as any }
  const plugin = {
    defineWindow: (setup: (ctx: any) => void) => ({ kind: "window", setup }),
  }
  const fakeRequire = (name: string) => {
    if (name === "@opencode/plugin") return plugin
    if (name === "@opencode/ui") return fakeUi
    throw new Error(`unexpected require ${name}`)
  }
  new Function("require", "module", "exports", source)(fakeRequire, module, module.exports)
  expect(module.exports.kind).toBe("window")

  const slots: any[] = []
  const dialogs: any[] = []
  const calls: Array<{ method: string; input: any }> = []
  let openDialog: string | null = null
  const dialogService = {
    Open: (id: string) => {
      openDialog = id
    },
    Close: () => {
      openDialog = null
    },
    IsOpen: (id: string) => openDialog === id,
  }
  const server: Record<string, any> = {
    RpcAsync: async (_rpcId: string, method: string, input: any) => {
      calls.push({ method, input })
      try {
        const output = await rpc(method, input)
        return { ok: true, status: 200, json: { output }, text: "" }
      } catch (error) {
        return { ok: false, status: 500, text: error instanceof Error ? error.message : String(error) }
      }
    },
  }
  let eventName: string | null = null
  if (options.onChange) {
    server.OnEvent = (name: string) => {
      eventName = name
      let listener: (() => void) | null = null
      return {
        Connect: (callback: () => void) => {
          listener = callback
          options.onChange!(() => listener?.())
          return {
            Disconnect: () => {
              listener = null
            },
          }
        },
      }
    }
  }
  let fires = 0
  const ctx = {
    GetService: (name: string) => (name === "Server" ? server : name === "Dialog" ? dialogService : null),
    CreateSignal: () => ({ Fire: () => (fires += 1), Version: () => fires }),
    CreateEditor: (initial?: string) => editor(initial),
    AddSlot: (spec: any) => slots.push(spec),
    AddDialog: (spec: any) => dialogs.push(spec),
    Disposing: { Connect: () => ({ Disconnect() {} }) },
  }
  module.exports.setup(ctx)
  return {
    slots,
    dialogs,
    calls,
    dialogService,
    renderBar: () => (slots[0] ? slots[0].render({}, {}) : null),
    renderFlyout: () => (dialogs[0] ? dialogs[0].render({}, {}) : null),
    fires: () => fires,
    eventName: () => eventName,
  }
}

async function settle(): Promise<void> {
  for (let index = 0; index < 30; index += 1) await Promise.resolve()
}

describe("the macro-loop Psychoscript GUI part", () => {
  test("publishes a Psychoscript plugin.toml manifest beside the server entry", () => {
    const pkg = JSON.parse(readFileSync(resolve(packageDir, "package.json"), "utf8")) as {
      exports: Record<string, string>
    }
    expect(pkg.exports["."]).toBe("./index.ts")
    expect(existsSync(resolve(packageDir, "index.ts"))).toBe(true)
    expect(pkg.exports["./gui-experimental"]).toBe("./gui/plugin.toml")

    const manifestPath = resolve(packageDir, pkg.exports["./gui-experimental"])
    expect(existsSync(manifestPath)).toBe(true)
    const manifest = readFileSync(manifestPath, "utf8")
    expect(manifest).toContain('id = "macro-loop"')
    expect(manifest).toContain('contract = "1.21"')
    expect(manifest).toContain('entry = "init.js"')
    expect(manifest).toContain('capabilities = ["server-write"]')
    expect(existsSync(resolve(guiDir, "init.js"))).toBe(true)
    expect(existsSync(resolve(packageDir, "dist/gui.cjs"))).toBe(false)
  })

  test("contributes one window-bottom slot and one dialog", () => {
    const gui = loadGui(async () => ({ health: "green", running: 0, stalled: 0, text: "0 running · 0 stalled" }))
    expect(gui.slots).toHaveLength(1)
    expect(gui.slots[0].at).toBe("window.bottom")
    expect(gui.dialogs).toHaveLength(1)
    expect(gui.dialogs[0].title).toBe("Macro loop")
  })
})

describe("the window-bottom bar", () => {
  test("stays hidden until the first poll settles, then shows the count line and health", async () => {
    const gui = loadGui(async () => ({
      health: "green",
      running: 1,
      stalled: 0,
      text: "1 running · 0 stalled",
    }))
    expect(gui.renderBar()).toBeNull()
    await settle()

    const bar = gui.renderBar()
    const text = textOf(bar)
    expect(text).toContain("Macro loop")
    expect(text).toContain("1 running · 0 stalled")
    expect(findNodes(bar, (node) => node.props.fill === "#2bab60")).toHaveLength(1)
    expect(findNodes(bar, (node) => node.props.label === "Open macro loop details")).toHaveLength(1)
  })

  test("shows amber health for a stalled summary", async () => {
    const gui = loadGui(async () => ({
      health: "amber",
      running: 0,
      stalled: 1,
      text: "0 running · 1 stalled",
    }))
    await settle()
    const bar = gui.renderBar()
    expect(textOf(bar)).toContain("0 running · 1 stalled")
    expect(findNodes(bar, (node) => node.props.fill === "#f4a825")).toHaveLength(1)
  })

  test("reports an unavailable status in red after a failed fetch", async () => {
    const gui = loadGui(async () => {
      throw new Error("offline")
    })
    await settle()
    const bar = gui.renderBar()
    expect(textOf(bar)).toContain(STATUS_UNAVAILABLE)
    expect(findNodes(bar, (node) => node.props.fill === "#dd3c3c")).toHaveLength(1)
  })

  test("names each active run by id and repository beside the counts", async () => {
    const gui = loadGui(async () => ({
      health: "amber",
      running: 1,
      stalled: 1,
      runs: [
        { runId: "run-alpha", repo: "/repos/alpha" },
        { runId: "run-beta", repo: "/repos/beta" },
      ],
      text: "1 running · 1 stalled",
    }))
    await settle()

    const text = textOf(gui.renderBar())
    expect(text).toContain("1 running · 1 stalled")
    expect(text).toContain("run-alpha @ /repos/alpha")
    expect(text).toContain("run-beta @ /repos/beta")
  })

  test("refreshes on rpc.macro-loop.changed without waiting for the poll", async () => {
    const originalSetTimeout = globalThis.setTimeout
    const originalClearTimeout = globalThis.clearTimeout
    const timers: Array<() => void> = []
    globalThis.setTimeout = ((callback: () => void) => {
      timers.push(callback)
      return timers.length as any
    }) as any
    globalThis.clearTimeout = (() => {}) as any
    try {
      let polls = 0
      const changed: { trigger: (() => void) | null } = { trigger: null }
      const gui = loadGui(
        async (method) => {
          if (method === "summary") {
            polls += 1
            return polls === 1
              ? {
                  health: "green",
                  running: 0,
                  stalled: 0,
                  runs: [],
                  text: "0 running · 0 stalled",
                }
              : {
                  health: "green",
                  running: 1,
                  stalled: 0,
                  runs: [{ runId: "run-new", repo: "/repos/new" }],
                  text: "1 running · 0 stalled",
                }
          }
          return {}
        },
        {
          onChange: (callback) => {
            changed.trigger = callback
          },
        },
      )
      await settle()
      expect(gui.eventName()).toBe("rpc.macro-loop.changed")
      expect(polls).toBe(1)
      expect(textOf(gui.renderBar())).toContain("0 running · 0 stalled")

      const trigger = changed.trigger
      if (!trigger) throw new Error("no event subscription")
      trigger()
      expect(timers).toHaveLength(1)
      timers[0]()
      await settle()

      expect(polls).toBe(2)
      expect(textOf(gui.renderBar())).toContain("run-new @ /repos/new")
    } finally {
      globalThis.setTimeout = originalSetTimeout
      globalThis.clearTimeout = originalClearTimeout
    }
  })
})

describe("the flyout dialog", () => {
  test("polls runs and each run's stats, renders the rows, and closes", async () => {
    const reportPayload = runsPayload(
      [
        reportEntry({ runId: "run-live", repo: "/repo/live", liveness: "live", stepIndex: 0, totalSteps: 2 }),
        reportEntry({
          runId: "run-stalled",
          repo: "/repo/stalled",
          liveness: "stalled",
          stepIndex: 1,
          totalSteps: 3,
          currentStep: {
            id: "step",
            verb: "implement",
            attempts: 1,
            dispatchedAt: new Date(1_700_000_000_000).toISOString(),
            elapsedMs: 0,
            boundMs: 60_000,
            loopIteration: 2,
          },
        }),
      ],
      { "run-stalled": "macro_resume <run>" },
    )
    const statsText = "implement count 1 p50 0.5 p95 0.5 max 0.5 lost 0"
    const gui = loadGui(async (method) => {
      if (method === "summary") return { health: "green", running: 1, stalled: 0, text: "1 running · 0 stalled" }
      if (method === "runs") return reportPayload
      if (method === "stats") return { text: statsText, summary: statsText }
      throw new Error(`unexpected method ${method}`)
    })
    await settle()

    const bar = gui.renderBar()
    const open = findNodes(bar, (node) => node.props.onPress !== undefined)[0]
    open.props.onPress()
    await settle()

    expect(gui.dialogService.IsOpen("flyout")).toBe(true)
    const flyout = gui.renderFlyout()
    const text = textOf(flyout)
    expect(text).toContain("run-live")
    expect(text).toContain("/repo/live")
    expect(text).toContain("live")
    expect(text).toContain("1/2")
    expect(text).toContain("run-stalled")
    expect(text).toContain("stalled")
    expect(text).toContain("iteration 2 · step 2/3")
    expect(text).toContain("macro_resume <run>")
    expect(text).toContain(statsText)
    const statsCalls = gui.calls.filter((call) => call.method === "stats")
    expect(statsCalls).toEqual([
      { method: "stats", input: { run: "run-live", repo: "/repo/live" } },
      { method: "stats", input: { run: "run-stalled", repo: "/repo/stalled" } },
    ])

    const close = findNodes(flyout, (node) => node.props.text === "Close")[0]
    close.props.onPress()
    expect(gui.dialogService.IsOpen("flyout")).toBe(false)
  })

  test("shows the unavailable message when the runs fetch fails", async () => {
    const gui = loadGui(async (method) => {
      if (method === "summary") return { health: "green", running: 0, stalled: 0, text: "0 running · 0 stalled" }
      throw new Error("offline")
    })
    await settle()
    const open = findNodes(gui.renderBar(), (node) => node.props.onPress !== undefined)[0]
    open.props.onPress()
    await settle()
    expect(textOf(gui.renderFlyout())).toContain(STATUS_UNAVAILABLE)
  })
})

describe("flyoutRows", () => {
  const client = (stats: StatsClient["stats"]): StatsClient => ({ stats })

  test("fetches each run's own statistics with that entry's run and repo", async () => {
    const seen: Array<{ run: string; repo?: string }> = []
    const rows = await flyoutRows(
      client(async (input) => {
        seen.push(input)
        return { text: "s", summary: `stats for ${input.run}` }
      }),
      report([
        reportEntry({ runId: "a", repo: "/one" }),
        reportEntry({ runId: "b", repo: "/two" }),
      ]),
      { a: null, b: "macro_answer b" },
    )
    expect(seen).toEqual([
      { run: "a", repo: "/one" },
      { run: "b", repo: "/two" },
    ])
    expect(rows.map((row) => row.stats)).toEqual(["stats for a", "stats for b"])
    expect(rows.map((row) => row.hint)).toEqual([null, "macro_answer b"])
  })

  test("renders the neutral placeholder for a run whose stats read fails", async () => {
    const rows = await flyoutRows(
      client(async () => ({ error: "unavailable" })),
      report([reportEntry({ runId: "a" })]),
      {},
    )
    expect(rows[0].stats).toBe("—")
  })
})

describe("startPolling replacement through the host clock", () => {
  test("the bar re-polls on the interval", async () => {
    const originalSetInterval = globalThis.setInterval
    const originalClearInterval = globalThis.clearInterval
    const callbacks: Array<() => void> = []
    globalThis.setInterval = ((callback: () => void) => {
      callbacks.push(callback)
      return callbacks.length as any
    }) as any
    globalThis.clearInterval = (() => {}) as any
    try {
      let polls = 0
      const gui = loadGui(async (method) => {
        if (method === "summary") {
          polls += 1
          return { health: "green", running: polls, stalled: 0, text: `${polls} running · 0 stalled` }
        }
        return {}
      })
      await settle()
      expect(polls).toBe(1)
      callbacks[0]()
      await settle()
      expect(polls).toBe(2)
      expect(textOf(gui.renderBar())).toContain("2 running · 0 stalled")
    } finally {
      globalThis.setInterval = originalSetInterval
      globalThis.clearInterval = originalClearInterval
    }
  })
})

describe("the flyout's progress rows and controls", () => {
  const statsText = "implement count 1 p50 0.5 p95 0.5 max 0.5 lost 0"

  function openFlyout(gui: ReturnType<typeof loadGui>) {
    const open = findNodes(gui.renderBar(), (node) => node.props.label === "Open macro loop details")[0]
    open.props.onPress()
  }

  function rowNode(gui: ReturnType<typeof loadGui>, runId: string) {
    return findNodes(gui.renderFlyout(), (node) => node.props.key === runId && node.props.onPress)[0]
  }

  function button(gui: ReturnType<typeof loadGui>, text: string) {
    return findNodes(gui.renderFlyout(), (node) => node.type === "button" && node.props.text === text)[0]
  }

  test("renders verb, work item, budgets, tokens, questions, terminal labels, and collapsed finished stats", async () => {
    const built = runsPayload([
      reportEntry({
        runId: "run-live",
        repo: "/repo/live",
        liveness: "live",
        currentStep: {
          id: "s1",
          verb: "implement",
          attempts: 1,
          dispatchedAt: new Date(1_700_000_000_000).toISOString(),
          elapsedMs: 5_000,
          boundMs: 60_000,
        },
        currentWorkItem: "alpha",
        spentTokens: 123,
        openQuestions: ["s9"],
      }),
      reportEntry({
        runId: "run-paused",
        repo: "/repo/paused",
        liveness: "stalled",
        status: "paused",
        stepIndex: 1,
        totalSteps: 3,
        loopIteration: 2,
        loopRange: { start: 1, size: 1 },
        currentStep: null,
      }),
      reportEntry({
        runId: "run-done",
        repo: "/repo/done",
        liveness: "terminal",
        status: "done",
        active: false,
      }),
      reportEntry({
        runId: "run-stopped",
        repo: "/repo/stopped",
        liveness: "terminal",
        status: "stopped",
        stopReason: "operator",
        active: false,
      }),
    ])
    const gui = loadGui(async (method, input) => {
      if (method === "summary") return { health: "green", running: 1, stalled: 0, text: "1 running · 0 stalled" }
      if (method === "runs") return built
      if (method === "stats") return { text: statsText, summary: `${statsText} ${input.run}` }
      throw new Error(`unexpected method ${method}`)
    })
    await settle()
    openFlyout(gui)
    await settle()

    const text = textOf(gui.renderFlyout())
    expect(text).toContain("implement 5s/1m")
    expect(text).toContain("alpha")
    expect(text).toContain("iter 0/10")
    expect(text).toContain("123 tokens")
    expect(text).toContain("1 open question")
    expect(text).toContain("iteration 2 · step 1/1")
    expect(text).not.toContain("run-done")
    expect(text).not.toContain("run-stopped")
    const firstStats = gui.calls.filter((call) => call.method === "stats").map((call) => call.input.run)
    expect(firstStats).toEqual(["run-live", "run-paused"])

    const toggle = button(gui, "Show finished")
    expect(toggle).toBeDefined()
    toggle.props.onPress()
    await settle()

    const shown = textOf(gui.renderFlyout())
    expect(shown).toContain("run-done")
    expect(shown).toContain("done")
    expect(shown).toContain("run-stopped")
    expect(shown).toContain("stopped (operator)")
    const allStats = gui.calls.filter((call) => call.method === "stats").map((call) => call.input.run)
    expect(allStats).toContain("run-done")
    expect(allStats).toContain("run-stopped")
  })

  test("renders a parked question from status and answers with a stored option", async () => {
    const built = runsPayload([
      reportEntry({
        runId: "run-parked",
        repo: "/repo/parked",
        liveness: "stalled",
        status: "awaiting_operator",
        openQuestions: ["s2"],
      }),
    ])
    const snapshot = {
      id: "run-parked",
      status: "awaiting_operator",
      questions: [
        {
          id: "s2",
          step: "s2",
          text: "Which branch should I target?",
          options: ["main", "dev"],
          default: "main",
          context: "branch is unset in the checkout",
        },
      ],
    }
    const gui = loadGui(async (method, input) => {
      if (method === "summary") return { health: "amber", running: 0, stalled: 1, text: "0 running · 1 stalled" }
      if (method === "runs") return built
      if (method === "stats") return { text: statsText, summary: statsText }
      if (method === "status") {
        expect(input).toEqual({ run: "run-parked", repo: "/repo/parked" })
        return snapshot
      }
      if (method === "answer") return { ok: true }
      throw new Error(`unexpected method ${method}`)
    })
    await settle()
    openFlyout(gui)
    await settle()

    const row = rowNode(gui, "run-parked")
    expect(row).toBeDefined()
    row.props.onPress()
    await settle()

    const detailText = textOf(gui.renderFlyout())
    expect(detailText).toContain("Which branch should I target?")
    expect(detailText).toContain("Default: main")
    expect(detailText).toContain("Context: branch is unset in the checkout")
    expect(gui.calls.some((call) => call.method === "status")).toBe(true)

    const option = button(gui, "dev")
    expect(option).toBeDefined()
    option.props.onPress()
    await settle()

    const answerCall = gui.calls.find((call) => call.method === "answer")
    expect(answerCall).toEqual({
      method: "answer",
      input: { run: "run-parked", step: "s2", text: "dev", repo: "/repo/parked" },
    })
  })

  test("offers pause, resume, stop confirmation, and requeue with their RPC inputs", async () => {
    const built = runsPayload([
      reportEntry({
        runId: "run-live",
        repo: "/repo/live",
        liveness: "live",
        status: "running",
        dispatchedSteps: [
          {
            id: "s4",
            verb: "implement",
            dispatchedAt: new Date(1_700_000_000_000).toISOString(),
            elapsedMs: 90_000,
            boundMs: 60_000,
          },
        ],
      }),
      reportEntry({
        runId: "run-paused",
        repo: "/repo/paused",
        liveness: "stalled",
        status: "paused",
      }),
    ])
    const gui = loadGui(async (method) => {
      if (method === "summary") return { health: "green", running: 1, stalled: 0, text: "1 running · 0 stalled" }
      if (method === "runs") return built
      if (method === "stats") return { text: statsText, summary: statsText }
      if (method === "status") return { id: "run-live", status: "running" }
      return { ok: true }
    })
    await settle()
    openFlyout(gui)
    await settle()

    rowNode(gui, "run-live").props.onPress()
    await settle()

    button(gui, "Pause").props.onPress()
    await settle()
    expect(gui.calls.find((call) => call.method === "pause")?.input).toEqual({
      run: "run-live",
      repo: "/repo/live",
    })

    button(gui, "Requeue").props.onPress()
    await settle()
    expect(gui.calls.find((call) => call.method === "requeue")?.input).toEqual({
      run: "run-live",
      step: "s4",
      repo: "/repo/live",
    })

    button(gui, "Stop").props.onPress()
    await settle()
    expect(gui.calls.some((call) => call.method === "stop")).toBe(false)
    expect(textOf(gui.renderFlyout())).toContain("Confirm stop")
    button(gui, "Confirm stop").props.onPress()
    await settle()
    expect(gui.calls.find((call) => call.method === "stop")?.input).toEqual({
      run: "run-live",
      repo: "/repo/live",
    })

    rowNode(gui, "run-paused").props.onPress()
    await settle()
    button(gui, "Resume").props.onPress()
    await settle()
    expect(gui.calls.find((call) => call.method === "resume")?.input).toEqual({
      run: "run-paused",
      repo: "/repo/paused",
    })
  })

  test("shows a control failure line for a refused result and a thrown call, and clears it", async () => {
    const built = runsPayload([
      reportEntry({ runId: "run-live", repo: "/repo/live", liveness: "live", status: "running" }),
    ])
    let pauseAttempt = 0
    const gui = loadGui(async (method) => {
      if (method === "summary") return { health: "green", running: 1, stalled: 0, text: "1 running · 0 stalled" }
      if (method === "runs") return built
      if (method === "stats") return { text: statsText, summary: statsText }
      if (method === "status") return { id: "run-live", status: "running" }
      if (method === "pause") {
        pauseAttempt += 1
        if (pauseAttempt === 1) return { ok: false, error: "run is not running" }
        if (pauseAttempt === 2) throw new Error("RPC pause failed (500)")
        return { ok: true }
      }
      return { ok: true }
    })
    await settle()
    openFlyout(gui)
    await settle()
    rowNode(gui, "run-live").props.onPress()
    await settle()

    button(gui, "Pause").props.onPress()
    await settle()
    expect(textOf(gui.renderFlyout())).toContain("run is not running")

    button(gui, "Pause").props.onPress()
    await settle()
    expect(textOf(gui.renderFlyout())).toContain("RPC pause failed (500)")

    button(gui, "Pause").props.onPress()
    await settle()
    expect(textOf(gui.renderFlyout())).not.toContain("RPC pause failed (500)")
  })

  test("refreshes the open flyout on rpc.macro-loop.changed and keeps the poll fallback", async () => {
    const originalSetTimeout = globalThis.setTimeout
    const originalClearTimeout = globalThis.clearTimeout
    const timers: Array<() => void> = []
    globalThis.setTimeout = ((callback: () => void) => {
      timers.push(callback)
      return timers.length as any
    }) as any
    globalThis.clearTimeout = (() => {}) as any
    try {
      let runsPolls = 0
      const changed: { trigger: (() => void) | null } = { trigger: null }
      const built = runsPayload([
        reportEntry({ runId: "run-live", repo: "/repo/live", liveness: "live", status: "running" }),
      ])
      const gui = loadGui(
        async (method) => {
          if (method === "summary") return { health: "green", running: 1, stalled: 0, text: "1 running · 0 stalled" }
          if (method === "runs") {
            runsPolls += 1
            return built
          }
          if (method === "stats") return { text: statsText, summary: statsText }
          throw new Error(`unexpected method ${method}`)
        },
        {
          onChange: (callback) => {
            changed.trigger = callback
          },
        },
      )
      await settle()
      openFlyout(gui)
      await settle()
      expect(runsPolls).toBe(1)

      const trigger = changed.trigger
      if (!trigger) throw new Error("no event subscription")
      trigger()
      expect(timers).toHaveLength(1)
      timers[0]()
      await settle()
      expect(runsPolls).toBe(2)
    } finally {
      globalThis.setTimeout = originalSetTimeout
      globalThis.clearTimeout = originalClearTimeout
    }
  })
})
