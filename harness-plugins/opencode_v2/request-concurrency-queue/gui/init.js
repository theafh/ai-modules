/**
 * The request-concurrency-queue desktop window half, written for OpenCode
 * Desktop's Psychoscript GUI contract (plugin.toml + plain JavaScript).
 *
 * It registers one window-bottom bar and one Concurrency dialog. The bar polls
 * the server's compact `summary` RPC; the dialog polls the full `status`
 * snapshot and edits the settings through `config`/`save`. The formatting
 * helpers mirror `src/status.ts` so the bar and dialog read the same way the
 * server describes them.
 */

const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

const RPC_ID = "request-concurrency-queue"
const POLL_MS = 5000
const STATUS_UNAVAILABLE = "Status unavailable"
const PANEL_TRANSITION_LIMIT = 60

const LOAD_ANCHORS = [
  { percent: 0, hue: 145, saturation: 60, lightness: 28 },
  { percent: 100, hue: 120, saturation: 60, lightness: 60 },
  { percent: 150, hue: 60, saturation: 85, lightness: 70 },
  { percent: 200, hue: 32, saturation: 95, lightness: 55 },
  { percent: 250, hue: 12, saturation: 90, lightness: 68 },
  { percent: 300, hue: 0, saturation: 70, lightness: 35 },
  { percent: 350, hue: -24, saturation: 75, lightness: 42 },
  { percent: 400, hue: -40, saturation: 70, lightness: 30 },
]

function lerp(from, to, progress) {
  return from + (to - from) * progress
}

/** HSL (hue in degrees, saturation and lightness in percent) as #RRGGBB. */
function hslToHex(hue, saturation, lightness) {
  const h = ((hue % 360) + 360) % 360
  const s = saturation / 100
  const l = lightness / 100
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) {
    r = c
    g = x
  } else if (h < 120) {
    r = x
    g = c
  } else if (h < 180) {
    g = c
    b = x
  } else if (h < 240) {
    g = x
    b = c
  } else if (h < 300) {
    r = x
    b = c
  } else {
    r = c
    b = x
  }
  const channel = (value) =>
    Math.round((value + m) * 255)
      .toString(16)
      .padStart(2, "0")
  return `#${channel(r)}${channel(g)}${channel(b)}`
}

function anchorColor(anchor) {
  return hslToHex(anchor.hue, anchor.saturation, anchor.lightness)
}

/** The color for a load percentage on the dark-green-to-magenta scale. */
function loadColor(percent) {
  const value = Number.isFinite(percent) ? Math.max(0, percent) : 0
  const last = LOAD_ANCHORS[LOAD_ANCHORS.length - 1]
  if (value >= last.percent) return anchorColor(last)
  for (let index = 1; index < LOAD_ANCHORS.length; index += 1) {
    const lower = LOAD_ANCHORS[index - 1]
    const upper = LOAD_ANCHORS[index]
    if (value > upper.percent) continue
    const progress = (value - lower.percent) / (upper.percent - lower.percent)
    return hslToHex(
      lerp(lower.hue, upper.hue, progress),
      lerp(lower.saturation, upper.saturation, progress),
      lerp(lower.lightness, upper.lightness, progress),
    )
  }
  return anchorColor(last)
}

function formatTokens(tokens) {
  const value = Number.isFinite(tokens) ? Math.max(0, tokens) : 0
  if (value >= 1000000) return `${(value / 1000000).toFixed(1).replace(/\.0$/, "")}m`
  if (value >= 999500) return "1m"
  if (value >= 1000) return `${Math.round(value / 1000)}k`
  return String(Math.round(value))
}

function percent(value) {
  return `${Math.round(value * 100)}%`
}

function formatClock(timestamp) {
  const date = new Date(timestamp)
  const pad = (value) => String(value).padStart(2, "0")
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function blockedLabel(blocked) {
  const parts = []
  if (!blocked) return ""
  if (blocked.slots > 0) parts.push(`slots ${blocked.slots}`)
  if (blocked.context > 0) parts.push(`context ${blocked.context}`)
  if (blocked.budget > 0) parts.push(`budget ${blocked.budget}`)
  if (blocked.breaker > 0) parts.push(`breaker ${blocked.breaker}`)
  if (blocked.draining > 0) parts.push(`draining ${blocked.draining}`)
  return parts.join(" · ")
}

function barTitle(provider, sessions, gates) {
  const sessionLabel = sessions === 1 ? "1 session" : `${sessions} sessions`
  const waiting =
    provider.queued > 0
      ? ` · ${provider.queued} waiting${gates === "" ? "" : ` on ${gates}`}`
      : ""
  const tokens =
    provider.tokensCapacity > 0
      ? ` · ${formatTokens(provider.tokensAvailable)} new-context tokens`
      : ""
  return `${provider.active} of ${provider.max} slots in use by ${sessionLabel}${waiting}${tokens}`
}

function providerRow(provider) {
  const tokens = provider.tokensCapacity
  const gates = blockedLabel(provider.blocked)
  const sessions = provider.sessions || 0
  return {
    providerID: provider.providerID,
    active: provider.active,
    queued: provider.queued,
    max: provider.max,
    ceiling: provider.ceiling,
    sessions,
    total: provider.active + provider.queued,
    slotLabel: `${provider.active}/${provider.max}`,
    queueLabel: provider.queued > 0 ? `+${provider.queued}` : "",
    title: barTitle(provider, sessions, gates),
    utilization: percent(provider.utilization),
    demand: percent(provider.demand),
    utilizationColor: loadColor((provider.active / provider.max) * 100),
    demandColor: loadColor(provider.demand * 100),
    tokensAvailable: provider.tokensAvailable,
    tokensCapacity: provider.tokensCapacity,
    tokensPausedUntil: provider.tokensPausedUntil,
    blocked: provider.blocked,
    blockedLabel: gates,
    tokensLabel:
      tokens === 0 ? "" : `${formatTokens(provider.tokensAvailable)} / ${formatTokens(tokens)}`,
    tokensColor: tokens === 0 ? "" : loadColor((1 - provider.tokensAvailable / tokens) * 300),
  }
}

function subagentRow(status) {
  if (!status) return undefined
  const ceiling =
    status.capacity < status.max ? `${status.capacity} of ${status.max}` : String(status.max)
  const active = status.active || 0
  return {
    live: status.live,
    active,
    permits: status.permits,
    queued: status.queued,
    max: status.max,
    capacity: status.capacity,
    label: `${status.live} live · ${active} active · ${status.permits} permits · ${ceiling} permit ceiling${
      status.queued > 0 ? ` · ${status.queued} waiting` : ""
    }`,
  }
}

function directoryName(directory) {
  if (!directory) return ""
  const parts = directory.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || ""
}

function shortSessionID(sessionID) {
  return String(sessionID).replace(/^ses_/, "").slice(0, 8)
}

const QUEUE_GATE_LABELS = {
  slots: "slots full",
  context: "context cap",
  budget: "token budget",
  breaker: "breaker open",
  draining: "draining",
}

/** The activity feed's kind colors, matching the former panel stylesheet. */
const FEED_KIND_COLORS = {
  acquired: "#4ade80",
  queued: "#fbbf24",
  released: "text-weaker",
  dequeued: "#60a5fa",
}

const FEED_REASON_COLOR = "#fbbf24"

const RULE = "#7f7f7f40"
const BAR_FILL = "#7f7f7f0f"
const BAR_HOVER = "#7f7f7f1f"
const ROW_FILL = "#7f7f7f0f"
const ADD_FILL = "#7f7f7f0a"
const TRANSPARENT = "#00000000"
const ERROR_COLOR = "#e05252"

function transitionRows(snapshot, limit) {
  const cap = limit === undefined ? PANEL_TRANSITION_LIMIT : limit
  if (cap <= 0) return []
  const details = new Map((snapshot.sessionDetails || []).map((detail) => [detail.sessionID, detail]))
  return snapshot.transitions
    .slice(-cap)
    .reverse()
    .map((transition) => {
      const detail = details.get(transition.sessionID)
      const reason =
        transition.kind === "queued" && transition.reason
          ? QUEUE_GATE_LABELS[transition.reason] || ""
          : ""
      return {
        time: formatClock(transition.timestamp),
        providerID: transition.providerID,
        kind: transition.kind,
        sessionID: transition.sessionID,
        sessionLabel: (detail && detail.title && detail.title.trim()) || shortSessionID(transition.sessionID),
        agent: (detail && detail.agent) || "",
        project: directoryName(detail && detail.directory),
        reason,
        active: transition.active,
        queued: transition.queued,
      }
    })
}

function barStateFrom(summary) {
  if (summary === null) return { unavailable: true, rows: [] }
  const subagents = subagentRow(summary.subagents)
  return {
    unavailable: false,
    rows: summary.providers.map(providerRow),
    ...(subagents ? { subagents } : {}),
  }
}

function statusBodyState(snapshot) {
  if (snapshot === null) return { unavailable: true, rows: [], transitions: [] }
  const subagents = subagentRow(snapshot.subagents)
  return {
    unavailable: false,
    rows: snapshot.providers.map(providerRow),
    transitions: transitionRows(snapshot),
    ...(subagents ? { subagents } : {}),
  }
}

function seedSnapshot(summary) {
  if (summary === null) return null
  return {
    providers: summary.providers,
    transitions: [],
    ...(summary.subagents ? { subagents: summary.subagents } : {}),
  }
}

function editedProviders(current, edit) {
  if (edit.kind === "add") {
    const providerID = edit.providerID.trim()
    if (providerID === "") throw new Error("A provider ID is required.")
    if (Object.hasOwn(current.providers, providerID)) {
      throw new Error(`Provider "${providerID}" is already configured.`)
    }
    if (!Number.isInteger(edit.max) || edit.max < 1) {
      throw new Error("The maximum must be a positive integer.")
    }
    return {
      providers: { ...current.providers, [providerID]: edit.max },
      tokens: { ...current.tokens },
    }
  }
  const providers = { ...current.providers }
  const tokens = { ...current.tokens }
  delete providers[edit.providerID]
  delete tokens[edit.providerID]
  return { providers, tokens }
}

function saveDisabled(result) {
  return result !== null && result.ok && result.restartRequired
}

async function callRpc(server, method, input) {
  const response = await server.RpcAsync(RPC_ID, method, input || {}, { server: "local" })
  if (!response.ok) {
    throw new Error(response.error || response.text || `RPC ${method} failed (${response.status})`)
  }
  const body = response.json
  if (body && typeof body === "object" && "output" in body) return body.output
  return body
}

module.exports = plugin.defineWindow((ctx) => {
  const server = ctx.GetService("Server")
  const dialogs = ctx.GetService("Dialog")
  const redraw = ctx.CreateSignal()

  const editors = new Map()
  function editor(key, initial) {
    let field = editors.get(key)
    if (!field) {
      field = ctx.CreateEditor(initial === undefined ? "" : String(initial))
      editors.set(key, field)
    }
    return field
  }
  function setEditor(key, value) {
    const field = editor(key, value)
    const text = String(value)
    if (field.Text() !== text) field.SetText(text)
  }
  function editorNumber(key, fallback) {
    const value = Number(editor(key, fallback).Text())
    return Number.isFinite(value) ? value : fallback
  }

  let summary = null
  let loaded = false
  let tab = "queue"
  let snapshot = null
  let config = null
  let configLoading = false
  let configErrors = []
  let notice = ""
  let providerError = ""
  let saving = false
  let lastResult = null
  let barTimer = null
  let dialogTimer = null
  let changedTimer = null
  let latestSummary = 0
  let latestStatus = 0

  const notify = () => redraw.Fire()

  function scheduleChangedRefetch() {
    if (changedTimer !== null) return
    changedTimer = setTimeout(() => {
      changedTimer = null
      void pollSummary()
      if (dialogs.IsOpen("concurrency")) void pollStatus()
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

  async function pollStatus() {
    const request = ++latestStatus
    try {
      const next = await callRpc(server, "status", {})
      if (request !== latestStatus) return
      snapshot = next
      notify()
    } catch {
      if (request !== latestStatus) return
      snapshot = null
      notify()
    }
  }

  function stopDialogPolling() {
    if (dialogTimer !== null) {
      clearInterval(dialogTimer)
      dialogTimer = null
    }
  }

  function closeDialog() {
    stopDialogPolling()
    dialogs.Close()
  }

  function seedEditors(next) {
    for (const providerID of Object.keys(next.providers || {})) {
      setEditor(`providers:${providerID}`, next.providers[providerID])
    }
    for (const providerID of Object.keys(next.tokens || {})) {
      const token = next.tokens[providerID]
      setEditor(`tokens:${providerID}:capacity`, token.capacity)
      setEditor(`tokens:${providerID}:refillPerMinute`, token.refillPerMinute)
      setEditor(`tokens:${providerID}:safetyFactor`, token.safetyFactor)
    }
    const scheduler = next.scheduler || {}
    for (const key of [
      "contextCapacity",
      "contextCeiling",
      "reserveShare",
      "smallShare",
      "agingMs",
      "queueDeadlineMs",
      "relayQueueDeadlineMs",
      "auxiliaryLeaseMs",
    ]) {
      setEditor(`scheduler:${key}`, scheduler[key])
    }
    const breaker = scheduler.breaker || {}
    setEditor("scheduler:breaker:threshold", breaker.threshold)
    setEditor("scheduler:breaker:cooldownMs", breaker.cooldownMs)
    const subagents = next.subagents || {}
    setEditor("subagents:max", subagents.max)
  }

  async function loadConfig() {
    configLoading = true
    configErrors = []
    notify()
    try {
      const next = await callRpc(server, "config", {})
      config = next
      seedEditors(next)
      configLoading = false
      notify()
    } catch (error) {
      configLoading = false
      configErrors = [
        `Could not read the plugin settings: ${error instanceof Error ? error.message : String(error)}`,
      ]
      notify()
    }
  }

  function openDialog() {
    tab = "queue"
    snapshot = seedSnapshot(summary)
    configErrors = []
    notice = ""
    providerError = ""
    lastResult = null
    notify()
    dialogs.Open("concurrency")
    void pollStatus()
    void loadConfig()
    stopDialogPolling()
    dialogTimer = setInterval(() => {
      if (dialogs.IsOpen("concurrency")) void pollStatus()
      else stopDialogPolling()
    }, POLL_MS)
  }

  function currentConfigSnapshot() {
    if (!config) return null
    const base = config
    const providers = {}
    for (const providerID of Object.keys(base.providers || {})) {
      providers[providerID] = editorNumber(`providers:${providerID}`, base.providers[providerID])
    }
    const tokens = {}
    for (const providerID of Object.keys(base.tokens || {})) {
      const token = base.tokens[providerID]
      tokens[providerID] = {
        capacity: editorNumber(`tokens:${providerID}:capacity`, token.capacity),
        refillPerMinute: editorNumber(
          `tokens:${providerID}:refillPerMinute`,
          token.refillPerMinute,
        ),
        safetyFactor: editorNumber(`tokens:${providerID}:safetyFactor`, token.safetyFactor),
      }
    }
    const scheduler = base.scheduler
    return {
      providers,
      providerSetEditable: base.providerSetEditable,
      tokens,
      scheduler: {
        contextCapacity: editorNumber("scheduler:contextCapacity", scheduler.contextCapacity),
        contextCeiling: editorNumber("scheduler:contextCeiling", scheduler.contextCeiling),
        reserveShare: editorNumber("scheduler:reserveShare", scheduler.reserveShare),
        smallShare: editorNumber("scheduler:smallShare", scheduler.smallShare),
        agingMs: editorNumber("scheduler:agingMs", scheduler.agingMs),
        queueDeadlineMs: editorNumber("scheduler:queueDeadlineMs", scheduler.queueDeadlineMs),
        relayQueueDeadlineMs: editorNumber(
          "scheduler:relayQueueDeadlineMs",
          scheduler.relayQueueDeadlineMs,
        ),
        auxiliaryLeaseMs: editorNumber(
          "scheduler:auxiliaryLeaseMs",
          scheduler.auxiliaryLeaseMs,
        ),
        breaker: {
          threshold: editorNumber(
            "scheduler:breaker:threshold",
            scheduler.breaker.threshold,
          ),
          cooldownMs: editorNumber(
            "scheduler:breaker:cooldownMs",
            scheduler.breaker.cooldownMs,
          ),
          mode: scheduler.breaker.mode,
        },
      },
      subagents: {
        max: editorNumber("subagents:max", base.subagents.max),
        hostAware: base.subagents.hostAware,
      },
      adaptive: base.adaptive,
    }
  }

  function clearMessages() {
    providerError = ""
    notice = ""
  }

  function editProvider(edit) {
    if (!config) return false
    try {
      const next = editedProviders({ providers: config.providers, tokens: config.tokens }, edit)
      config = { ...config, providers: next.providers, tokens: next.tokens }
      clearMessages()
      notify()
      return true
    } catch (error) {
      providerError = error instanceof Error ? error.message : String(error)
      notify()
      return false
    }
  }

  function addProvider() {
    const id = editor("new:providerID", "").Text()
    const maxText = editor("new:providerMax", "1").Text()
    const max = Number(maxText)
    if (editProvider({ kind: "add", providerID: id, max })) {
      editor("new:providerID", "").SetText("")
      editor("new:providerMax", "1").SetText("1")
      notify()
    }
  }

  async function saveConfig() {
    const current = currentConfigSnapshot()
    if (!current) return
    saving = true
    configErrors = []
    clearMessages()
    notify()
    try {
      const result = await callRpc(server, "save", current)
      lastResult = result
      if (result.ok) {
        notice = result.restartRequired
          ? "Saved. Changing the provider set needs a restart; reopen this dialog to edit the saved set."
          : "Saved and applied to the running server."
      } else {
        configErrors = result.errors
      }
    } catch (error) {
      lastResult = null
      configErrors = [
        `The save request failed: ${error instanceof Error ? error.message : String(error)}`,
      ]
    } finally {
      saving = false
      notify()
    }
  }

  function setConfigField(path, value) {
    if (!config) return
    const next = JSON.parse(JSON.stringify(config))
    let target = next
    for (let index = 0; index < path.length - 1; index += 1) target = target[path[index]]
    target[path[path.length - 1]] = value
    config = next
    clearMessages()
    notify()
  }

  function renderBar() {
    if (!loaded) return null
    const state = barStateFrom(summary)
    if (!state.unavailable && state.rows.length === 0) return null
    const children = [
      ui.text("Concurrency", { weight: "semibold", size: 11, tracking: 0.2, noWrap: true }),
    ]
    if (state.unavailable) {
      children.push(
        ui.text(STATUS_UNAVAILABLE, {
          size: 11,
          color: "text-base",
          opacity: 0.6,
          noWrap: true,
        }),
      )
    } else {
      const items = []
      for (const row of state.rows) {
        items.push(
          ui.row({ key: `bar:${row.providerID}`, gap: 5, align: "center", shrink: true }, [
            ui.text(row.providerID, {
              size: 11,
              color: "text-base",
              opacity: 0.7,
              noWrap: true,
            }),
            ui.text(row.slotLabel, {
              size: 11,
              weight: "semibold",
              color: row.utilizationColor,
              help: row.title,
              tabular: true,
              noWrap: true,
            }),
            row.queued > 0
              ? ui.box(
                  {
                    key: `queue:${row.providerID}`,
                    px: 3,
                    py: 0,
                    radius: 3,
                    fill: "#7f7f7f24",
                  },
                  [
                    ui.text(row.queueLabel, {
                      size: 10,
                      weight: "semibold",
                      color: row.demandColor,
                      help: row.title,
                      tabular: true,
                      noWrap: true,
                    }),
                  ],
                )
              : null,
          ]),
        )
      }
      if (state.subagents) {
        const subagents = state.subagents
        items.push(
          ui.row({ key: "bar:subagents", gap: 5, align: "center", shrink: true }, [
            ui.text("subagents", {
              size: 11,
              color: "text-base",
              opacity: 0.7,
              noWrap: true,
            }),
            ui.text(subagents.label, {
              size: 11,
              help: `${subagents.live} live child sessions hold a permit (${subagents.active} active on the model); ${subagents.permits} permits are held; ${subagents.queued} launches wait for a permit`,
              noWrap: true,
            }),
          ]),
        )
      }
      children.push(
        ui.row({ key: "bar:items", gap: 14, align: "center", minW: 0, clip: true }, items),
      )
    }
    children.push(ui.spacer({ grow: 1 }))
    children.push(ui.text("›", { size: 14, color: "text-base", opacity: 0.4, noWrap: true }))
    return ui.frame(
      {
        key: "request-concurrency-bar",
        direction: "row",
        w: "full",
        h: 28,
        px: 10,
        gap: 10,
        align: "center",
        fill: BAR_FILL,
        hover: BAR_HOVER,
        border: RULE,
        borderSides: [1, 0, 0, 0],
        cursor: "pointer",
        role: "button",
        label: "Open concurrency details",
        help: "Open concurrency details",
        onPress: openDialog,
      },
      children,
    )
  }

  function headerCell(label, props) {
    return ui.text(
      label.toUpperCase(),
      Object.assign(
        {
          size: 10,
          weight: "semibold",
          tracking: 0.6,
          color: "text-base",
          opacity: 0.55,
          textAlign: "end",
          noWrap: true,
        },
        props,
      ),
    )
  }

  function feedKindStyle(kind) {
    if (kind === "acquired") return { color: "#4ade80" }
    if (kind === "queued") return { color: "#fbbf24" }
    if (kind === "dequeued") return { color: "#60a5fa" }
    return { color: "text-base", opacity: 0.55 }
  }

  function renderStatusBody() {
    const state = statusBodyState(snapshot)
    if (state.unavailable) {
      return [
        ui.text(STATUS_UNAVAILABLE, {
          size: 12,
          color: "text-base",
          opacity: 0.65,
          px: 4,
          py: 8,
        }),
      ]
    }
    const children = []
    if (state.rows.length > 0) {
      children.push(
        ui.row({ key: "status:header", w: "full", gap: 10, px: 8, pb: 4, align: "center" }, [
          headerCell("Provider", { grow: 1, minW: 0, textAlign: "start" }),
          headerCell("Active", { w: 54 }),
          headerCell("Queued", { w: 48 }),
          headerCell("Tokens", { w: 66 }),
          headerCell("Util", { w: 42 }),
          headerCell("Demand", { w: 42 }),
        ]),
      )
      for (const row of state.rows) {
        const activeHelp = `${row.active} of ${row.max} slots in use by ${row.sessions} ${
          row.sessions === 1 ? "session" : "sessions"
        }`
        const queuedHelp =
          row.blockedLabel === ""
            ? `${row.queued} waiting`
            : `${row.queued} waiting (${row.blockedLabel})`
        const tokensHelp =
          row.tokensCapacity > 0
            ? `${row.tokensAvailable} of ${row.tokensCapacity} new-context tokens available`
            : "No token budget configured"
        children.push(
          ui.frame(
            {
              key: `status:${row.providerID}`,
              direction: "row",
              w: "full",
              gap: 10,
              px: 8,
              py: 4,
              align: "center",
              fill: ROW_FILL,
              radius: 4,
              border: row.demandColor,
              borderSides: [0, 0, 0, 2],
            },
            [
              ui.text(row.providerID, {
                grow: 1,
                minW: 0,
                size: 12,
                weight: "semibold",
                truncate: true,
                help: row.providerID,
              }),
              ui.row(
                {
                  w: 54,
                  gap: 0,
                  justify: "end",
                  align: "center",
                  help: activeHelp,
                },
                [
                  ui.text(String(row.active), {
                    size: 12,
                    weight: "semibold",
                    color: row.utilizationColor,
                    tabular: true,
                  }),
                  ui.text(` / ${row.max}`, {
                    size: 12,
                    weight: "regular",
                    color: "text-base",
                    opacity: 0.5,
                    tabular: true,
                  }),
                ],
              ),
              ui.text(String(row.queued), {
                w: 48,
                size: 12,
                weight: "semibold",
                color: row.demandColor,
                textAlign: "end",
                tabular: true,
                help: queuedHelp,
              }),
              ui.text(row.tokensCapacity > 0 ? row.tokensLabel : "—", {
                w: 66,
                size: 12,
                weight: "semibold",
                color: row.tokensColor || "text-weak",
                textAlign: "end",
                tabular: true,
                help: tokensHelp,
              }),
              ui.text(row.utilization, {
                w: 42,
                size: 12,
                weight: "semibold",
                color: row.utilizationColor,
                textAlign: "end",
                tabular: true,
                help: "Utilization: active / max, capped at 100%",
              }),
              ui.text(row.demand, {
                w: 42,
                size: 12,
                weight: "semibold",
                color: row.demandColor,
                textAlign: "end",
                tabular: true,
                help: "Demand: (active + queued) / max",
              }),
            ],
          ),
        )
      }
    }
    if (state.subagents) {
      const subagents = state.subagents
      children.push(
        ui.frame(
          {
            key: "status:subagents",
            direction: "row",
            w: "full",
            gap: 8,
            mt: 6,
            px: 8,
            py: 4,
            align: "center",
            fill: ROW_FILL,
            radius: 4,
            border: TRANSPARENT,
            borderSides: [0, 0, 0, 2],
          },
          [
            ui.text("SUBAGENTS", {
              size: 10,
              weight: "semibold",
              tracking: 0.6,
              color: "text-base",
              opacity: 0.55,
              noWrap: true,
            }),
            ui.text(subagents.label, {
              size: 12,
              weight: "semibold",
              tabular: true,
              help: `${subagents.live} live child sessions hold a permit (${subagents.active} are active on the model, the rest are running a tool); ${subagents.permits} permits are held; ${subagents.queued} launches wait for a permit, which is a separate limit from the model-request queue`,
            }),
          ],
        ),
      )
    }
    if (state.transitions.length > 0) {
      const feed = [
        ui.text("RECENT ACTIVITY", {
          key: "feed:title",
          size: 10,
          weight: "semibold",
          tracking: 0.6,
          color: "text-base",
          opacity: 0.55,
          px: 4,
          pb: 4,
        }),
      ]
      for (let index = 0; index < state.transitions.length; index += 1) {
        const transition = state.transitions[index]
        const kindStyle = feedKindStyle(transition.kind)
        feed.push(
          ui.row(
            {
              key: `feed:${index}`,
              w: "full",
              gap: 8,
              px: 4,
              py: 2,
              align: "center",
            },
            [
              ui.text(transition.time, {
                w: 64,
                size: 11,
                mono: true,
                tabular: true,
                color: "text-base",
                opacity: 0.6,
                noWrap: true,
              }),
              ui.text(transition.kind.toUpperCase(), {
                w: 55,
                size: 9,
                mono: true,
                weight: "bold",
                tracking: 0.4,
                textAlign: "end",
                color: kindStyle.color,
                opacity: kindStyle.opacity,
                noWrap: true,
              }),
              ui.text(transition.providerID, {
                w: 110,
                size: 11,
                mono: true,
                truncate: true,
                help: transition.providerID,
              }),
              ui.text(transition.agent, {
                w: 140,
                size: 11,
                mono: true,
                color: "text-base",
                opacity: 0.7,
                truncate: true,
                noWrap: true,
              }),
              ui.text(transition.reason || " ", {
                w: 90,
                size: 11,
                mono: true,
                color: transition.reason ? FEED_REASON_COLOR : "text-base",
                noWrap: true,
              }),
              ui.row(
                {
                  grow: 1,
                  minW: 0,
                  gap: 0,
                  align: "center",
                  opacity: 0.75,
                  help:
                    transition.project === ""
                      ? transition.sessionID
                      : `${transition.sessionID} · ${transition.project}`,
                },
                [
                  ui.text(transition.sessionLabel, {
                    size: 11,
                    mono: true,
                    truncate: true,
                    shrink: true,
                    minW: 0,
                  }),
                  transition.project !== ""
                    ? ui.text(` · ${transition.project}`, {
                        size: 11,
                        mono: true,
                        color: "text-base",
                        opacity: 0.7,
                        noWrap: true,
                      })
                    : null,
                ],
              ),
              ui.text(`${transition.active} active · ${transition.queued} queued`, {
                w: 150,
                size: 11,
                mono: true,
                color: "text-base",
                opacity: 0.75,
                textAlign: "end",
                noWrap: true,
              }),
            ],
          ),
        )
      }
      children.push(
        ui.frame(
          {
            key: "feed",
            direction: "col",
            w: "full",
            gap: 1,
            mt: 10,
            pt: 8,
            maxH: 396,
            scrollY: true,
            border: RULE,
            borderSides: [1, 0, 0, 0],
          },
          feed,
        ),
      )
    }
    return children
  }

  function fieldRow(label, help, fieldKey, value, step) {
    return ui.row({ key: `field:${fieldKey}`, w: "full", gap: 10, align: "start", py: 3 }, [
      ui.col({ grow: 1, minW: 0, gap: 1 }, [
        ui.text(label, { size: 12, color: "text-base", opacity: 0.85 }),
        help
          ? ui.text(help, {
              size: 11,
              color: "text-base",
              opacity: 0.55,
              lineHeight: 15,
              wrap: true,
            })
          : null,
      ]),
      ui.field({
        key: fieldKey,
        editor: editor(fieldKey, value),
        w: 104,
        size: "small",
        onSubmit: () => {
          clearMessages()
          notify()
        },
      }),
    ])
  }

  function checkRow(label, help, checked, onChange) {
    return ui.row({ key: `check:${label}`, w: "full", gap: 10, align: "start", py: 3 }, [
      ui.col({ grow: 1, minW: 0, gap: 1 }, [
        ui.text(label, { size: 12, color: "text-base", opacity: 0.85 }),
        help
          ? ui.text(help, {
              size: 11,
              color: "text-base",
              opacity: 0.55,
              lineHeight: 15,
              wrap: true,
            })
          : null,
      ]),
      ui.checkbox({
        text: "",
        label,
        checked,
        onChange: (event) => onChange(event.checked),
      }),
    ])
  }

  function configTitle(label) {
    return ui.text(label.toUpperCase(), {
      size: 10,
      weight: "semibold",
      tracking: 0.6,
      color: "text-base",
      opacity: 0.55,
      mt: 6,
    })
  }

  function configHelp(text) {
    return ui.text(text, {
      size: 11,
      color: "text-base",
      opacity: 0.6,
      lineHeight: 16,
      wrap: true,
      mb: 4,
    })
  }

  function renderConfig() {
    if (!config) {
      const children = [
        ui.text(configLoading ? "Loading settings…" : "Settings unavailable", {
          size: 12,
          color: "text-base",
          opacity: 0.65,
          px: 4,
          py: 8,
        }),
      ]
      if (!configLoading) {
        children.push(
          ui.row({ key: "retry", w: "full", gap: 10, align: "center" }, [
            ui.button({
              text: "Retry",
              variant: "neutral",
              size: "small",
              onPress: () => {
                void loadConfig()
              },
            }),
          ]),
        )
      }
      for (let index = 0; index < configErrors.length; index += 1) {
        children.push(
          ui.text(configErrors[index], {
            key: `error:${index}`,
            size: 12,
            color: ERROR_COLOR,
            wrap: true,
          }),
        )
      }
      return children
    }
    const current = config
    const children = [
      ui.text(
        "These settings decide how many requests may run at once and what happens when a provider is slow or stops answering. Save applies the change to the running server immediately. Only adding or removing a provider needs a restart.",
        { size: 11, color: "text-base", opacity: 0.6, lineHeight: 16, wrap: true, mb: 4 },
      ),
      configTitle("Providers"),
      ui.text(
        "How many requests may be sent to each provider at the same time. Anything beyond that waits in a queue rather than failing. Set this to the number of parallel requests your plan allows; a higher number is not served by the provider.",
        { size: 11, color: "text-base", opacity: 0.6, lineHeight: 16, wrap: true, mb: 4 },
      ),
    ]
    if (!current.providerSetEditable) {
      children.push(
        ui.text(
          "The provider set comes from the plugin's options, so this dialog edits each maximum only. A maximum edited here applies to the running server and is discarded at the next start, so set a lasting maximum, and any add or remove, in the plugin options.",
          { size: 11, color: "text-base", opacity: 0.6, lineHeight: 16, wrap: true, mb: 4 },
        ),
      )
    }
    for (const providerID of Object.keys(current.providers)) {
      children.push(
        ui.row({ key: `provider:${providerID}`, w: "full", gap: 6, align: "end" }, [
          ui.box({ grow: 1 }, [
            fieldRow(
              `${providerID} · max concurrent`,
              undefined,
              `providers:${providerID}`,
              current.providers[providerID],
            ),
          ]),
          current.providerSetEditable
            ? ui.button({
                key: `remove:${providerID}`,
                text: "Remove",
                variant: "neutral",
                size: "small",
                onPress: () => {
                  editProvider({ kind: "remove", providerID })
                },
              })
            : null,
        ]),
      )
    }
    if (current.providerSetEditable) {
      children.push(
        ui.frame(
          {
            key: "provider:add",
            direction: "row",
            w: "full",
            gap: 6,
            align: "center",
            mt: 6,
            px: 8,
            py: 6,
            radius: 4,
            fill: ADD_FILL,
          },
          [
          ui.field({
            key: "new:providerID",
            editor: editor("new:providerID", ""),
            placeholder: "provider ID",
            size: "small",
            grow: 1,
          }),
          ui.field({
            key: "new:providerMax",
            editor: editor("new:providerMax", "1"),
            size: "small",
            w: 66,
            onSubmit: addProvider,
          }),
          ui.button({
            text: "Add provider",
            variant: "neutral",
            size: "small",
            onPress: addProvider,
          }),
          ],
        ),
      )
    }
    if (providerError) {
      children.push(ui.text(providerError, { size: 12, color: ERROR_COLOR, wrap: true }))
    }

    children.push(configTitle("Token budget"))
    children.push(
      ui.text(
        "Some providers cap how much brand-new text you may send in a short burst — text they have not already cached from earlier turns. This allowance refills over time. When it is used up, new requests wait for it to refill instead of being rejected.",
        { size: 11, color: "text-base", opacity: 0.6, lineHeight: 16, wrap: true, mb: 4 },
      ),
    )
    for (const providerID of Object.keys(current.tokens)) {
      const token = current.tokens[providerID]
      children.push(
        ui.frame(
          {
            key: `tokens:${providerID}`,
            direction: "col",
            w: "full",
            gap: 4,
            px: 8,
            py: 6,
            radius: 4,
            fill: ROW_FILL,
          },
          [
            ui.text(providerID, {
              size: 11,
              weight: "semibold",
              color: "text-base",
              opacity: 0.8,
            }),
          fieldRow(
            "Capacity",
            "Brand-new tokens that may be sent in one burst before requests have to wait. Use the provider's documented burst allowance, for example 500000.",
            `tokens:${providerID}:capacity`,
            token.capacity,
          ),
          fieldRow(
            "Refill per minute",
            "How many brand-new tokens become available again each minute. Use the provider's documented refill rate, for example 500000 per minute.",
            `tokens:${providerID}:refillPerMinute`,
            token.refillPerMinute,
          ),
          fieldRow(
            "Safety factor",
            "How much to over-estimate a request before charging it. 1.1 adds a 10% margin, so the allowance is reached slightly early rather than exceeded.",
            `tokens:${providerID}:safetyFactor`,
            token.safetyFactor,
          ),
        ]),
      )
    }

    children.push(configTitle("Admission"))
    children.push(
      ui.text(
        "These decide how many requests run at once and in what order waiting ones are served. The context cap matters most for big fan-outs: it counts the full prompt of every running request, not just the new text, so many long conversations at once can overload a provider even when the request count is within its limit.",
        { size: 11, color: "text-base", opacity: 0.6, lineHeight: 16, wrap: true, mb: 4 },
      ),
    )
    children.push(
      fieldRow(
        "Context in flight (tokens)",
        "The sum of the full prompts of all running requests. A request waits if sending it would push that total over this number. 0 turns the cap off.",
        "scheduler:contextCapacity",
        current.scheduler.contextCapacity,
      ),
      fieldRow(
        "Context ceiling (tokens)",
        "The largest value the context cap above may grow back to after a stall. The cap shrinks only when the breaker opens, then grows back in quarters on clean completions. 0 keeps the cap fixed at the value above.",
        "scheduler:contextCeiling",
        current.scheduler.contextCeiling,
      ),
      fieldRow(
        "Reserve share",
        "The part of the token budget that small requests may not use, so a large request is not blocked by a stream of small ones. 0.25 keeps 25% free.",
        "scheduler:reserveShare",
        current.scheduler.reserveShare,
      ),
      fieldRow(
        "Small-request share",
        "A request whose cost is at most this fraction of the budget counts as small and must leave the reserve alone. Anything larger may use the reserve.",
        "scheduler:smallShare",
        current.scheduler.smallShare,
      ),
      fieldRow(
        "Queue aging (ms)",
        "After this many milliseconds a waiting request stops respecting the reserve and the context cap, so a large request cannot be blocked forever by smaller ones. 0 disables the window: a waiting request keeps respecting both.",
        "scheduler:agingMs",
        current.scheduler.agingMs,
      ),
      fieldRow(
        "Queue deadline (ms)",
        "How long a request may wait in the local queue before the plugin gives up and reports a queue timeout. 0 waits as long as needed. The local deadline and the relay queue deadline below share one budget: when both are positive their sum must be strictly less than the client's 300000 ms header timeout, so a request queued at both legs still gets a named refusal instead of being killed at the client.",
        "scheduler:queueDeadlineMs",
        current.scheduler.queueDeadlineMs,
      ),
      fieldRow(
        "Relay queue deadline (ms)",
        "The relay's configured queue deadline, budgeted together with the local queue deadline above: when both are positive their sum must be strictly less than the client's 300000 ms header timeout, so the two waits still fit inside it. 0 means no relay queue or an unknown relay deadline.",
        "scheduler:relayQueueDeadlineMs",
        current.scheduler.relayQueueDeadlineMs,
      ),
      fieldRow(
        "Auxiliary lease (ms)",
        "How long a title, compaction, or generate request may hold a slot with no response before the plugin frees it. The value must be at least 300000 ms, the client's header timeout, so a request the client still considers alive is never freed; a shorter value is rejected.",
        "scheduler:auxiliaryLeaseMs",
        current.scheduler.auxiliaryLeaseMs,
      ),
    )

    children.push(configTitle("Circuit breaker"))
    children.push(
      ui.text(
        "If a provider accepts a request but never answers, every request would sit until it times out and the queue would keep growing. The breaker notices repeated silent failures and stops sending new requests for a while, so the queue stays small and you see the problem quickly.",
        { size: 11, color: "text-base", opacity: 0.6, lineHeight: 16, wrap: true, mb: 4 },
      ),
    )
    children.push(
      fieldRow(
        "Stalls before opening",
        "How many failed attempts in a row, with no response at all, open the breaker. 3 gives the provider three chances.",
        "scheduler:breaker:threshold",
        current.scheduler.breaker.threshold,
      ),
      fieldRow(
        "Cooldown (ms)",
        "How long the breaker stays open. After this, one test request is allowed: if it succeeds the breaker closes, if it stalls the breaker reopens.",
        "scheduler:breaker:cooldownMs",
        current.scheduler.breaker.cooldownMs,
      ),
      ui.row({ key: "breaker:mode", w: "full", gap: 10, align: "start", py: 3 }, [
        ui.col({ grow: 1, minW: 0, gap: 1 }, [
          ui.text("When open", { size: 12, color: "text-base", opacity: 0.85 }),
          ui.text(
            "fail fast: new requests are rejected immediately, so you notice the outage now. wait: they stay queued and resume when the cooldown ends.",
            {
              size: 11,
              color: "text-base",
              opacity: 0.55,
              lineHeight: 15,
              wrap: true,
            },
          ),
        ]),
        ui.select({
          value: current.scheduler.breaker.mode,
          w: 160,
          options: [
            { value: "fail", label: "fail fast" },
            { value: "wait", label: "wait for cooldown" },
          ],
          onChange: (event) => setConfigField(["scheduler", "breaker", "mode"], event.value),
        }),
      ]),
    )

    children.push(configTitle("Subagents"))
    children.push(
      ui.text(
        "A guard on how many live child-session permits exist at once, for host load and cost — not a model-request limit. A child waiting for a tool holds a permit but no provider slot, so a ceiling near the provider's concurrency throttles the fan-out below what the provider allows and adds a second queue. Set it well above the provider maximum, or leave it at 0 to turn the guard off. The live, active, and permit counts are reported either way when the guard is on.",
        { size: 11, color: "text-base", opacity: 0.6, lineHeight: 16, wrap: true, mb: 4 },
      ),
      fieldRow(
        "Live child permits",
        "A runaway guard, not a concurrency limit. A child running a tool holds a permit here but not against the provider. 0 turns the guard off.",
        "subagents:max",
        current.subagents.max,
      ),
      checkRow(
        "Host-aware ceiling",
        "When on, the machine's one-minute load average lowers the permit ceiling above, so a busy machine admits fewer launches than the maximum permits. When off, the maximum always applies.",
        current.subagents.hostAware,
        (checked) => setConfigField(["subagents", "hostAware"], checked),
      ),
    )

    children.push(configTitle("Behaviour"))
    children.push(
      checkRow(
        "Adaptive request width",
        "When on, the number of concurrent requests is halved after a capacity failure (a concurrency 429, a transport failure, or a 5xx) and raised by one after four successful requests in a row. A burst-protection 429 pauses the token bucket instead. When off, the provider maximum above is always used.",
        current.adaptive,
        (checked) => setConfigField(["adaptive"], checked),
      ),
    )

    const disabled = saving || saveDisabled(lastResult)
    children.push(
      ui.row({ key: "actions", w: "full", gap: 10, align: "center", mt: 10 }, [
        ui.button({
          text: saving ? "Saving…" : "Save",
          variant: "neutral",
          disabled,
          onPress: () => {
            void saveConfig()
          },
        }),
        notice
          ? ui.text(notice, {
              size: 12,
              color: "text-base",
              opacity: 0.8,
              wrap: true,
              grow: 1,
            })
          : null,
      ]),
    )
    for (let index = 0; index < configErrors.length; index += 1) {
      children.push(
        ui.text(configErrors[index], {
          key: `error:${index}`,
          size: 12,
          color: ERROR_COLOR,
          wrap: true,
        }),
      )
    }
    return children
  }

  function renderDialog() {
    function tabButton(label, id) {
      const active = tab === id
      return ui.frame(
        {
          key: `tab:${id}`,
          direction: "row",
          px: 12,
          py: 6,
          cursor: "pointer",
          role: "tab",
          label,
          border: active ? "text-base" : TRANSPARENT,
          borderSides: [0, 0, 2, 0],
          onPress: () => {
            tab = id
            notify()
          },
        },
        [
          ui.text(label, {
            size: 12,
            weight: "semibold",
            color: "text-base",
            opacity: active ? 1 : 0.55,
            noWrap: true,
          }),
        ],
      )
    }
    const tabs = ui.frame(
      {
        key: "tabs",
        direction: "row",
        gap: 4,
        mb: 10,
        border: RULE,
        borderSides: [0, 0, 1, 0],
      },
      [tabButton("Queue", "queue"), tabButton("Config", "config")],
    )
    const body = tab === "queue" ? renderStatusBody() : renderConfig()
    return ui.col({ w: "full", h: "full", minH: 0, gap: 0 }, [
      ui.dialogHeader({ title: "Concurrency", wrapTitle: false }),
      tabs,
      ui.col({ key: "body", grow: 1, minH: 0, gap: 2, scrollY: true }, body),
    ])
  }

  ctx.AddSlot({
    id: "bar",
    at: "window.bottom",
    render: () => renderBar(),
  })

  ctx.AddDialog({
    id: "concurrency",
    title: "Concurrency",
    size: "x-large",
    render: () => renderDialog(),
    onDismiss: stopDialogPolling,
  })

  void pollSummary()
  barTimer = setInterval(() => {
    void pollSummary()
  }, POLL_MS)

  const changedEvents =
    typeof server.OnEvent === "function"
      ? server.OnEvent("rpc.request-concurrency-queue.changed", { server: "local" })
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
    stopDialogPolling()
  })
})
