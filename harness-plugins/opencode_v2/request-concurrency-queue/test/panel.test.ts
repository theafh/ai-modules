import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type {
  ConfigSnapshot,
  ProviderStatus,
  SaveResult,
  StatusSnapshot,
  Summary,
  TransitionRecord,
} from "../src/rpc.js"
import { loadColor, providerRow, subagentRow } from "../src/status.js"

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const guiDir = resolve(packageDir, "gui")

interface UiNode {
  readonly type: string
  readonly props: Record<string, any>
  readonly children: unknown[]
}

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
  checkbox: (props: Record<string, any>) => ({ type: "checkbox", props, children: [] }),
  select: (props: Record<string, any>) => ({ type: "select", props, children: [] }),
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

function emptyBlocked() {
  return { slots: 0, context: 0, budget: 0, breaker: 0, draining: 0 }
}

function provider(over: Partial<ProviderStatus> & { providerID: string }): ProviderStatus {
  const active = over.active ?? 0
  const queued = over.queued ?? 0
  const max = over.max ?? 1
  return {
    providerID: over.providerID,
    active,
    queued,
    max,
    ceiling: over.ceiling ?? max,
    sessions: over.sessions ?? 0,
    activeSessionIDs: over.activeSessionIDs ?? [],
    utilization: over.utilization ?? (max === 0 ? 0 : Math.min(1, active / max)),
    demand: over.demand ?? (max === 0 ? 0 : (active + queued) / max),
    tokensAvailable: over.tokensAvailable ?? 0,
    tokensCapacity: over.tokensCapacity ?? 0,
    tokensPausedUntil: over.tokensPausedUntil ?? 0,
    blocked: over.blocked ?? emptyBlocked(),
    contextInFlight: over.contextInFlight,
    contextCapacity: over.contextCapacity,
    breaker: over.breaker ?? "closed",
    breakerRetryAfterMs: over.breakerRetryAfterMs ?? 0,
    stalls: over.stalls ?? 0,
  }
}

function transition(index: number, overrides: Partial<TransitionRecord> = {}): TransitionRecord {
  return {
    timestamp: 1_700_000_000_000 + index * 1000,
    providerID: "acme",
    kind: "acquired",
    sessionID: `session-${index}`,
    active: 1,
    queued: 0,
    ...overrides,
  }
}

function configSnapshot(over: Partial<ConfigSnapshot> = {}): ConfigSnapshot {
  return {
    providers: { acme: 8 },
    providerSetEditable: true,
    tokens: { acme: { capacity: 500000, refillPerMinute: 500000, safetyFactor: 1.1 } },
    scheduler: {
      contextCapacity: 0,
      contextCeiling: 0,
      reserveShare: 0.25,
      smallShare: 0.1,
      agingMs: 30000,
      queueDeadlineMs: 0,
      relayQueueDeadlineMs: 0,
      auxiliaryLeaseMs: 330000,
      breaker: { threshold: 3, cooldownMs: 60000, mode: "fail" },
    },
    subagents: { max: 8, hostAware: false },
    adaptive: false,
    ...over,
  }
}

function loadGui(rpc: (method: string, input: any) => Promise<any> | any) {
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
  const server = {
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
    renderDialog: () => (dialogs[0] ? dialogs[0].render({}, {}) : null),
    fires: () => fires,
  }
}

async function settle(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve()
}

describe("the request-concurrency-queue Psychoscript GUI part", () => {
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
    expect(manifest).toContain('id = "request-concurrency-queue"')
    expect(manifest).toContain('contract = "1.21"')
    expect(manifest).toContain('entry = "init.js"')
    expect(manifest).toContain('capabilities = ["server-write"]')
    expect(existsSync(resolve(guiDir, "init.js"))).toBe(true)
    expect(existsSync(resolve(packageDir, "dist/gui.cjs"))).toBe(false)
  })

  test("contributes one window-bottom slot and one Concurrency dialog", () => {
    const gui = loadGui(async () => ({ providers: [] }))
    expect(gui.slots).toHaveLength(1)
    expect(gui.slots[0].at).toBe("window.bottom")
    expect(gui.dialogs).toHaveLength(1)
    expect(gui.dialogs[0].title).toBe("Concurrency")
    expect(gui.dialogs[0].size).toBe("x-large")
  })
})

describe("the window-bottom bar", () => {
  const summary = (over: Partial<Summary> = {}): Summary => ({
    providers: [provider({ providerID: "acme", active: 1, queued: 0, max: 2, sessions: 1 })],
    ...over,
  })

  test("stays hidden until the first poll settles", async () => {
    const gui = loadGui(async () => summary())
    expect(gui.renderBar()).toBeNull()
    await settle()
    const bar = gui.renderBar()
    expect(textOf(bar)).toContain("Concurrency")
    expect(textOf(bar)).toContain("acme")
    expect(textOf(bar)).toContain("1/2")
  })

  test("shows in-flight slots over max and a separate queue badge", async () => {
    const gui = loadGui(async () => ({
      providers: [provider({ providerID: "acme", active: 8, queued: 4, max: 8, sessions: 3 })],
    }))
    await settle()
    const bar = gui.renderBar()
    const text = textOf(bar)
    expect(text).toContain("8/8")
    expect(text).toContain("+4")
    expect(findNodes(bar, (node) => node.props.help === "8 of 8 slots in use by 3 sessions · 4 waiting")).toHaveLength(2)
    const slot = findNodes(bar, (node) => node.props.content === "8/8")[0]
    expect(slot.props.color).toMatch(/^#[0-9a-f]{6}$/)
  })

  test("drops the queue badge when nothing waits", async () => {
    const gui = loadGui(async () => summary())
    await settle()
    const text = textOf(gui.renderBar())
    expect(text).not.toContain("+")
  })

  test("reports an unavailable status in the bar", async () => {
    const gui = loadGui(async () => {
      throw new Error("offline")
    })
    await settle()
    expect(textOf(gui.renderBar())).toContain("Status unavailable")
  })

  test("hides the bar when no provider is configured", async () => {
    const gui = loadGui(async () => ({ providers: [] }))
    await settle()
    expect(gui.renderBar()).toBeNull()
  })

  test("adds the subagent line when the fan-out gate is configured", async () => {
    const gui = loadGui(async () => ({
      providers: [provider({ providerID: "acme", active: 1, max: 2 })],
      subagents: { live: 2, active: 1, permits: 2, liveSessionIDs: [], queued: 1, max: 4, capacity: 3 },
    }))
    await settle()
    const text = textOf(gui.renderBar())
    expect(text).toContain("subagents")
    expect(text).toContain(subagentRow({ live: 2, active: 1, permits: 2, liveSessionIDs: [], queued: 1, max: 4, capacity: 3 })!.label)
  })
})

describe("the Concurrency dialog", () => {
  function snapshot(over: Partial<StatusSnapshot> = {}): StatusSnapshot {
    return {
      providers: [provider({ providerID: "acme", active: 1, queued: 0, max: 2, sessions: 1 })],
      transitions: [],
      ...over,
    }
  }

  test("renders the provider table, the fan-out line, and the activity feed newest first", async () => {
    const statusSnapshot: StatusSnapshot = {
      providers: [
        provider({ providerID: "acme", active: 2, queued: 1, max: 4, sessions: 2 }),
      ],
      transitions: [
        transition(0, { kind: "acquired", sessionID: "older", active: 1 }),
        transition(1, { kind: "queued", sessionID: "newer", reason: "slots", active: 1, queued: 1 }),
      ],
      sessionDetails: [
        {
          sessionID: "older",
          title: "Older session",
          agent: "general",
          directory: "/Users/x/code/no-cms",
        },
        { sessionID: "newer", title: "Newer session", agent: "build", directory: "/Users/x/code/other" },
      ],
      subagents: { live: 1, active: 1, permits: 1, liveSessionIDs: [], queued: 0, max: 4, capacity: 4 },
    }
    const gui = loadGui(async (method) => {
      if (method === "summary") return { providers: statusSnapshot.providers, subagents: statusSnapshot.subagents }
      if (method === "status") return statusSnapshot
      if (method === "config") return configSnapshot()
      throw new Error(`unexpected ${method}`)
    })
    await settle()
    findNodes(gui.renderBar(), (node) => node.props.onPress !== undefined)[0].props.onPress()
    await settle()
    expect(gui.dialogService.IsOpen("concurrency")).toBe(true)

    const dialog = gui.renderDialog()
    const text = textOf(dialog)
    for (const label of ["PROVIDER", "ACTIVE", "QUEUED", "TOKENS", "UTIL", "DEMAND"]) {
      expect(text).toContain(label)
    }
    for (const node of findNodes(dialog, (node) => node.props.textAlign !== undefined)) {
      expect(["start", "center", "end"]).toContain(node.props.textAlign)
    }
    expect(text).toContain("acme")
    expect(text).toContain("2")
    expect(text).toContain(" / 4")
    expect(text).toContain("1")
    expect(text).toContain("50%")
    expect(text).toContain("75%")
    expect(text).toContain("SUBAGENTS")
    expect(text).toContain("1 live · 1 active · 1 permits · 4 permit ceiling")
    expect(text).toContain("RECENT ACTIVITY")
    expect(text).toContain("Older session")
    expect(text).toContain(" · no-cms")
    expect(text).toContain("Newer session")
    expect(text).toContain(" · other")
    expect(text).toContain("slots full")
    expect(text).toContain("1 active · 1 queued")
    const queuedKind = findNodes(
      dialog,
      (node) => node.props.content === "QUEUED" && node.props.w === 55,
    )[0]
    const acquiredKind = findNodes(
      dialog,
      (node) => node.props.content === "ACQUIRED" && node.props.w === 55,
    )[0]
    const reason = findNodes(dialog, (node) => node.props.content === "slots full")[0]
    expect(queuedKind.props.color).toBe("#fbbf24")
    expect(acquiredKind.props.color).toBe("#4ade80")
    expect(reason.props.color).toBe("#fbbf24")
    expect(text.indexOf("Newer session")).toBeLessThan(text.indexOf("Older session"))
    const providerCell = findNodes(dialog, (node) => node.props.content === "2")[0]
    expect(providerCell.props.color).toMatch(/^#[0-9a-f]{6}$/)
    const providerRow = findNodes(
      dialog,
      (node) => node.props.key === "status:acme",
    )[0]
    expect(providerRow.props.borderSides).toEqual([0, 0, 0, 2])
    expect(providerRow.props.border).toMatch(/^#[0-9a-f]{6}$/)
  })

  test("shows Status unavailable when the dialog's status fetch fails", async () => {
    const gui = loadGui(async (method) => {
      if (method === "summary") return { providers: [provider({ providerID: "acme", active: 1, max: 2 })] }
      if (method === "status") throw new Error("offline")
      if (method === "config") return configSnapshot()
      throw new Error(`unexpected ${method}`)
    })
    await settle()
    findNodes(gui.renderBar(), (node) => node.props.onPress !== undefined)[0].props.onPress()
    await settle()
    expect(textOf(gui.renderDialog())).toContain("Status unavailable")
  })

  test("switches to Config, edits fields, adds a provider, and saves it", async () => {
    let saved: ConfigSnapshot | null = null
    const gui = loadGui(async (method, input) => {
      if (method === "summary") return { providers: [provider({ providerID: "acme", active: 1, max: 8 })] }
      if (method === "status") return snapshot()
      if (method === "config") return configSnapshot()
      if (method === "save") {
        saved = input
        return { ok: true, errors: [], restartRequired: true } satisfies SaveResult
      }
      throw new Error(`unexpected ${method}`)
    })
    await settle()
    findNodes(gui.renderBar(), (node) => node.props.onPress !== undefined)[0].props.onPress()
    await settle()

    const configTab = findNodes(gui.renderDialog(), (node) => node.props.label === "Config")[0]
    configTab.props.onPress()
    let dialog = gui.renderDialog()
    let text = textOf(dialog)
    expect(text).toContain("PROVIDERS")
    expect(text).toContain("acme · max concurrent")
    expect(text).toContain("Add provider")
    expect(text).toContain("SUBAGENTS")
    expect(text).toContain("Live child permits")
    expect(text).toContain("Host-aware ceiling")
    expect(text).toContain("Adaptive request width")

    // The loaded config values seed the editors.
    const acmeMax = findNodes(dialog, (node) => node.props.key === "providers:acme")[0]
    expect(acmeMax.props.editor.Text()).toBe("8")

    // Change a number field, add a provider, and save.
    acmeMax.props.editor.SetText("6")
    findNodes(dialog, (node) => node.props.key === "new:providerID")[0].props.editor.SetText("beta")
    findNodes(dialog, (node) => node.props.key === "new:providerMax")[0].props.editor.SetText("4")
    findNodes(dialog, (node) => node.props.text === "Add provider")[0].props.onPress()
    await settle()
    dialog = gui.renderDialog()
    expect(textOf(dialog)).toContain("beta · max concurrent")

    findNodes(dialog, (node) => node.props.text === "Save")[0].props.onPress()
    await settle()
    expect(saved).not.toBeNull()
    expect(saved!.providers).toEqual({ acme: 6, beta: 4 })
    expect(saved!.tokens).toEqual({
      acme: { capacity: 500000, refillPerMinute: 500000, safetyFactor: 1.1 },
    })
    expect(saved!.scheduler.breaker.mode).toBe("fail")
    expect(saved!.subagents).toEqual({ max: 8, hostAware: false })

    // A provider-set save that needs a restart keeps Save disabled.
    dialog = gui.renderDialog()
    expect(textOf(dialog)).toContain("needs a restart")
    expect(findNodes(dialog, (node) => node.props.text === "Save")[0].props.disabled).toBe(true)
  })

  test("round-trips relayQueueDeadlineMs through a dialog save", async () => {
    let saved: ConfigSnapshot | null = null
    const loaded = configSnapshot()
    loaded.scheduler.queueDeadlineMs = 50000
    loaded.scheduler.relayQueueDeadlineMs = 240000
    const gui = loadGui(async (method, input) => {
      if (method === "summary") return { providers: [provider({ providerID: "acme", active: 1, max: 8 })] }
      if (method === "status") return snapshot()
      if (method === "config") return loaded
      if (method === "save") {
        saved = input
        return { ok: true, errors: [], restartRequired: false } satisfies SaveResult
      }
      throw new Error(`unexpected ${method}`)
    })
    await settle()
    findNodes(gui.renderBar(), (node) => node.props.onPress !== undefined)[0].props.onPress()
    await settle()
    findNodes(gui.renderDialog(), (node) => node.props.label === "Config")[0].props.onPress()
    await settle()

    const dialog = gui.renderDialog()
    const relayEditor = findNodes(
      dialog,
      (node) => node.props.key === "scheduler:relayQueueDeadlineMs",
    )[0]
    expect(relayEditor.props.editor.Text()).toBe("240000")
    relayEditor.props.editor.SetText("200000")
    findNodes(gui.renderDialog(), (node) => node.props.text === "Save")[0].props.onPress()
    await settle()
    expect(saved).not.toBeNull()
    expect(saved!.scheduler.queueDeadlineMs).toBe(50000)
    expect(saved!.scheduler.relayQueueDeadlineMs).toBe(200000)
  })

  test("toggles host-aware subagents and removes a provider", async () => {
    let saved: ConfigSnapshot | null = null
    const gui = loadGui(async (method, input) => {
      if (method === "summary") return { providers: [provider({ providerID: "acme", active: 1, max: 8 })] }
      if (method === "status") return snapshot()
      if (method === "config") return configSnapshot({ providers: { acme: 8, beta: 2 } })
      if (method === "save") {
        saved = input
        return { ok: true, errors: [], restartRequired: false } satisfies SaveResult
      }
      throw new Error(`unexpected ${method}`)
    })
    await settle()
    findNodes(gui.renderBar(), (node) => node.props.onPress !== undefined)[0].props.onPress()
    await settle()
    findNodes(gui.renderDialog(), (node) => node.props.label === "Config")[0].props.onPress()
    await settle()

    let dialog = gui.renderDialog()
    const hostAware = findNodes(dialog, (node) => node.type === "checkbox" && node.props.label === "Host-aware ceiling")[0]
    expect(hostAware.props.checked).toBe(false)
    hostAware.props.onChange({ checked: true })
    await settle()
    dialog = gui.renderDialog()
    const removeBeta = findNodes(dialog, (node) => node.props.text === "Remove")[1]
    removeBeta.props.onPress()
    await settle()
    dialog = gui.renderDialog()
    findNodes(dialog, (node) => node.props.text === "Save")[0].props.onPress()
    await settle()
    expect(saved!.providers).toEqual({ acme: 8 })
    expect(saved!.subagents).toEqual({ max: 8, hostAware: true })
    expect(saved!.tokens.beta).toBeUndefined()
  })

  test("refuses a duplicate or empty provider add with a visible error", async () => {
    const gui = loadGui(async (method) => {
      if (method === "summary") return { providers: [provider({ providerID: "acme", active: 1, max: 8 })] }
      if (method === "status") return snapshot()
      if (method === "config") return configSnapshot()
      throw new Error(`unexpected ${method}`)
    })
    await settle()
    findNodes(gui.renderBar(), (node) => node.props.onPress !== undefined)[0].props.onPress()
    await settle()
    findNodes(gui.renderDialog(), (node) => node.props.label === "Config")[0].props.onPress()
    await settle()

    let dialog = gui.renderDialog()
    findNodes(dialog, (node) => node.props.key === "new:providerID")[0].props.editor.SetText("acme")
    findNodes(dialog, (node) => node.props.key === "new:providerMax")[0].props.editor.SetText("2")
    findNodes(dialog, (node) => node.props.text === "Add provider")[0].props.onPress()
    await settle()
    dialog = gui.renderDialog()
    expect(textOf(dialog)).toContain('Provider "acme" is already configured.')

    findNodes(dialog, (node) => node.props.key === "new:providerID")[0].props.editor.SetText("   ")
    findNodes(dialog, (node) => node.props.text === "Add provider")[0].props.onPress()
    await settle()
    expect(textOf(gui.renderDialog())).toContain("A provider ID is required.")
  })

  test("hides add and remove when plugin options own the provider set", async () => {
    const gui = loadGui(async (method) => {
      if (method === "summary") return { providers: [provider({ providerID: "acme", active: 1, max: 8 })] }
      if (method === "status") return snapshot()
      if (method === "config") return configSnapshot({ providerSetEditable: false })
      throw new Error(`unexpected ${method}`)
    })
    await settle()
    findNodes(gui.renderBar(), (node) => node.props.onPress !== undefined)[0].props.onPress()
    await settle()
    findNodes(gui.renderDialog(), (node) => node.props.label === "Config")[0].props.onPress()
    await settle()
    const dialog = gui.renderDialog()
    const text = textOf(dialog)
    expect(text).toContain("acme · max concurrent")
    expect(text).not.toContain("Add provider")
    expect(text).not.toContain("Remove")
    expect(text).toContain("The provider set comes from the plugin's options")
  })

  test("offers a Retry after the config load fails", async () => {
    let configAttempts = 0
    const gui = loadGui(async (method) => {
      if (method === "summary") return { providers: [provider({ providerID: "acme", active: 1, max: 8 })] }
      if (method === "status") return snapshot()
      if (method === "config") {
        configAttempts += 1
        if (configAttempts === 1) throw new Error("boom")
        return configSnapshot()
      }
      throw new Error(`unexpected ${method}`)
    })
    await settle()
    findNodes(gui.renderBar(), (node) => node.props.onPress !== undefined)[0].props.onPress()
    await settle()
    findNodes(gui.renderDialog(), (node) => node.props.label === "Config")[0].props.onPress()
    await settle()
    let text = textOf(gui.renderDialog())
    expect(text).toContain("Could not read the plugin settings: boom")
    expect(text).toContain("Retry")
    findNodes(gui.renderDialog(), (node) => node.props.text === "Retry")[0].props.onPress()
    await settle()
    text = textOf(gui.renderDialog())
    expect(text).toContain("acme · max concurrent")
    expect(text).not.toContain("Could not read the plugin settings")
  })
})

describe("the status split's pure helpers", () => {
  test("providerRow and loadColor keep the server's formatting", () => {
    const row = providerRow(provider({ providerID: "acme", active: 8, queued: 4, max: 8, sessions: 3 }))
    expect(row.slotLabel).toBe("8/8")
    expect(row.queueLabel).toBe("+4")
    expect(row.title).toBe("8 of 8 slots in use by 3 sessions · 4 waiting")
    expect(loadColor(100)).toContain("hsl(")
  })
})
