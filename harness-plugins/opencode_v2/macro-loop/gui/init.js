/**
 * The macro-loop desktop window half, written for OpenCode Desktop's
 * Psychoscript GUI contract (plugin.toml + plain JavaScript).
 *
 * It registers one window-bottom bar and one dialog. The bar polls the server's
 * compact `summary` RPC every five seconds and shows the active run count with a
 * health indicator: green when every active run is live, amber when any is
 * stalled or unregistered, and red with `Status unavailable` when the fetch
 * fails. Clicking the bar opens the flyout dialog, which polls `runs` and each
 * run's own `stats` under that run's repository.
 *
 * The visual values mirror the former `panel-style.ts` stylesheet: the bar's
 * translucent rule and fill, the health dot colors, and the flyout's column
 * proportions, muted header, row fill, and liveness accent border.
 */

const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

const RPC_ID = "macro-loop"
const POLL_MS = 5000
const STATUS_UNAVAILABLE = "Status unavailable"
const NO_STATS = "—"

const RULE = "#7f7f7f40"
const BAR_FILL = "#7f7f7f0f"
const BAR_HOVER = "#7f7f7f1f"
const ROW_FILL = "#7f7f7f0f"
const TRANSPARENT = "#00000000"

const HEALTH_COLORS = {
  green: "#2bab60",
  amber: "#f4a825",
  red: "#dd3c3c",
}

const LIVENESS_COLORS = {
  live: "#2bab60",
  stalled: "#f4a825",
  unregistered: "#f4a825",
}

/** `N/total`, matching the server's `positionOf`. */
function positionOf(stepIndex, totalSteps) {
  return `${Math.min(stepIndex + 1, totalSteps)}/${totalSteps}`
}

/** `iteration K · step N/M` inside a loop, else `step N/M` over the instance list. */
function positionCellOf(entry) {
  const iteration =
    entry.loopIteration !== undefined && entry.loopIteration !== null
      ? entry.loopIteration
      : entry.currentStep && entry.currentStep.loopIteration
  if (iteration === undefined || iteration === null) {
    return `step ${positionOf(entry.stepIndex, entry.totalSteps)}`
  }
  const range = entry.loopRange
  const count =
    range && typeof range.start === "number" && typeof range.size === "number"
      ? positionOf(entry.stepIndex - range.start, range.size)
      : positionOf(entry.stepIndex, entry.totalSteps)
  return `iteration ${iteration} · step ${count}`
}

/** A duration as the registry's overview renders a heartbeat age. */
function elapsedText(ms) {
  const totalSeconds = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}h ${minutes}m`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

function heartbeatAgeOf(entry, now) {
  if (entry.heartbeatAt === null) return "none"
  const at = Date.parse(entry.heartbeatAt)
  if (Number.isNaN(at)) return "unknown"
  return elapsedText(Math.max(0, now - at))
}

/** The compact bar state from a summary or a failed fetch, naming each active run inline. */
function barStateFrom(summary) {
  if (summary === null) return { health: "red", text: STATUS_UNAVAILABLE }
  const runs = Array.isArray(summary.runs) ? summary.runs : []
  const identities = runs.map((run) => `${run.runId} @ ${run.repo}`).join(" · ")
  return {
    health: summary.health,
    text: identities === "" ? summary.text : `${summary.text} · ${identities}`,
  }
}

/** Calls one plugin RPC method on the app's own server. */
async function callRpc(server, method, input) {
  const response = await server.RpcAsync(RPC_ID, method, input || {}, { server: "local" })
  if (!response.ok) {
    throw new Error(response.error || response.text || `RPC ${method} failed (${response.status})`)
  }
  const body = response.json
  if (body && typeof body === "object" && "output" in body) return body.output
  return body
}

/** Builds the flyout rows from the `runs` payload, fetching each run's stats. */
async function flyoutRows(server, report, hints) {
  return Promise.all(
    report.entries.map(async (entry) => {
      let result
      try {
        result = await callRpc(server, "stats", { run: entry.runId, repo: entry.repo })
      } catch {
        result = { error: "unavailable" }
      }
      return {
        runId: entry.runId,
        repo: entry.repo,
        liveness: entry.liveness,
        position: positionCellOf(entry),
        heartbeatAge: heartbeatAgeOf(entry, report.now),
        stats: result && "text" in result ? result.summary : NO_STATS,
        hint: (hints && hints[entry.runId]) || null,
      }
    }),
  )
}

module.exports = plugin.defineWindow((ctx) => {
  const server = ctx.GetService("Server")
  const dialogs = ctx.GetService("Dialog")
  const redraw = ctx.CreateSignal()

  let summary = null
  let loaded = false
  let rows = []
  let flyoutLoaded = false
  let flyoutUnavailable = false
  let barTimer = null
  let flyoutTimer = null
  let changedTimer = null
  let latestSummary = 0
  let latestFlyout = 0

  const notify = () => redraw.Fire()

  function scheduleChangedRefetch() {
    if (changedTimer !== null) return
    changedTimer = setTimeout(() => {
      changedTimer = null
      void pollSummary()
    }, 500)
  }

  async function pollSummary() {
    const request = ++latestSummary
    try {
      const next = await callRpc(server, "summary", {})
      if (request !== latestSummary) return
      const changed = JSON.stringify(next) !== JSON.stringify(summary) || !loaded
      summary = next
      loaded = true
      if (changed) notify()
    } catch {
      if (request !== latestSummary) return
      const changed = summary !== null || !loaded
      summary = null
      loaded = true
      if (changed) notify()
    }
  }

  async function pollFlyout() {
    const request = ++latestFlyout
    try {
      const payload = await callRpc(server, "runs", {})
      const nextRows = await flyoutRows(server, payload.report, payload.hints)
      if (request !== latestFlyout) return
      rows = nextRows
      flyoutUnavailable = false
      flyoutLoaded = true
      notify()
    } catch {
      if (request !== latestFlyout) return
      flyoutUnavailable = true
      flyoutLoaded = true
      notify()
    }
  }

  function stopFlyoutPolling() {
    if (flyoutTimer !== null) {
      clearInterval(flyoutTimer)
      flyoutTimer = null
    }
  }

  function closeFlyout() {
    stopFlyoutPolling()
    dialogs.Close()
  }

  function openFlyout() {
    rows = []
    flyoutLoaded = false
    flyoutUnavailable = false
    notify()
    dialogs.Open("flyout")
    void pollFlyout()
    stopFlyoutPolling()
    flyoutTimer = setInterval(() => {
      if (dialogs.IsOpen("flyout")) void pollFlyout()
      else stopFlyoutPolling()
    }, POLL_MS)
  }

  function renderBar() {
    if (!loaded) return null
    const state = barStateFrom(summary)
    return ui.frame(
      {
        key: "macro-loop-bar",
        direction: "row",
        w: "full",
        h: 28,
        px: 10,
        gap: 8,
        align: "center",
        fill: BAR_FILL,
        hover: BAR_HOVER,
        border: RULE,
        borderSides: [1, 0, 0, 0],
        role: "button",
        label: "Open macro loop details",
        help: "Open macro loop details",
        onPress: openFlyout,
      },
      [
        ui.box({ w: 8, h: 8, radius: 4, fill: HEALTH_COLORS[state.health] || HEALTH_COLORS.red }),
        ui.text("Macro loop", {
          size: 11,
          weight: "semibold",
          tracking: 0.2,
          noWrap: true,
        }),
        ui.text(state.text, {
          size: 11,
          color: "text-base",
          opacity: 0.75,
          tabular: true,
          truncate: true,
          grow: 1,
        }),
        ui.text("›", { size: 14, color: "text-base", opacity: 0.4, noWrap: true }),
      ],
    )
  }

  function headerCell(label, grow) {
    return ui.text(label.toUpperCase(), {
      grow,
      minW: 0,
      size: 10,
      weight: "semibold",
      tracking: 0.6,
      color: "text-base",
      opacity: 0.55,
      truncate: true,
      noWrap: true,
    })
  }

  function bodyCell(value, props) {
    return ui.text(value === "" ? " " : value, Object.assign({ minW: 0, truncate: true }, props))
  }

  function renderFlyoutRow(row) {
    const accent = LIVENESS_COLORS[row.liveness] || TRANSPARENT
    return ui.frame(
      {
        key: row.runId,
        direction: "row",
        w: "full",
        gap: 10,
        px: 8,
        py: 4,
        align: "center",
        fill: ROW_FILL,
        radius: 4,
        border: accent,
        borderSides: [0, 0, 0, 2],
      },
      [
        bodyCell(row.runId, {
          grow: 1,
          size: 12,
          weight: "semibold",
          help: row.runId,
        }),
        bodyCell(row.repo, {
          grow: 1.4,
          size: 12,
          opacity: 0.75,
          help: row.repo,
        }),
        bodyCell(row.liveness, {
          grow: 0.8,
          size: 12,
          tabular: true,
          noWrap: true,
          help: row.liveness,
        }),
        bodyCell(row.position, {
          grow: 1.1,
          size: 12,
          tabular: true,
          noWrap: true,
          help: row.position,
        }),
        bodyCell(row.heartbeatAge, {
          grow: 0.7,
          size: 12,
          tabular: true,
          noWrap: true,
          help: row.heartbeatAge,
        }),
        bodyCell(row.stats, {
          grow: 1.6,
          size: 11,
          mono: true,
          help: row.stats,
        }),
        bodyCell(row.hint || "", {
          grow: 2,
          size: 12,
          opacity: 0.75,
          help: row.hint || undefined,
        }),
      ],
    )
  }

  function renderFlyout() {
    let body
    if (!flyoutLoaded) {
      body = [
        ui.text("Loading…", {
          size: 12,
          color: "text-base",
          opacity: 0.65,
          px: 4,
          py: 8,
        }),
      ]
    } else if (flyoutUnavailable) {
      body = [
        ui.text(STATUS_UNAVAILABLE, {
          size: 12,
          color: "text-base",
          opacity: 0.65,
          px: 4,
          py: 8,
        }),
      ]
    } else if (rows.length === 0) {
      body = [
        ui.text("No macro runs", {
          size: 12,
          color: "text-base",
          opacity: 0.65,
          px: 4,
          py: 8,
        }),
      ]
    } else {
      body = [
        ui.row({ w: "full", gap: 10, px: 8, pb: 4, align: "center" }, [
          headerCell("Run", 1),
          headerCell("Repository", 1.4),
          headerCell("Liveness", 0.8),
          headerCell("Position", 1.1),
          headerCell("Heartbeat", 0.7),
          headerCell("Statistics", 1.6),
          headerCell("Recovery", 2),
        ]),
        ...rows.map(renderFlyoutRow),
      ]
    }
    return ui.col({ w: "full", h: "full", minH: 0, gap: 10 }, [
      ui.dialogHeader({ title: "Macro loop", wrapTitle: false }),
      ui.col(
        {
          grow: 1,
          minH: 0,
          gap: 2,
          maxH: 520,
          px: 4,
          pt: 8,
          pb: 12,
          scrollY: true,
        },
        body,
      ),
      ui.row({ justify: "end" }, [
        ui.button({ text: "Close", variant: "neutral", onPress: closeFlyout }),
      ]),
    ])
  }

  ctx.AddSlot({
    id: "bar",
    at: "window.bottom",
    render: () => renderBar(),
  })

  ctx.AddDialog({
    id: "flyout",
    title: "Macro loop",
    size: "x-large",
    render: () => renderFlyout(),
    onDismiss: stopFlyoutPolling,
  })

  void pollSummary()
  barTimer = setInterval(() => {
    void pollSummary()
  }, POLL_MS)

  const changedEvents =
    typeof server.OnEvent === "function"
      ? server.OnEvent("rpc.macro-loop.changed", { server: "local" })
      : null
  const changedConnection =
    changedEvents && typeof changedEvents.Connect === "function"
      ? changedEvents.Connect(() => scheduleChangedRefetch())
      : null

  ctx.Disposing.Connect(() => {
    if (barTimer !== null) clearInterval(barTimer)
    barTimer = null
    if (changedTimer !== null) clearTimeout(changedTimer)
    changedTimer = null
    if (changedConnection) changedConnection.Disconnect()
    stopFlyoutPolling()
  })
})
