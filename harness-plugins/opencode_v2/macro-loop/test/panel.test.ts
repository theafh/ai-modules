import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Panel, Slot, Style } from "@opencode/plugin/gui"
import { renderToString } from "solid-js/web"
import { build, createServer, type ViteDevServer } from "vite"
import gui from "../src/gui.tsx"
import { PANEL_STYLE } from "../src/panel-style.js"
import type { RegistryEntry, RegistryReport, RegistryReportEntry } from "../src/registry.js"
import {
  STATUS_UNAVAILABLE,
  flyoutRows,
  type StatsClient,
  type StatusFlyoutRow,
  type Summary,
} from "../src/summary.js"

const NOW = 1_700_000_000_000
const MINUTE = 60_000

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
  StatusBarBody: (props: { summary: Summary | null; onOpen: () => void }) => unknown
  StatusFlyoutBody: (props: { rows: StatusFlyoutRow[] }) => unknown
  startPolling: <T>(
    read: () => Promise<T>,
    deliver: (value: T | null) => void,
    intervalMs?: number,
  ) => () => void
}

beforeAll(async () => {
  viteCacheDir = mkdtempSync(resolve(tmpdir(), "macro-loop-gui-ssr-"))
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

function renderBar(summary: Summary | null): string {
  return renderToString(() => panelModule.StatusBarBody({ summary, onOpen: () => {} }) as never)
}

function renderFlyout(rows: StatusFlyoutRow[]): string {
  return renderToString(() => panelModule.StatusFlyoutBody({ rows }) as never)
}

/** The markup of one flyout row, located by the run id it renders. */
function rowHtml(html: string, runId: string): string {
  const start = html.indexOf(runId)
  expect(start).toBeGreaterThan(-1)
  const open = html.lastIndexOf('<div class="macro-loop-flyout-row"', start)
  const close = html.indexOf("</div>", start)
  return html.slice(open, close)
}

/** A complete registry entry, so a test controls liveness directly. */
function entry(over: Partial<RegistryEntry> & { runId: string }): RegistryEntry {
  const { runId, ...rest } = over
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
    heartbeatAt: new Date(NOW).toISOString(),
    pid: null,
    originSessionID: null,
    active: true,
    stepIndex: 0,
    totalSteps: 2,
    currentStep: null,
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
  return {
    now: NOW,
    mode: "overview",
    total: entries.length,
    active: entries.length,
    stalled: 0,
    entries,
  }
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

/**
 * The DOM harness is a child Bun process: the test runner's JSX transform is
 * not Solid's, and a click needs Solid's client build, which the app's
 * `browser` and `import` conditions select for both the committed GUI bundle
 * and `solid-js/web`. The child registers happy-dom itself before it imports
 * the build, so no suite preload is involved.
 */
function runDomHarness(env: Record<string, string> = {}): {
  exitCode: number
  stdout: string
  stderr: string
} {
  const result = Bun.spawnSync({
    cmd: [
      process.execPath,
      "--conditions=browser",
      "--conditions=import",
      resolve(packageDir, "test", "dom-harness.ts"),
    ],
    cwd: packageDir,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  })
  return {
    exitCode: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }
}

/** The DOM harness runs once; its observations serve every assertion on them. */
let domRun: Record<string, unknown> | null = null

function domObservations(): Record<string, unknown> {
  if (domRun === null) {
    const run = runDomHarness()
    expect(run.stderr).toBe("")
    expect(run.exitCode).toBe(0)
    domRun = JSON.parse(run.stdout.trim()) as Record<string, unknown>
  }
  return domRun
}

describe("the macro-loop desktop surfaces", () => {
  test("exports no side-region panel", () => {
    const exported = gui as unknown as Record<string, unknown>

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

    expect(added.some((item) => item.registry === Panel)).toBe(false)
    const slots = added.filter((item) => item.registry === Slot)
    expect(slots).toHaveLength(1)
    expect(slots[0].item).toMatchObject({ at: "window.bottom" })
    expect(added.filter((item) => item.registry === Style)).toHaveLength(1)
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
   * The desktop runs `dist/gui.cjs`, never the plugin's source, so a source edit
   * that skips `bun run build:gui` ships stale code the load check cannot see.
   * Rebuilding with the package's own `vite.config.ts` and comparing bytes turns
   * that drift into a failure here.
   */
  test(
    "rebuilds the GUI bundle from source and matches the committed bundle",
    async () => {
      const outDir = mkdtempSync(resolve(tmpdir(), "macro-loop-gui-build-"))
      try {
        await build({
          configFile: resolve(packageDir, "vite.config.ts"),
          root: packageDir,
          logLevel: "silent",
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

describe("the window-bottom bar", () => {
  test("renders a labelled open control", () => {
    const html = renderBar({ health: "green", running: 1, stalled: 0, text: "1 running · 0 stalled" })

    expect(html).toContain("macro-loop-bar")
    expect(html).toContain("Open macro loop details")
    expect(html).toContain(">Macro loop<")
  })

  test("carries a live summary's count line and green health", () => {
    const html = renderBar({ health: "green", running: 1, stalled: 0, text: "1 running · 0 stalled" })

    expect(html).toContain("1 running · 0 stalled")
    expect(html).toContain('data-health="green"')
  })

  test("carries a stalled summary's count line and amber health", () => {
    const html = renderBar({ health: "amber", running: 0, stalled: 1, text: "0 running · 1 stalled" })

    expect(html).toContain("0 running · 1 stalled")
    expect(html).toContain('data-health="amber"')
  })

  test("reports an unavailable status in red after a failed fetch", () => {
    const html = renderBar(null)

    expect(html).toContain(STATUS_UNAVAILABLE)
    expect(html).toContain('data-health="red"')
  })

  test("delivers a real click on the open control to StatusBarBody's onOpen", () => {
    const seen = domObservations()

    expect(seen.openControlLabel).toBe("Open macro loop details")
    expect(seen.openClicks).toBe(1)
  })

  test("opens the flyout dialog from the bar and closes it with the dialog's close button", () => {
    const seen = domObservations()

    expect(seen.dialogTitle).toBe("Macro loop")
    expect(seen.flyoutRows).toBe(1)
    expect(seen.flyoutStats).toBe("implement count 1 p50 0.5 p95 0.5 max 0.5 lost 0")
    expect(seen.dialogClosed).toBe(true)
  })

  /**
   * The harness renders from Solid's client build, which needs the DOM the
   * child registers for itself. Removing that registration must fail rather
   * than fall back to a server render that cannot carry the click.
   */
  test("renders the DOM only with the child's happy-dom registration", () => {
    const run = runDomHarness({ MACRO_LOOP_SKIP_DOM_REGISTRATION: "1" })

    expect(run.exitCode).not.toBe(0)
    expect(run.stderr).toContain("document is not defined")
  })
})

describe("the flyout body", () => {
  const rows: StatusFlyoutRow[] = [
    {
      runId: "run-stalled",
      repo: "/repo/stalled",
      liveness: "stalled",
      position: "2/3",
      heartbeatAge: "5m 0s",
      stats: "implement count 2 p50 1.0 p95 2.0 max 2.0 lost 0",
      hint: "no live owner; run 'macro resume run-stalled --repo /repo/stalled' to adopt",
    },
    {
      runId: "run-live",
      repo: "/repo/live",
      liveness: "live",
      position: "1/2",
      heartbeatAge: "10s",
      stats: "implement count 1 p50 0.5 p95 0.5 max 0.5 lost 0",
      hint: null,
    },
  ]

  test("renders each row's own run id, repository, liveness, position, heartbeat, and statistics", () => {
    const html = renderFlyout(rows)

    for (const row of rows) {
      const segment = rowHtml(html, row.runId)
      expect(segment).toContain(row.repo)
      expect(segment).toContain(`>${row.liveness}<`)
      expect(segment).toContain(`>${row.position}<`)
      expect(segment).toContain(`>${row.heartbeatAge}<`)
      expect(segment).toContain(`>${row.stats}<`)
    }
  })

  test("renders the stalled row's hint and leaves the live row's hint slot empty", () => {
    const html = renderFlyout(rows)

    const stalled = rowHtml(html, "run-stalled")
    expect(stalled).toContain("no live owner")
    expect(stalled).toContain("macro-loop-flyout-hint")

    const live = rowHtml(html, "run-live")
    expect(live).toContain('<span class="macro-loop-flyout-hint"></span>')
    expect(live).not.toContain("no live owner")
  })

  test("gives every truncatable cell a title carrying its full untruncated text", () => {
    const html = renderFlyout(rows)

    for (const row of rows) {
      const segment = rowHtml(html, row.runId)
      expect(segment).toContain(`<span class="macro-loop-flyout-run" title="${row.runId}">`)
      expect(segment).toContain(`<span class="macro-loop-flyout-repo" title="${row.repo}">`)
      expect(segment).toContain(
        `<span class="macro-loop-flyout-liveness" title="${row.liveness}">`,
      )
      expect(segment).toContain(`<span class="macro-loop-flyout-position" title="${row.position}">`)
      expect(segment).toContain(
        `<span class="macro-loop-flyout-heartbeat" title="${row.heartbeatAge}">`,
      )
      expect(segment).toContain(`<span class="macro-loop-flyout-stats" title="${row.stats}">`)
    }

    // The hint's title is emitted only for a non-null hint, so the live row's
    // empty slot stays attribute-free.
    expect(rowHtml(html, "run-stalled")).toContain(`title="${rows[0].hint}"`)
    const live = rowHtml(html, "run-live")
    expect(live).toContain('<span class="macro-loop-flyout-hint"></span>')
    expect(live).not.toContain('macro-loop-flyout-hint" title=')
  })
})

describe("the flyout's surface", () => {
  test("opens the host's largest dialog size", () => {
    const seen = domObservations()

    expect(seen.dialogSize).toBe("x-large")
  })

  test("sizes the wide fields in fr and gives the numeric tracks no fixed em width", () => {
    const rule = PANEL_STYLE.match(/grid-template-columns:\s*([^;]+);/)
    expect(rule).not.toBeNull()
    const columns = rule?.[1] ?? ""
    const tracks = columns.match(/minmax\([^)]*\)/g) ?? []

    expect(tracks).toHaveLength(7)
    // Run, repository, statistics, and hint take the free space.
    for (const index of [0, 1, 5, 6]) expect(tracks[index]).toContain("fr")
    // Liveness, position, and heartbeat no longer reserve fixed `em` widths.
    for (const index of [2, 3, 4]) {
      expect(tracks[index]).toContain("fr")
      expect(tracks[index]).not.toContain("em")
    }
    expect(columns).not.toMatch(/\d+(\.\d+)?em/)
  })
})

describe("flyoutRows", () => {
  test("fetches each run's own statistics with that entry's run and repo", async () => {
    const calls: Array<{ run: string; repo?: string }> = []
    const client: StatsClient = {
      stats: async (input) => {
        calls.push(input)
        if (input.run === "run-other") return { error: "run not found in /other" }
        return { text: "implement count 1 p50 0.5 p95 0.5 max 0.5 lost 0", summary: "2 verbs · implement count 1 p50 1" }
      },
    }
    const fixed = report([
      reportEntry({ runId: "run-default", repo: "/repo" }),
      reportEntry({ runId: "run-other", repo: "/other" }),
    ])

    const rows = await flyoutRows(client, fixed, { "run-default": null, "run-other": null })

    expect(calls).toEqual([
      { run: "run-default", repo: "/repo" },
      { run: "run-other", repo: "/other" },
    ])
    expect(rows.map((row) => row.stats)).toEqual([
      "2 verbs · implement count 1 p50 1",
      "—",
    ])
  })

  test("renders the neutral placeholder for a run whose stats read fails", async () => {
    const client: StatsClient = {
      stats: async (input) =>
        input.run === "run-other"
          ? { error: "no run matches 'run-other' in /other; macro_registry lists runs across every repository" }
          : { text: "implement count 1 p50 0.5", summary: "1 verbs · implement count 1 p50 1" },
    }
    const fixed = report([
      reportEntry({ runId: "run-default", repo: "/repo" }),
      reportEntry({ runId: "run-other", repo: "/other" }),
    ])

    const rows = await flyoutRows(client, fixed, {})
    const html = renderFlyout(rows)

    const other = rowHtml(html, "run-other")
    expect(other).toContain("macro-loop-flyout-stats")
    expect(other).toContain(">—<")
    expect(other).not.toContain("no run matches")
    expect(rowHtml(html, "run-default")).not.toContain("—")
  })

  test("carries each run's hint from the runs payload and a null for a live run", async () => {
    const client: StatsClient = { stats: async () => ({ text: "stats", summary: "stats" }) }
    const fixed = report([
      reportEntry({
        runId: "run-stalled",
        repo: "/repo/stalled",
        liveness: "stalled",
        heartbeatAt: new Date(NOW - 3 * MINUTE).toISOString(),
      }),
      reportEntry({ runId: "run-live", repo: "/repo/live" }),
    ])

    const rows = await flyoutRows(client, fixed, {
      "run-stalled": "no live owner; run 'macro resume run-stalled' to adopt",
      "run-live": null,
    })

    expect(rows.find((row) => row.runId === "run-stalled")?.hint).toContain("no live owner")
    expect(rows.find((row) => row.runId === "run-live")?.hint).toBeNull()
  })
})

/** Resolves once `check` holds, re-reading it on a short real-timer pause. */
function waitFor(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (check()) {
        resolve()
        return
      }
      if (Date.now() > deadline) {
        reject(new Error("timed out waiting for the poll"))
        return
      }
      setTimeout(tick, 1)
    }
    tick()
  })
}

describe("startPolling", () => {
  /**
   * The newest request wins. Two polls are in flight and the older one settles
   * last, so a guard on `request === latest` is the only thing that keeps the
   * stale summary from overwriting the fresh one.
   */
  test("delivers only the newest result when an earlier request settles last", async () => {
    const pending: Array<(value: string) => void> = []
    const delivered: Array<string | null> = []
    const stop = panelModule.startPolling(
      () =>
        new Promise<string>((resolve) => {
          pending.push(resolve)
        }),
      (value) => delivered.push(value),
      50,
    )
    try {
      await waitFor(() => pending.length >= 2)
      const [older, newer] = pending
      newer("newer")
      await waitFor(() => delivered.length === 1)
      older("older")
      await new Promise((resolve) => setTimeout(resolve, 10))

      expect(delivered).toEqual(["newer"])
    } finally {
      stop()
    }
  })

  test("delivers a rejected fetch as null", async () => {
    const pending: Array<{ reject: (error: unknown) => void }> = []
    const delivered: Array<string | null> = []
    const stop = panelModule.startPolling(
      () =>
        new Promise<string>((_resolve, reject) => {
          pending.push({ reject })
        }),
      (value) => delivered.push(value),
      60_000,
    )
    try {
      await waitFor(() => pending.length === 1)
      pending[0].reject(new Error("registry unreachable"))
      await waitFor(() => delivered.length === 1)

      expect(delivered).toEqual([null])
    } finally {
      stop()
    }
  })

  test("stops delivering and clears the interval when the returned function runs", async () => {
    let reads = 0
    const delivered: number[] = []
    const stop = panelModule.startPolling(
      async () => ++reads,
      (value) => {
        if (value !== null) delivered.push(value)
      },
      10,
    )
    await waitFor(() => delivered.length >= 2)
    stop()
    const deliveredAtStop = delivered.length
    const readsAtStop = reads

    await new Promise((resolve) => setTimeout(resolve, 60))

    expect(delivered.length).toBe(deliveredAtStop)
    expect(reads).toBe(readsAtStop)
  })
})
