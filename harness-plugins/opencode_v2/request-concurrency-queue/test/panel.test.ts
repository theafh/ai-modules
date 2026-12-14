import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Panel, Slot, Style } from "@opencode/plugin/gui"
import { renderToString } from "solid-js/web"
import { build, createServer, type ViteDevServer } from "vite"
import gui, { barStateFrom, seedSnapshot, startSubscription, STATUS_UNAVAILABLE, statusBodyState } from "../src/gui.tsx"
import * as guiModule from "../src/gui.tsx"
import { configSnapshot, loadConfigFile, saveConfig } from "../src/index.js"
import { CONFIG_STYLE, PANEL_STYLE } from "../src/panel-style.js"
import type { ConfigSnapshot, ProviderStatus, StatusSnapshot, Summary, TransitionRecord } from "../src/rpc.js"
import { createStore } from "../src/store.js"
import {
  PANEL_TRANSITION_LIMIT,
  loadColor,
  providerRow,
  subscribeStatus,
  transitionRows,
  type StatusClient,
} from "../src/status.js"

function emptyBlocked() {
  return { slots: 0, context: 0, budget: 0, breaker: 0, draining: 0 }
}

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..")

/**
 * The panel source is JSX compiled by the Solid Vite plugin, and the test
 * runner's own JSX transform is not Solid's. Loading the source through Vite's
 * SSR module runner compiles it exactly as the app does, so the panel test
 * renders the real component rather than a hand-built stand-in.
 */
let vite: ViteDevServer
let viteCacheDir: string
let panelModule: {
  StatusBody: (props: { snapshot: StatusSnapshot | null }) => unknown
  StatusBarBody: (props: { summary: Summary | null; onOpen: () => void }) => unknown
  SubagentsSection: (props: {
    max: number
    hostAware: boolean
    onChange: (next: { max: number; hostAware: boolean }) => void
  }) => unknown
  editedSubagents: (
    current: { max: number; hostAware: boolean },
    edit: Partial<{ max: number; hostAware: boolean }>,
  ) => { max: number; hostAware: boolean }
  ProvidersSection: (props: {
    providers: Record<string, number>
    onMaxChange: (providerID: string, max: number) => void
    onRemove: (providerID: string) => void
    onAdd: (providerID: string, max: number) => boolean
    error?: string
    setEditable?: boolean
  }) => unknown
  editedProviders: (
    current: { providers: Record<string, number>; tokens: Record<string, TokenConfigShape> },
    edit: { kind: "add"; providerID: string; max: number } | { kind: "remove"; providerID: string },
  ) => { providers: Record<string, number>; tokens: Record<string, TokenConfigShape> }
  saveDisabled: (result: { ok: boolean; errors: string[]; restartRequired: boolean } | null) => boolean
  clearedMessages: (current: { providerError: string; notice: string }) => {
    providerError: string
    notice: string
  }
}

/** The token-budget fields a provider edit carries through unchanged. */
interface TokenConfigShape {
  capacity: number
  refillPerMinute: number
  safetyFactor: number
}

beforeAll(async () => {
  viteCacheDir = mkdtempSync(resolve(tmpdir(), "opencode-gui-ssr-"))
  vite = await createServer({
    configFile: resolve(packageDir, "vite.config.ts"),
    root: packageDir,
    logLevel: "silent",
    cacheDir: viteCacheDir,
    server: { middlewareMode: true },
    appType: "custom",
  })
  panelModule = (await vite.ssrLoadModule("/src/gui.tsx")) as typeof panelModule
}, 30_000)

afterAll(async () => {
  await vite?.close()
  rmSync(viteCacheDir, { recursive: true, force: true })
})

function renderPanel(snapshot: StatusSnapshot | null): string {
  return renderToString(() => panelModule.StatusBody({ snapshot }) as never)
}

function renderBar(summary: Summary | null): string {
  return renderToString(() => panelModule.StatusBarBody({ summary, onOpen: () => {} }) as never)
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** The slice of `text` between two literal markers, failing loudly when absent. */
function between(text: string, start: string, end: string): string {
  const from = text.indexOf(start)
  const to = from < 0 ? -1 : text.indexOf(end, from + start.length)
  if (from < 0 || to < 0) throw new Error(`could not slice between "${start}" and "${end}"`)
  return text.slice(from, to)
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

function snapshot(transitions: TransitionRecord[] = []): StatusSnapshot {
  return {
    providers: [{ providerID: "acme", active: 1, queued: 0, max: 2, ceiling: 2, sessions: 1, activeSessionIDs: [], utilization: 0.5, demand: 0.5, tokensAvailable: 0, tokensCapacity: 0, tokensPausedUntil: 0, blocked: emptyBlocked(), breaker: "closed", breakerRetryAfterMs: 0, stalls: 0 }],
    transitions,
  }
}

function providerSnapshot(provider: Partial<ProviderStatus> & Pick<ProviderStatus, "providerID">): StatusSnapshot {
  const active = provider.active ?? 0
  const queued = provider.queued ?? 0
  const max = provider.max ?? 1
  return {
    providers: [
      {
        providerID: provider.providerID,
        active,
        queued,
        max,
        ceiling: provider.ceiling ?? max,
        sessions: provider.sessions ?? 0,
        activeSessionIDs: provider.activeSessionIDs ?? [],
        utilization: max === 0 ? 0 : active / max,
        demand: max === 0 ? 0 : (active + queued) / max,
        tokensAvailable: provider.tokensAvailable ?? 0,
        tokensCapacity: provider.tokensCapacity ?? 0,
        tokensPausedUntil: provider.tokensPausedUntil ?? 0,
        blocked: provider.blocked ?? emptyBlocked(),
        breaker: provider.breaker ?? "closed",
        breakerRetryAfterMs: provider.breakerRetryAfterMs ?? 0,
        stalls: provider.stalls ?? 0,
      },
    ],
    transitions: [],
  }
}

/** The colour of the innermost span whose text is exactly `text`. */
function colorOfText(html: string, text: string): string | undefined {
  const index = html.indexOf(`>${text}<`)
  if (index < 0) return undefined
  const open = html.lastIndexOf("<span", index)
  return html.slice(open, index).match(/style="color:([^"]+)"/)?.[1]
}

/**
 * Imports the prebuilt bundle the way the desktop does: the app provides
 * `@opencode/plugin/gui`, `solid-js`, and `solid-js/web`. A bare in-process
 * `import()` cannot resolve the bundle's CommonJS `require` of those
 * import-condition-only packages, so a child Bun process carries the app's
 * conditions.
 */
function importGuiBundle(path: string): { exitCode: number; stdout: string; stderr: string } {
  const script = `
    const mod = await import(${JSON.stringify(pathToFileURL(path).href)})
    const plugin = mod.default?.setup ? mod.default : mod.default?.default
    console.log(JSON.stringify({ setup: typeof plugin?.setup, panel: typeof mod.panel?.region === "string" }))
  `
  const result = Bun.spawnSync({
    cmd: [process.execPath, "--conditions=browser", "--conditions=import", "-e", script],
    cwd: packageDir,
    stdout: "pipe",
    stderr: "pipe",
  })
  return {
    exitCode: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }
}

describe("concurrency status panel body", () => {
  test("reports an unavailable status and no rows or feed after a failed fetch", () => {
    const state = statusBodyState(null)

    expect(state).toEqual({ unavailable: true, rows: [], transitions: [] })
    expect(STATUS_UNAVAILABLE).toBe("Status unavailable")
  })

  test("carries one row per provider when a snapshot is present", () => {
    const state = statusBodyState(snapshot())

    expect(state.unavailable).toBe(false)
    expect(state.rows).toEqual([
      providerRow({ providerID: "acme", active: 1, queued: 0, max: 2, ceiling: 2, sessions: 1, activeSessionIDs: [], utilization: 0.5, demand: 0.5, tokensAvailable: 0, tokensCapacity: 0, tokensPausedUntil: 0, blocked: emptyBlocked(), breaker: "closed", breakerRetryAfterMs: 0, stalls: 0 }),
    ])
    expect(state.transitions).toEqual([])
  })

  test("renders labelled, separated columns with a colour for each load value", () => {
    const html = renderPanel(snapshot())

    for (const label of ["Provider", "Active", "Queued", "Tokens", "Util", "Demand"]) {
      expect(html).toContain(`>${label}<`)
    }
    expect(html).toContain(">acme<")
    expect(html).toContain(">50%<")
    expect(html).toMatch(/style="color:hsl\(/)
  })

  test("labels each feed row's kind and keeps its counts on one line", () => {
    const html = renderPanel(snapshot([transition(0, { kind: "queued", active: 2, queued: 1 })]))

    expect(html).toContain("request-concurrency-feed-kind is-queued")
    expect(html).toContain("2 active · 1 queued")
  })

  test("renders the feed newest first below the provider rows", () => {
    const html = renderPanel(
      snapshot([
        transition(0, { kind: "acquired", sessionID: "older" }),
        transition(1, { kind: "released", sessionID: "newer" }),
      ]),
    )

    expect(html).toContain("request-concurrency-status-provider")
    expect(html).toContain("request-concurrency-feed")
    expect(html.indexOf("request-concurrency-status-row")).toBeLessThan(html.indexOf("request-concurrency-feed"))

    const older = html.indexOf("older")
    const newer = html.indexOf("newer")
    expect(older).toBeGreaterThan(-1)
    expect(newer).toBeGreaterThan(-1)
    expect(newer).toBeLessThan(older)
    expect(html).toContain("released")
    expect(html).toContain("acquired")
  })

  test("caps the rendered feed window while the store keeps more history", () => {
    expect(PANEL_TRANSITION_LIMIT).toBe(60)
    const many = Array.from({ length: PANEL_TRANSITION_LIMIT + 5 }, (_, index) => transition(index))
    const rows = transitionRows(snapshot(many))

    expect(rows).toHaveLength(PANEL_TRANSITION_LIMIT)
    expect(rows[0].sessionID).toBe(`session-${many.length - 1}`)

    const html = renderPanel(snapshot(many))
    expect(html.match(/request-concurrency-feed-row/g)).toHaveLength(PANEL_TRANSITION_LIMIT)
  })

  test("renders the feed cells in time, kind, provider, agent, reason, session, counts order", () => {
    const snapshotWithDetails: StatusSnapshot = {
      ...snapshot([transition(0, { sessionID: "ses_aaaa1111" })]),
      sessionDetails: [
        {
          sessionID: "ses_aaaa1111",
          title: "Implement http response contract",
          agent: "general",
          directory: "/Users/x/Code/web_stack/no-cms",
        },
      ],
    }

    const html = renderPanel(snapshotWithDetails)
    const positions = [
      "request-concurrency-feed-time",
      "request-concurrency-feed-kind",
      "request-concurrency-feed-provider",
      "request-concurrency-feed-agent",
      "request-concurrency-feed-reason",
      "request-concurrency-feed-session",
      "request-concurrency-feed-counts",
    ].map((name) => html.indexOf(name))

    for (const position of positions) expect(position).toBeGreaterThan(-1)
    for (let index = 1; index < positions.length; index += 1) {
      expect(positions[index]).toBeGreaterThan(positions[index - 1])
    }
    expect(html).toContain(">general<")
    expect(html).toContain("· no-cms")
    const sessionCell = html.slice(
      html.indexOf("request-concurrency-feed-session"),
      html.indexOf("request-concurrency-feed-counts"),
    )
    expect(sessionCell).not.toContain("general")
  })

  test("labels each queue gate in the reason cell and leaves other kinds empty", () => {
    const gates = [
      ["slots", "slots full"],
      ["context", "context cap"],
      ["budget", "token budget"],
      ["breaker", "breaker open"],
      ["draining", "draining"],
    ] as const
    const transitions = gates.map(([gate], index) =>
      transition(index, { kind: "queued", reason: gate, active: 0, queued: index + 1 }),
    )
    const html = renderPanel(snapshot([...transitions, transition(99, { kind: "acquired" })]))

    for (const [, label] of gates) expect(html).toContain(label)
    expect(html).toContain('<span class="request-concurrency-feed-reason"></span>')
  })

  test("caps the feed at 36em and puts the only fr on the session column", () => {
    expect(PANEL_STYLE).toContain("max-height: 36em")
    expect(PANEL_STYLE).not.toContain("12em")
    expect(PANEL_STYLE).toContain(
      "grid-template-columns: auto 5em minmax(0, max-content) minmax(0, max-content) minmax(0, max-content) minmax(0, 1fr) auto;",
    )
    expect(PANEL_STYLE).not.toContain("0.6fr")
    expect(PANEL_STYLE).not.toContain("1.6fr")
    expect(PANEL_STYLE).toContain(".request-concurrency-feed-session {")
    expect(PANEL_STYLE).toMatch(
      /\.request-concurrency-feed-session-name \{[^}]*overflow: hidden[^}]*text-overflow: ellipsis/,
    )
  })

  test("names the session in each activity row and keeps the footer bar clean", () => {
    const base = providerSnapshot({ providerID: "acme", active: 2, max: 8, sessions: 2 })
    const snapshotWithDetails: StatusSnapshot = {
      ...base,
      transitions: [transition(0, { sessionID: "ses_aaaa1111", kind: "acquired", active: 2 })],
      sessionDetails: [
        {
          sessionID: "ses_aaaa1111",
          title: "Implement http response contract",
          agent: "general",
          directory: "/Users/x/Code/web_stack/no-cms",
        },
      ],
    }

    const html = renderPanel(snapshotWithDetails)

    expect(html).toContain("request-concurrency-feed-session-name")
    expect(html).toContain("Implement http response contract")
    expect(html).toContain(">general<")
    expect(html).toContain("· no-cms")
    // The provider table keeps one row per provider; the name lives in the feed.
    expect(html).not.toContain("request-concurrency-status-session")

    const bar = renderBar(snapshotWithDetails)
    expect(bar).not.toContain("Implement http response contract")
    expect(bar).toContain(">2/8<")
  })

  test("renders the window-bottom bar with one in-flight slot count per provider", () => {
    const html = renderBar(snapshot())

    expect(html).toContain("request-concurrency-bar")
    expect(html).toContain(">Concurrency<")
    expect(html).toContain(">acme<")
    expect(html).toContain(">1/2<")
    expect(html).toContain("Open concurrency details")
    expect(html).toMatch(/style="color:hsl\(/)
  })

  test("shows in-flight slots over max and adds a separate queue badge", () => {
    const overloaded = renderBar(
      providerSnapshot({ providerID: "acme", active: 8, queued: 4, max: 8, sessions: 3 }),
    )

    expect(overloaded).toContain(">8/8<")
    expect(overloaded).toContain(">+4<")
    expect(overloaded).toContain("request-concurrency-bar-queue")
    expect(overloaded).toContain("8 of 8 slots in use by 3 sessions · 4 waiting")
    expect(colorOfText(overloaded, "8/8")).toBe(loadColor(100))
    expect(colorOfText(overloaded, "+4")).toBe(loadColor(150))

    const full = renderBar(providerSnapshot({ providerID: "acme", active: 6, queued: 2, max: 8 }))

    expect(full).toContain(">6/8<")
    expect(full).toContain(">+2<")
    expect(colorOfText(full, "6/8")).toBe(loadColor(75))
    expect(colorOfText(full, "+2")).toBe(loadColor(100))
  })

  test("drops the queue badge from a provider item when nothing waits", () => {
    const html = renderBar(snapshot())

    expect(html).not.toContain("request-concurrency-bar-queue")
    expect(html).not.toContain("request-concurrency-bar-sep")
    expect(html).not.toContain("·")
  })

  test("reports an unavailable status in the bar", () => {
    const html = renderBar(null)

    expect(html).toContain("request-concurrency-bar")
    expect(html).toContain(STATUS_UNAVAILABLE)
  })

  test("hides the bar when no provider is configured", () => {
    const html = renderBar({ providers: [] })

    expect(html).not.toContain("request-concurrency-bar")
  })

  test("updates the rendered feed when a changed event delivers a new snapshot", async () => {
    let current = snapshot([transition(0, { kind: "acquired" })])
    const handlers = new Set<() => void | Promise<void>>()
    const client: StatusClient = {
      status: async () => current,
      summary: async () => ({ providers: [] }),
      events: {
        on: (_name, handler) => {
          handlers.add(handler)
          return () => {
            handlers.delete(handler)
          }
        },
      },
    }
    let latest: StatusSnapshot | null = null
    const unsubscribe = subscribeStatus(
      () => client,
      (next) => {
        latest = next
      },
      { coalesceWindowMs: 5 },
    )
    await tick()
    expect(statusBodyState(latest).transitions.map((row) => row.kind)).toEqual(["acquired"])
    expect(renderPanel(latest)).toContain(">acquired<")

    current = snapshot([transition(0, { kind: "acquired" }), transition(1, { kind: "queued" })])
    for (const handler of [...handlers]) await handler()
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(statusBodyState(latest).transitions.map((row) => row.kind)).toEqual(["queued", "acquired"])
    const html = renderPanel(latest)
    expect(html).toContain(">queued<")
    expect(html.indexOf(">queued<")).toBeLessThan(html.indexOf(">acquired<"))
    unsubscribe()
  })
})

describe("concurrency desktop surfaces", () => {
  test("exports no side-region panel", () => {
    const exported = guiModule as unknown as Record<string, unknown>

    expect("panel" in exported).toBe(false)
    expect(exported.panel).toBeUndefined()
  })

  test("contributes one window-bottom slot and one Style, and no Panel", () => {
    const added: Array<{ registry: unknown; item: unknown }> = []
    gui.setup!({
      add: (registry: unknown, item: unknown) => {
        added.push({ registry, item })
        return () => {}
      },
    } as never)

    expect(added.some((entry) => entry.registry === Panel)).toBe(false)
    const slots = added.filter((entry) => entry.registry === Slot)
    expect(slots).toHaveLength(1)
    expect(slots[0].item).toMatchObject({ at: "window.bottom" })
    expect(added.filter((entry) => entry.registry === Style)).toHaveLength(1)
  })

  test("publishes the prebuilt GUI bundle beside the server entry", () => {
    const pkg = JSON.parse(readFileSync(resolve(packageDir, "package.json"), "utf8")) as {
      exports: Record<string, string>
    }

    expect(pkg.exports["."]).toBe("./index.ts")
    expect(existsSync(resolve(packageDir, "index.ts"))).toBe(true)

    const guiExport = pkg.exports["./gui-experimental"]
    expect(typeof guiExport).toBe("string")
    const guiPath = resolve(packageDir, guiExport)
    expect(existsSync(guiPath)).toBe(true)

    const imported = importGuiBundle(guiPath)
    expect(imported.stderr).toBe("")
    expect(imported.exitCode).toBe(0)
    expect(JSON.parse(imported.stdout.trim())).toEqual({ setup: "function", panel: false })
  })

  /**
   * The desktop runs `dist/gui.cjs`, never the plugin's source, so a source
   * edit that skips `bun run build:gui` ships stale code that the load check
   * above cannot see. Rebuilding with the package's own `vite.config.ts` and
   * comparing bytes turns that drift into a failure here.
   */
  test(
    "rebuilds the GUI bundle from source and matches the committed bundle",
    async () => {
      const outDir = mkdtempSync(resolve(tmpdir(), "opencode-gui-build-"))
      try {
        await build({
          configFile: resolve(packageDir, "vite.config.ts"),
          root: packageDir,
          logLevel: "silent",
          // The package's `gui()` plugin names `dist/gui.cjs`. This post
          // `config` hook wins the merge and redirects the build into the
          // scratch directory, so the committed bundle is never rewritten.
          plugins: [
            {
              name: "redirect-gui-build-output",
              enforce: "post",
              config: () => ({ build: { outDir } }),
            },
          ],
        })

        const rebuilt = readFileSync(resolve(outDir, "gui.cjs"))
        const committed = readFileSync(resolve(packageDir, "dist/gui.cjs"))
        if (!rebuilt.equals(committed)) {
          const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
          throw new Error(
            "dist/gui.cjs does not match a fresh build of src/gui.tsx; run `bun run build:gui` and commit the result.\n" +
              `  rebuilt:   ${digest(rebuilt)}\n` +
              `  committed: ${digest(committed)}`,
          )
        }
      } finally {
        rmSync(outDir, { recursive: true, force: true })
      }
    },
    60_000,
  )
})

describe("the settings form's Subagents section", () => {
  function renderSection(hostAware: boolean): string {
    return renderToString(
      () => panelModule.SubagentsSection({ max: 8, hostAware, onChange: () => {} }) as never,
    )
  }

  test("renders a host-aware checkbox beside the max field", () => {
    const html = renderSection(false)

    expect(html).toContain(">Subagents<")
    expect(html).toContain(">Live child permits<")
    expect(html).toContain(">Host-aware ceiling<")
    expect(html).toContain('type="checkbox"')
    expect(html.indexOf(">Live child permits<")).toBeLessThan(html.indexOf(">Host-aware ceiling<"))
  })

  test("the checkbox's checked state follows the hostAware prop", () => {
    expect(renderSection(false)).not.toContain("checked")
    expect(renderSection(true)).toContain("checked")
  })

  test("the pure handler returns the edited subagents object for a toggled value", () => {
    expect(panelModule.editedSubagents({ max: 8, hostAware: false }, { hostAware: true })).toEqual({
      max: 8,
      hostAware: true,
    })
    expect(panelModule.editedSubagents({ max: 8, hostAware: true }, { max: 16 })).toEqual({
      max: 16,
      hostAware: true,
    })
  })

  test("ConfigForm composes the section with the hostAware edit path", () => {
    const source = readFileSync(resolve(packageDir, "src", "gui.tsx"), "utf8")

    expect(source).toContain("<SubagentsSection")
    expect(source).toContain('set(["subagents", "hostAware"]')
  })
})


describe("the settings form's Providers section", () => {
  /**
   * The snapshot the dialog holds after a save that adds a provider: the set is
   * pending a restart, so the form shows every provider the file carries.
   */
  function pendingSnapshot(): ConfigSnapshot {
    return {
      providers: { acme: 2, beta: 4 },
      providerSetEditable: true,
      tokens: {},
      scheduler: {
        contextCapacity: 0,
        contextCeiling: 0,
        reserveShare: 0.25,
        smallShare: 0.1,
        agingMs: 30_000,
        queueDeadlineMs: 0,
        auxiliaryLeaseMs: 330_000,
        breaker: { threshold: 3, cooldownMs: 60_000, mode: "fail" },
      },
      subagents: { max: 0, hostAware: false },
      adaptive: false,
    }
  }

  function renderProviders(
    snapshot: ConfigSnapshot = pendingSnapshot(),
    setEditable = snapshot.providerSetEditable,
  ): string {
    return renderToString(
      () =>
        panelModule.ProvidersSection({
          providers: snapshot.providers,
          onMaxChange: () => {},
          onRemove: () => {},
          onAdd: () => true,
          setEditable,
        }) as never,
    )
  }

  test("renders one row per provider, a remove control per row, and an add row", () => {
    const html = renderProviders()

    expect(html.match(/request-concurrency-provider-row/g)).toHaveLength(2)
    expect(html).toContain(">acme · max concurrent<")
    expect(html).toContain(">beta · max concurrent<")
    expect(html.match(/request-concurrency-provider-remove/g)).toHaveLength(2)
    expect(html).toContain("Remove acme")
    expect(html).toContain("Remove beta")
    expect(html).toContain("request-concurrency-provider-add")
    expect(html).toContain(">Add provider<")
    expect(html).toContain("New provider ID")
    expect(html).toContain("New provider maximum")
  })

  test("the pure helper appends only the maximum when adding a provider", () => {
    const next = panelModule.editedProviders(
      {
        providers: { acme: 2 },
        tokens: { acme: { capacity: 10, refillPerMinute: 5, safetyFactor: 1.1 } },
      },
      { kind: "add", providerID: "beta", max: 4 },
    )

    expect(next.providers).toEqual({ acme: 2, beta: 4 })
    expect(next.tokens).toEqual({ acme: { capacity: 10, refillPerMinute: 5, safetyFactor: 1.1 } })
    expect("beta" in next.tokens).toBe(false)
  })

  test("the pure helper drops a removed provider's maximum and token budget", () => {
    const next = panelModule.editedProviders(
      {
        providers: { acme: 2, beta: 4 },
        tokens: {
          acme: { capacity: 10, refillPerMinute: 5, safetyFactor: 1 },
          beta: { capacity: 20, refillPerMinute: 6, safetyFactor: 1 },
        },
      },
      { kind: "remove", providerID: "beta" },
    )

    expect(next.providers).toEqual({ acme: 2 })
    expect(next.tokens).toEqual({ acme: { capacity: 10, refillPerMinute: 5, safetyFactor: 1 } })
  })

  test("the pure helper refuses an empty or duplicate ID before a save", () => {
    const current = { providers: { acme: 2 }, tokens: {} }

    expect(() =>
      panelModule.editedProviders(current, { kind: "add", providerID: "   ", max: 1 }),
    ).toThrow(/provider ID/)
    expect(() =>
      panelModule.editedProviders(current, { kind: "add", providerID: "acme", max: 2 }),
    ).toThrow(/already configured/)
    expect(current).toEqual({ providers: { acme: 2 }, tokens: {} })
  })

  test("hides add and remove when the plugin options own the provider set", () => {
    const html = renderProviders(
      { ...pendingSnapshot(), providerSetEditable: false },
      false,
    )

    expect(html.match(/request-concurrency-provider-row/g)).toHaveLength(2)
    expect(html).toContain(">acme · max concurrent<")
    expect(html).toContain(">beta · max concurrent<")
    expect(html).not.toContain("request-concurrency-provider-remove")
    expect(html).not.toContain("Remove acme")
    expect(html).not.toContain("request-concurrency-provider-add")
    expect(html).not.toContain(">Add provider<")
    expect(html).toContain("The provider set comes from the plugin's options")
  })

  test("ConfigForm composes the section with the add and remove edit paths", () => {
    const source = readFileSync(resolve(packageDir, "src", "gui.tsx"), "utf8")

    expect(source).toContain("<ProvidersSection")
    expect(source).toContain('editProviders({ kind: "remove", providerID })')
    expect(source).toContain('editProviders({ kind: "add", providerID, max })')
    expect(source).toContain("setEditable={current().providerSetEditable}")
  })
})

describe("the save-disabled predicate", () => {
  test("stays disabled after a provider-set save and is enabled otherwise", () => {
    expect(panelModule.saveDisabled(null)).toBe(false)
    expect(panelModule.saveDisabled({ ok: true, errors: [], restartRequired: false })).toBe(false)
    expect(
      panelModule.saveDisabled({
        ok: false,
        errors: ["providers.acme must be a positive integer"],
        restartRequired: false,
      }),
    ).toBe(false)
    expect(panelModule.saveDisabled({ ok: true, errors: [], restartRequired: true })).toBe(true)
  })

  test("ConfigForm binds the Save button's disabled state to it", () => {
    const source = readFileSync(resolve(packageDir, "src", "gui.tsx"), "utf8")

    expect(source).toContain("saveDisabled(lastResult())")
  })
})

describe("adding a provider from the dialog", () => {
  test("the save reports a restart and the file keeps the pending set", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "rcq-provider-add-"))
    const filePath = resolve(dir, "request-concurrency-queue.json")
    const store = createStore(new Map([["acme", 8]]))
    try {
      const before = configSnapshot(store, undefined, {})
      const edited = panelModule.editedProviders(
        { providers: before.providers, tokens: before.tokens },
        { kind: "add", providerID: "beta", max: 2 },
      )

      const first = saveConfig(
        store,
        { ...before, providers: edited.providers, tokens: edited.tokens },
        filePath,
      )
      expect(first).toEqual({ ok: true, errors: [], restartRequired: true })

      // The dialog now reports the file's pending set, not the store's.
      const pending = configSnapshot(store, loadConfigFile(filePath), {})
      expect(pending.providers).toEqual({ acme: 8, beta: 2 })

      const second = saveConfig(store, pending, filePath)
      expect(second.ok).toBe(true)
      expect(JSON.parse(readFileSync(filePath, "utf8")).providers).toEqual({ acme: 8, beta: 2 })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("the provider controls' styles", () => {
  test("carry selectors for the row, the remove control, and the add row", () => {
    for (const selector of [
      ".request-concurrency-provider-row",
      ".request-concurrency-provider-remove",
      ".request-concurrency-provider-add",
      ".request-concurrency-provider-add-id",
      ".request-concurrency-provider-add-button",
    ]) {
      expect(CONFIG_STYLE).toContain(selector)
    }
  })
})

describe("the README's dialog paragraph", () => {
  test("names the add and remove controls the form renders", () => {
    const readme = readFileSync(resolve(packageDir, "README.md"), "utf8")
    const html = renderToString(
      () =>
        panelModule.ProvidersSection({
          providers: { acme: 2 },
          onMaxChange: () => {},
          onRemove: () => {},
          onAdd: () => true,
        }) as never,
    )

    expect(readme).toContain("**Remove** control")
    expect(readme).toContain("add row takes a provider ID and a maximum")
    expect(html).toContain(">Add provider<")
    expect(html).toContain("Remove")
  })
})

describe("the README's options and surface claims", () => {
  const readme = () => readFileSync(resolve(packageDir, "README.md"), "utf8")
  const flatten = (text: string): string => text.replace(/\s+/g, " ")

  /** The Options table's rows, keyed by option name, with their raw cells. */
  function optionRows(text: string): Map<string, string[]> {
    const rows = new Map<string, string[]>()
    for (const line of text.split("\n")) {
      if (!line.startsWith("| `")) continue
      const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim())
      rows.set(cells[0].replace(/`/g, ""), cells)
    }
    return rows
  }

  test("gives every plugin option a row with a type, a default, and a meaning", () => {
    const rows = optionRows(readme())
    const options = [
      "providers",
      "maxConcurrency",
      "tokens",
      "scheduler",
      "subagents",
      "adaptive",
      "reloadGraceMs",
      "log",
    ]
    for (const name of options) {
      const cells = rows.get(name)
      // Option | Type | Default | Meaning
      expect(cells).toHaveLength(4)
      expect(cells?.[1]).not.toBe("")
      expect(cells?.[2]).not.toBe("")
      expect(cells?.[3]).not.toBe("")
    }
  })

  test("the precedence tier names the options without restating their details", () => {
    const text = flatten(readme())
    for (const name of [
      "providers",
      "maxConcurrency",
      "tokens",
      "scheduler",
      "subagents",
      "adaptive",
      "reloadGraceMs",
      "log",
    ]) {
      expect(text).toContain(`options.${name}`)
    }
  })

  test("describes the provider ID, the effective maximum, and the adaptive 429 rule", () => {
    const text = flatten(readme())
    expect(text).toContain("shows each provider's ID beside its count")
    expect(text).not.toContain("keeps one count per provider; the names are dialog-only")
    expect(text).toContain("The maximum the row shows is the effective one")
    expect(text).not.toContain("in-flight count, configured maximum, and")
    expect(text).toContain("narrows the width only when `adaptive` is enabled")
    expect(text).not.toContain("narrows the width instead")
  })

  test("the Configuration section documents the file-level maxConcurrency", () => {
    const text = flatten(readme())
    expect(text).toContain("`maxConcurrency` is the shared maximum for the list form of `providers`")
  })
})

describe("the fan-out ceiling's shipped unit", () => {
  const flatten = (text: string): string => text.replace(/\s+/g, " ")

  test("the Config help, both README sentences, and the JSDoc state the ceiling in live permits", () => {
    const gui = flatten(readFileSync(resolve(packageDir, "src/gui.tsx"), "utf8"))
    expect(gui).toContain("A guard on how many live child-session permits exist at once")
    expect(gui).not.toContain("A guard on how many child sessions exist at once")
    // The host-aware help states the ceiling's unit too, so it must not read as
    // a count of child sessions either.
    expect(gui).not.toContain("runs fewer child sessions than the maximum")

    const readme = flatten(readFileSync(resolve(packageDir, "README.md"), "utf8"))
    expect(readme).toContain("guards how many live child-session permits exist at once")
    expect(readme).toContain("`max` is a guard on live child-session permits")
    expect(readme).not.toContain("guards how many child sessions exist at once")
    expect(readme).not.toContain("`max` is a guard on live child sessions")

    const subagents = flatten(readFileSync(resolve(packageDir, "src/subagents.ts"), "utf8"))
    expect(subagents).toContain("Hard ceiling: the most live child-session permits allowed at once.")
    expect(subagents).toContain("The capacity the host allows for live permits.")
    expect(subagents).toContain("Permits held by live child sessions, including launches not yet bound.")

    const index = flatten(readFileSync(resolve(packageDir, "src/index.ts"), "utf8"))
    expect(index).toContain("Hard ceiling on live child-session permits.")
    expect(index).not.toContain("Hard ceiling on live child sessions.")
  })

  test("the wiki page states the permit ceiling and the log names it on the page's date", () => {
    const wikiPath = resolve(packageDir, "../../../wiki/concepts/request-concurrency-queue.md")
    const wiki = flatten(readFileSync(wikiPath, "utf8"))
    expect(wiki).toContain("caps how many live child-session permits exist at once")
    expect(wiki).toContain("lowering that permit ceiling from the host's load average")
    expect(wiki).not.toContain("caps how many child sessions run at once")

    // The page's update date is the implementation date, and the log carries an
    // entry for this change under that same date.
    const updated = readFileSync(wikiPath, "utf8").match(/^updated: (\d{4}-\d{2}-\d{2})$/m)?.[1]
    expect(updated && updated >= "2026-12-07").toBe(true)

    const log = readFileSync(resolve(packageDir, "../../../wiki/log.md"), "utf8")
    const entry = log
      .split(/^## /m)
      .slice(1)
      .find(
        (section) =>
          section.startsWith(`[${updated} `) &&
          section.includes("request-concurrency-queue.md") &&
          section.includes("live permits"),
      )
    expect(entry).toBeDefined()
  })

  test("the wiki page drops the falsified permit and eviction sentences", () => {
    const wikiPath = resolve(packageDir, "../../../wiki/concepts/request-concurrency-queue.md")
    const wiki = flatten(readFileSync(wikiPath, "utf8"))
    expect(wiki).not.toContain("The gate counts permits rather than child sessions")
    expect(wiki).not.toContain(
      "a session whose entry was evicted holds its permit until its next idle event",
    )
    expect(wiki).toContain("One permit is held per live child session")
    expect(wiki).toContain("`live` child sessions holding a permit")
    expect(wiki).toContain("`active` live children calling the model")
    expect(wiki).toContain("`permits` live permits")
    expect(wiki).toContain("no longer holds")
  })
})

describe("the activity feed's shipped description", () => {
  const flatten = (text: string): string => text.replace(/\s+/g, " ")

  test("the README describes the new row, the reason labels, and the taller window", () => {
    const readme = flatten(readFileSync(resolve(packageDir, "README.md"), "utf8"))

    expect(readme).toContain("time, kind, provider, agent, queue reason, session, and counts")
    for (const label of ["slots full", "context cap", "token budget", "breaker open", "draining"]) {
      expect(readme).toContain(label)
    }
    expect(readme).toContain("three times taller")
    expect(readme).toContain("most recent 100 transitions")
    expect(readme).toContain("`reason`, the gate that held the request")
    expect(readme).toContain("title and project directory")
    expect(readme).toContain("records identifiers, counts, and the queue gate")

    expect(readme).not.toContain("it renders the newest 20 and scrolls")
    expect(readme).not.toContain("timestamp, kind, provider, session, and counts")
    expect(readme).not.toContain("most recent 50 transitions")
    expect(readme).not.toContain("title and `agent · project`")
    expect(readme).not.toContain("records identifiers and counts only")
  })

  test("the wiki page matches the code and names the windows by constant", () => {
    const wiki = flatten(
      readFileSync(resolve(packageDir, "../../../wiki/concepts/request-concurrency-queue.md"), "utf8"),
    )

    expect(wiki).toContain("time, kind, provider, agent, queue reason, session, and counts")
    expect(wiki).toContain("`TRANSITION_LIMIT`")
    expect(wiki).toContain("`PANEL_TRANSITION_LIMIT`")
    expect(wiki).toContain("title and project directory")
    expect(wiki).toContain("`reason`, the recorded queue gate")
    for (const label of ["slots full", "context cap", "token budget", "breaker open", "draining"]) {
      expect(wiki).toContain(label)
    }

    expect(wiki).not.toContain("agent · project")
    expect(wiki).not.toContain("their timestamp, kind, provider, session, and counts")
    expect(wiki).not.toContain("records identifiers and counts only")
  })

  test("the wiki log carries a page-named entry dated the page's updated date", () => {
    const wiki = readFileSync(
      resolve(packageDir, "../../../wiki/concepts/request-concurrency-queue.md"),
      "utf8",
    )
    const updated = wiki.match(/^updated: (\d{4}-\d{2}-\d{2})$/m)?.[1]
    expect(updated).toBeDefined()

    const log = readFileSync(resolve(packageDir, "../../../wiki/log.md"), "utf8")
    const entry = log
      .split(/^## /m)
      .slice(1)
      .find((section) => section.startsWith(`[${updated} `) && section.includes("request-concurrency-queue.md"))
    expect(entry).toBeDefined()
  })
})

describe("the bar's summary split", () => {
  test("barStateFrom carries rows and the subagent line but no transitions", () => {
    const summary: Summary = { providers: providerSnapshot({ providerID: "acme", active: 1, max: 2 }).providers }

    const state = barStateFrom(summary)

    expect(state.unavailable).toBe(false)
    expect(state.rows.map((row) => row.providerID)).toEqual(["acme"])
    expect(state).not.toHaveProperty("transitions")
  })

  test("barStateFrom reports the outage for a null summary", () => {
    const state = barStateFrom(null)

    expect(state.unavailable).toBe(true)
    expect(state.rows).toEqual([])
  })

  test("seedSnapshot carries the bar's counts and an empty feed", () => {
    const summary: Summary = {
      providers: providerSnapshot({ providerID: "acme", active: 1, max: 2, sessions: 1 }).providers,
    }

    const seeded = seedSnapshot(summary)
    expect(seeded?.transitions).toEqual([])
    expect(seeded?.providers).toEqual(summary.providers)
    const state = statusBodyState(seeded)
    expect(state.unavailable).toBe(false)
    expect(state.rows.map((row) => row.providerID)).toEqual(["acme"])

    expect(seedSnapshot(null)).toBeNull()
    expect(statusBodyState(seedSnapshot(null)).unavailable).toBe(true)
  })

  test("startSubscription reads the summary for the bar and the snapshot for the dialog", async () => {
    const calls: string[] = []
    const client: StatusClient = {
      status: async () => {
        calls.push("status")
        return snapshot()
      },
      summary: async () => {
        calls.push("summary")
        return { providers: [] }
      },
      events: { on: () => () => {} },
    }

    const barUnsubscribe = startSubscription("bar", true, client, () => {})
    await tick()
    expect(calls).toEqual(["summary"])
    expect(barUnsubscribe).not.toBeNull()
    barUnsubscribe?.()

    const closed = startSubscription("dialog", false, client, () => {})
    expect(closed).toBeNull()
    await tick()
    expect(calls).toEqual(["summary"])

    const dialogUnsubscribe = startSubscription("dialog", true, client, () => {})
    await tick()
    expect(calls).toEqual(["summary", "status"])
    expect(dialogUnsubscribe).not.toBeNull()
    dialogUnsubscribe?.()
  })

  test("the components wire the split in the source", () => {
    const source = readFileSync(resolve(packageDir, "src/gui.tsx"), "utf8")

    expect(source).toContain('startSubscription("bar"')
    expect(source).toContain('startSubscription("dialog"')
    expect(source).toContain("seedSnapshot(props.summary())")
    expect(source).toContain("statusClient={statusClient()}")
  })
})

describe("the status split's shipped description", () => {
  const flatten = (text: string): string => text.replace(/\s+/g, " ")

  test("the README describes the summary, the dialog snapshot, and the coalescing window", () => {
    const readme = flatten(readFileSync(resolve(packageDir, "README.md"), "utf8"))

    expect(readme).toContain("reads the compact `summary`")
    expect(readme).toContain("opens its own full `status` subscription")
    expect(readme).toContain("at most once per coalescing window")
    expect(readme).toContain("one record per session the dialog renders")

    expect(readme).not.toContain("refetches on every")
    expect(readme).not.toContain("every session holding a slot")
    expect(readme).not.toContain("every session in the recent-transition feed")
  })

  test("the wiki page matches the split and the bounded lookup", () => {
    const wiki = flatten(
      readFileSync(resolve(packageDir, "../../../wiki/concepts/request-concurrency-queue.md"), "utf8"),
    )

    expect(wiki).toContain("reads the compact `summary`")
    expect(wiki).toContain("full `status` subscription")
    expect(wiki).toContain("coalescing window")
    expect(wiki).toContain("newest `PANEL_TRANSITION_LIMIT`")

    expect(wiki).not.toContain("refetches on every")
    expect(wiki).not.toContain("every session holding a slot")
    expect(wiki).not.toContain("every session in the recent-transition feed")

    const updated = readFileSync(
      resolve(packageDir, "../../../wiki/concepts/request-concurrency-queue.md"),
      "utf8",
    ).match(/^updated: (\d{4}-\d{2}-\d{2})$/m)?.[1]
    expect(updated && updated > "2026-11-23").toBe(true)
  })

  test("the wiki log carries this task's page-and-date entry", () => {
    const log = readFileSync(resolve(packageDir, "../../../wiki/log.md"), "utf8")
    const updated = readFileSync(
      resolve(packageDir, "../../../wiki/concepts/request-concurrency-queue.md"),
      "utf8",
    ).match(/^updated: (\d{4}-\d{2}-\d{2})$/m)?.[1]

    const entries = log.split(/^## /m).slice(1)
    // The status-split change keeps the entry it shipped under, independent of
    // later updates to the page's `updated` date.
    const split = entries.find(
      (section) =>
        section.includes("request-concurrency-queue.md") &&
        section.includes("Split the concurrency bar's summary"),
    )
    expect(split).toBeDefined()

    // The page's current update is itself logged on its own date.
    const current = entries.find(
      (section) =>
        section.startsWith(`[${updated} `) && section.includes("request-concurrency-queue.md"),
    )
    expect(current).toBeDefined()
  })
})

describe("the removed status behaviour in doc comments", () => {
  test("no source doc comment still describes it", () => {
    const text = ["src/rpc.ts", "src/sessions.ts", "src/status.ts", "src/index.ts", "src/gui.tsx"]
      .map((file) => readFileSync(resolve(packageDir, file), "utf8"))
      .join("\n")
      .toLowerCase()

    for (const phrase of [
      "display metadata for every session in",
      "the ones holding a slot",
      "the sessions holding a slot",
      "refetches on every",
      "reads the process-wide snapshot",
      "left the in-flight set",
    ]) {
      expect(text).not.toContain(phrase)
    }
  })
})

describe("the settings form's messages and load fallback", () => {
  const source = (): string => readFileSync(resolve(packageDir, "src", "gui.tsx"), "utf8")
  const form = (): string => between(source(), "export function ConfigForm", "export function StatusBarBody")

  test("clearedMessages empties both transient messages", () => {
    expect(
      panelModule.clearedMessages({
        providerError: 'Provider "acme" is already configured.',
        notice: "Saved.",
      }),
    ).toEqual({ providerError: "", notice: "" })
  })

  test("set and save clear both messages through clearedMessages", () => {
    const text = form()
    const setBody = between(text, "const set =", "const retry =")
    const saveBody = between(text, "const save = async", "return (")

    expect(setBody).toContain("clearedMessages(")
    expect(setBody).toContain("setProviderError(")
    expect(saveBody).toContain("clearedMessages(")
    expect(saveBody).toContain("setProviderError(")
  })

  test("the load fallback offers a Retry that clears the errors and re-runs the load", () => {
    const text = form()
    const fallback = between(text, "when={form()}", "{(current) => (")

    expect(fallback).toContain("Retry")
    expect(fallback).toContain('class="request-concurrency-retry"')
    expect(fallback).toContain("on:click={retry}")
    expect(fallback).toContain("!loading()")

    const retryBody = between(text, "const retry =", "const editProviders")
    expect(retryBody).toContain("setErrors([])")
    expect(retryBody).toContain("setLoading(true)")
    expect(retryBody).toContain("setReload(")
    expect(retryBody.indexOf("setErrors([])")).toBeLessThan(retryBody.indexOf("setLoading(true)"))
    expect(retryBody.indexOf("setLoading(true)")).toBeLessThan(retryBody.indexOf("setReload("))

    // The load effect reads the counter in its body, so a bump re-runs the load.
    expect(between(text, "createEffect(() => {", "const set =")).toContain("reload()")
  })
})

describe("the dialog's tab panels", () => {
  const dialog = (): string =>
    between(
      readFileSync(resolve(packageDir, "src", "gui.tsx"), "utf8"),
      "function StatusDialog",
      "export function StatusBar(",
    )

  test("keeps both panels mounted and hides the inactive one with a display style", () => {
    const text = dialog()

    // Neither panel sits inside a tab gate, so switching tabs cannot unmount
    // and remount the form that holds the unsaved edits.
    expect(text).not.toContain("<Show when={tab()")
    expect(text).not.toContain("hidden=")
    expect(text).toContain('<div style={{ display: tab() === "queue" ? "block" : "none" }}>')
    expect(text).toContain('<div style={{ display: tab() === "config" ? "block" : "none" }}>')
    expect(text.match(/display: tab\(\)/g)).toHaveLength(2)
    expect(text).toContain("<StatusBody snapshot={snapshot()} />")
    expect(text).toContain("<ConfigForm client={client()} />")
  })
})

describe("the panel style's class coverage", () => {
  test("every class gui.tsx renders has a matching selector", () => {
    const source = readFileSync(resolve(packageDir, "src", "gui.tsx"), "utf8")
    const style = PANEL_STYLE + CONFIG_STYLE
    const classes = new Set<string>()
    for (const match of source.matchAll(/request-concurrency-[a-z0-9-]+/g)) classes.add(match[0])
    for (const kind of ["acquired", "queued", "released", "dequeued"]) classes.add(`is-${kind}`)
    classes.add("is-active")

    const missing = [...classes].filter((name) => !style.includes(`.${name}`))
    expect(missing).toEqual([])
  })

  test("the provider-ID input keeps its left alignment over the shared input rule", () => {
    expect(CONFIG_STYLE).toMatch(
      /\.request-concurrency-input\.request-concurrency-provider-add-id \{\s*text-align: left;/,
    )
    // Only the compound rule remains, so the shared right-aligned rule below
    // cannot win on the ID field.
    expect(CONFIG_STYLE).not.toMatch(/(^|\n)\.request-concurrency-provider-add-id \{/)
    expect(CONFIG_STYLE).toMatch(/\.request-concurrency-input \{[^}]*text-align: right;/)
  })
})
