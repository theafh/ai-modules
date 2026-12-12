/**
 * The DOM wiring probe behind `test/panel.test.ts`'s click-to-dialog checks.
 *
 * The test runner's own JSX transform is not Solid's, and `renderToString`
 * serialises no event handler, so a click can only be observed against Solid's
 * client build. This script is therefore a child Bun process started with
 * `--conditions=browser --conditions=import`: both the committed GUI bundle
 * (`dist/gui.cjs`, built by the package's `vite.config.ts`) and `solid-js/web`
 * resolve to their client builds there, and a real DOM comes from happy-dom.
 *
 * The registration runs here, in the child, before the build is imported. No
 * `bunfig.toml` preload reaches this process, and a run with the registration
 * removed fails with `document is not defined` instead of rendering — the check
 * that proves the registration is load-bearing.
 *
 * It prints one JSON object with what the DOM showed and exits non-zero on any
 * failed step, so the test asserts the observations rather than a mock.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { Context } from "@opencode/plugin/gui"
import type { RegistryEntry, RegistryReport } from "../src/registry.js"
import type { Summary } from "../src/summary.js"

if (process.env.MACRO_LOOP_SKIP_DOM_REGISTRATION !== "1") {
  GlobalRegistrator.register()
}

const { createComponent } = await import("solid-js")
const { insert } = await import("solid-js/web")
const { PluginContext } = await import(
  new URL("../../node_modules/@opencode/plugin/dist/gui/internal.js", import.meta.url).href
)
const gui = (await import(new URL("../dist/gui.cjs", import.meta.url).href)) as {
  StatusBar: () => unknown
  StatusBarBody: (props: { summary: Summary | null; onOpen: () => void }) => unknown
}

const SUMMARY: Summary = { health: "green", running: 1, stalled: 0, text: "1 running · 0 stalled" }
const STATS_TEXT = "implement count 1 p50 0.5 p95 0.5 max 0.5 lost 0"

const reportEntry: RegistryEntry & { liveness: "live" } = {
  version: 1,
  runId: "run-dom",
  status: "running",
  repo: "/repo/dom",
  repoRoot: "/repo/dom",
  worktree: false,
  runDir: "/repo/dom/.macro-loop/run-dom",
  specPath: "/repo/dom/run.macro",
  specName: "run",
  agent: "build",
  startedAt: new Date(1_700_000_000_000).toISOString(),
  heartbeatAt: new Date(1_700_000_000_000).toISOString(),
  pid: null,
  originSessionID: null,
  active: true,
  stepIndex: 0,
  totalSteps: 1,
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
  liveness: "live",
}

const report: RegistryReport = {
  now: 1_700_000_000_000,
  mode: "overview",
  total: 1,
  active: 1,
  stalled: 0,
  entries: [reportEntry],
}

const macroClient = {
  summary: async (): Promise<Summary> => SUMMARY,
  runs: async () => ({ report, hints: {} }),
  stats: async () => ({ text: STATS_TEXT, summary: STATS_TEXT }),
}

/** The app's dialog frame, rendered as real elements so a click can reach its footer. */
function DialogStub(props: {
  title: string
  size?: string
  children?: unknown
  footer?: unknown
}): HTMLElement {
  const frame = document.createElement("div")
  frame.setAttribute("role", "dialog")
  frame.setAttribute("aria-label", props.title)
  if (props.size !== undefined) frame.setAttribute("data-size", props.size)
  const body = document.createElement("div")
  body.className = "stub-dialog-body"
  insert(body, () => props.children as never)
  const footer = document.createElement("footer")
  footer.className = "stub-dialog-footer"
  insert(footer, () => props.footer as never)
  frame.append(body, footer)
  return frame
}

function ButtonStub(props: { onClick?: () => void; children?: unknown }): HTMLButtonElement {
  const button = document.createElement("button")
  button.type = "button"
  if (props.onClick) button.addEventListener("click", () => props.onClick?.())
  insert(button, () => props.children as never)
  return button
}

/** Resolves once `check` holds, re-reading it on a short real-timer pause. */
function waitFor(check: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (check()) {
        resolve()
        return
      }
      if (Date.now() > deadline) {
        reject(new Error("timed out waiting for the DOM to settle"))
        return
      }
      setTimeout(tick, 1)
    }
    tick()
  })
}

async function main(): Promise<void> {
  const observations: Record<string, unknown> = {}

  // 1. A real click on the bar's open control reaches StatusBarBody's onOpen.
  let openClicks = 0
  const barHost = document.createElement("div")
  document.body.append(barHost)
  barHost.append(
    createComponent(gui.StatusBarBody as never, {
      summary: SUMMARY,
      onOpen: () => {
        openClicks += 1
      },
    }) as Node,
  )
  const bar = barHost.querySelector(".macro-loop-bar")
  if (!(bar instanceof HTMLElement)) throw new Error("the open control did not render")
  bar.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
  observations.openClicks = openClicks
  observations.openControlLabel = bar.getAttribute("aria-label")

  // 2. A click on StatusBar's open control opens the dialog around StatusFlyout,
  // and the dialog's own close button closes it.
  const dialogState: { element: HTMLElement | null; closed: boolean } = { element: null, closed: false }
  const currentDialog = (): HTMLElement | null => dialogState.element
  const dialogs = {
    open(render: (dialog: { close: () => void }) => unknown) {
      const handle = {
        close: () => {
          const element = dialogState.element
          if (element === null) return
          element.remove()
          dialogState.element = null
          dialogState.closed = true
        },
      }
      const element = render(handle) as HTMLElement
      dialogState.element = element
      document.body.append(element)
      return handle
    },
    active: () => dialogState.element !== null,
  }
  const context = {
    servers: {
      list: () => ["stub-server"],
      get: () => ({ builtin: true, client: { rpc: () => macroClient } }),
    },
    dialogs,
    ui: { Dialog: DialogStub, Button: ButtonStub },
  } as unknown as Context

  const barHost2 = document.createElement("div")
  document.body.append(barHost2)
  insert(barHost2, () =>
    createComponent(PluginContext.Provider, {
      value: context,
      get children() {
        return createComponent(gui.StatusBar as never, {})
      },
    } as never),
  )

  await waitFor(() => barHost2.querySelector(".macro-loop-bar") !== null)
  const openControl = barHost2.querySelector(".macro-loop-bar")
  if (!(openControl instanceof HTMLElement)) throw new Error("the bar did not render")
  openControl.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))

  await waitFor(() => currentDialog() !== null)
  observations.dialogTitle = currentDialog()?.getAttribute("aria-label") ?? null
  observations.dialogSize = currentDialog()?.getAttribute("data-size") ?? null
  await waitFor(() => currentDialog()?.querySelector(".macro-loop-flyout-row") != null)
  observations.flyoutRows = currentDialog()?.querySelectorAll(".macro-loop-flyout-row").length ?? 0
  observations.flyoutStats = currentDialog()?.querySelector(".macro-loop-flyout-stats")?.textContent ?? null

  const closeButton = Array.from(currentDialog()?.querySelectorAll("button") ?? []).find(
    (button) => button.textContent === "Close",
  )
  if (!(closeButton instanceof HTMLButtonElement)) throw new Error("the dialog's close button did not render")
  closeButton.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))

  await waitFor(() => currentDialog() === null)
  observations.dialogClosed = dialogState.closed && currentDialog() === null

  console.log(JSON.stringify(observations))
}

await main()
// The bar polls on an interval, so the process would otherwise outlive its
// observations and the parent's spawn wait.
process.exit(0)
