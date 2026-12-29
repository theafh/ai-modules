/**
 * The macro-loop desktop window half, written for OpenCode Desktop's
 * Psychoscript GUI contract (plugin.toml + plain JavaScript).
 *
 * It registers one window-bottom bar and one dialog. The bar polls the server's
 * compact `summary` RPC every five seconds and shows the active run count with a
 * health indicator: green when every active run is live, amber when any is
 * stalled or unregistered, and red with `Status unavailable` when the fetch
 * fails. Clicking the bar opens the flyout dialog, which polls `runs` and each
 * visible run's own `stats` under that run's repository, renders the row fields
 * the `runs` payload computes, and refreshes on the `rpc.macro-loop.changed`
 * event with the poll kept as fallback. Each row expands into an inline detail
 * view that reads the run's `status` snapshot (including parked question
 * payloads) and offers its pause/resume/stop/answer/requeue controls.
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

/**
 * Fills each row's statistics slot from its own `stats` call. A terminal row is
 * skipped while the finished runs are collapsed, so its stats are never fetched
 * until the operator shows them.
 */
async function fillFlyoutRows(server, rows, includeFinished) {
  return Promise.all(
    (Array.isArray(rows) ? rows : []).map(async (row) => {
      if (row.terminal && !includeFinished) return { ...row, stats: NO_STATS }
      let result
      try {
        result = await callRpc(server, "stats", { run: row.runId, repo: row.repo })
      } catch {
        result = { error: "unavailable" }
      }
      return { ...row, stats: result && "text" in result ? result.summary : NO_STATS }
    }),
  )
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

  let summary = null
  let loaded = false
  let rows = []
  let flyoutLoaded = false
  let flyoutUnavailable = false
  let showFinished = false
  let expandedRunId = null
  let detail = null
  let detailLoaded = false
  let detailUnavailable = false
  let detailError = null
  let confirmStopFor = null
  let barTimer = null
  let flyoutTimer = null
  let changedTimer = null
  let latestSummary = 0
  let latestFlyout = 0
  let latestDetail = 0

  const notify = () => redraw.Fire()

  function scheduleChangedRefetch() {
    if (changedTimer !== null) return
    changedTimer = setTimeout(() => {
      changedTimer = null
      void pollSummary()
      if (dialogs.IsOpen("flyout")) void pollFlyout()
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
      const nextRows = await fillFlyoutRows(server, payload.rows, showFinished)
      if (request !== latestFlyout) return
      rows = nextRows
      flyoutUnavailable = false
      flyoutLoaded = true
      detailError = null
      notify()
      if (expandedRunId !== null) {
        const expanded = rows.find((row) => row.runId === expandedRunId)
        if (expanded) void loadDetail(expanded)
      }
    } catch {
      if (request !== latestFlyout) return
      flyoutUnavailable = true
      flyoutLoaded = true
      notify()
    }
  }

  async function loadDetail(row) {
    const request = ++latestDetail
    try {
      const result = await callRpc(server, "status", { run: row.runId, repo: row.repo })
      if (request !== latestDetail) return
      if (
        result &&
        typeof result === "object" &&
        typeof result.error === "string" &&
        result.id === undefined
      ) {
        detail = null
        detailUnavailable = true
      } else {
        detail = result
        detailUnavailable = false
      }
      detailLoaded = true
      notify()
    } catch {
      if (request !== latestDetail) return
      detail = null
      detailUnavailable = true
      detailLoaded = true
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
    showFinished = false
    expandedRunId = null
    detail = null
    detailLoaded = false
    detailUnavailable = false
    detailError = null
    confirmStopFor = null
    notify()
    dialogs.Open("flyout")
    void pollFlyout()
    stopFlyoutPolling()
    flyoutTimer = setInterval(() => {
      if (dialogs.IsOpen("flyout")) void pollFlyout()
      else stopFlyoutPolling()
    }, POLL_MS)
  }

  function toggleRow(row) {
    if (expandedRunId === row.runId) {
      expandedRunId = null
      detail = null
      detailLoaded = false
      detailUnavailable = false
      detailError = null
      confirmStopFor = null
      notify()
      return
    }
    expandedRunId = row.runId
    detail = null
    detailLoaded = false
    detailUnavailable = false
    detailError = null
    confirmStopFor = null
    notify()
    void loadDetail(row)
  }

  function toggleShowFinished() {
    showFinished = !showFinished
    notify()
    void pollFlyout()
  }

  async function runControl(row, method, input) {
    detailError = null
    confirmStopFor = null
    try {
      const result = await callRpc(server, method, input)
      if (result && typeof result === "object" && result.ok === false) {
        detailError = result.error || `${method} failed`
        notify()
        return
      }
      detailError = null
      await pollFlyout()
      notify()
    } catch (error) {
      detailError = error && error.message ? error.message : String(error)
      notify()
    }
  }

  function answerQuestion(row, step, text) {
    return runControl(row, "answer", {
      run: row.runId,
      step,
      text,
      repo: row.repo,
    })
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
    const expanded = expandedRunId === row.runId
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
        role: "button",
        label: `Run ${row.runId}`,
        help: expanded ? "Collapse run details" : "Expand run details",
        onPress: () => toggleRow(row),
      },
      [
        bodyCell(row.runId, {
          grow: 1,
          size: 12,
          weight: "semibold",
          help: row.runId,
        }),
        bodyCell(row.repo, {
          grow: 1.3,
          size: 12,
          opacity: 0.75,
          help: row.repo,
        }),
        bodyCell(row.liveness, {
          grow: 0.7,
          size: 12,
          tabular: true,
          noWrap: true,
          help: row.liveness,
        }),
        bodyCell(row.label, {
          grow: 0.9,
          size: 12,
          tabular: true,
          noWrap: true,
          help: row.label,
        }),
        bodyCell(row.position, {
          grow: 1.1,
          size: 12,
          tabular: true,
          noWrap: true,
          help: row.position,
        }),
        bodyCell(row.verb, {
          grow: 1.3,
          size: 12,
          tabular: true,
          noWrap: true,
          help: row.verb,
        }),
        bodyCell(row.workItem, {
          grow: 0.8,
          size: 12,
          noWrap: true,
          help: row.workItem,
        }),
        bodyCell(row.budget, {
          grow: 1.5,
          size: 11,
          tabular: true,
          help: row.budget,
        }),
        bodyCell(row.tokens, {
          grow: 0.7,
          size: 11,
          tabular: true,
          noWrap: true,
          help: row.tokens,
        }),
        bodyCell(row.question, {
          grow: 0.9,
          size: 12,
          noWrap: true,
          help: row.question,
        }),
        bodyCell(row.heartbeatAge, {
          grow: 0.6,
          size: 12,
          tabular: true,
          noWrap: true,
          help: row.heartbeatAge,
        }),
        bodyCell(row.stats, {
          grow: 1.4,
          size: 11,
          mono: true,
          help: row.stats,
        }),
        bodyCell(row.hint || "", {
          grow: 1.6,
          size: 12,
          opacity: 0.75,
          help: row.hint || undefined,
        }),
      ],
    )
  }

  function controlButton(text, key, onPress, variant) {
    return ui.button({ key, text, variant: variant || "neutral", onPress })
  }

  function renderQuestion(row, question) {
    const step = question.step || question.id
    const isAnswerTarget = row.controls.answerStep === step || row.controls.answerStep === question.id
    const options = Array.isArray(question.options) ? question.options : []
    const children = [
      ui.text(question.text, {
        key: `question-text:${row.runId}:${step}`,
        size: 12,
        color: "text-base",
        wrap: true,
      }),
    ]
    if (options.length > 0) {
      if (isAnswerTarget) {
        for (const option of options) {
          children.push(
            controlButton(
              option,
              `answer-option:${row.runId}:${step}:${option}`,
              () => void answerQuestion(row, step, option),
              "neutral",
            ),
          )
        }
      } else {
        children.push(
          ui.text(`Options: ${options.join(", ")}`, {
            key: `question-options:${row.runId}:${step}`,
            size: 11,
            color: "text-base",
            opacity: 0.75,
          }),
        )
      }
    }
    if (question.default !== undefined && question.default !== null) {
      children.push(
        ui.text(`Default: ${question.default}`, {
          key: `question-default:${row.runId}:${step}`,
          size: 11,
          color: "text-base",
          opacity: 0.75,
        }),
      )
    }
    if (question.context !== undefined && question.context !== "") {
      children.push(
        ui.text(`Context: ${question.context}`, {
          key: `question-context:${row.runId}:${step}`,
          size: 11,
          color: "text-base",
          opacity: 0.75,
          wrap: true,
        }),
      )
    }
    if (isAnswerTarget && options.length === 0) {
      const editorKey = `answer:${row.runId}:${step}`
      children.push(
        ui.field({
          key: editorKey,
          editor: editor(editorKey, ""),
          w: 240,
          size: "small",
          onSubmit: () => notify(),
        }),
        controlButton(
          "Answer",
          `answer-submit:${row.runId}:${step}`,
          () => void answerQuestion(row, step, editor(editorKey, "").Text()),
          "primary",
        ),
      )
    }
    return ui.col(
      { key: `question:${row.runId}:${step}`, w: "full", gap: 4, px: 8, py: 4 },
      children,
    )
  }

  function renderDetail(row) {
    const controls = row.controls || {}
    const buttons = []
    if (controls.pause) {
      buttons.push(
        controlButton("Pause", `pause:${row.runId}`, () =>
          void runControl(row, "pause", { run: row.runId, repo: row.repo }),
        ),
      )
    }
    if (controls.resume) {
      buttons.push(
        controlButton("Resume", `resume:${row.runId}`, () =>
          void runControl(row, "resume", { run: row.runId, repo: row.repo }),
        ),
      )
    }
    if (controls.stop) {
      if (confirmStopFor === row.runId) {
        buttons.push(
          ui.text(`Stop run ${row.runId}?`, {
            key: `confirm-stop-text:${row.runId}`,
            size: 12,
            color: "text-base",
          }),
          controlButton(
            "Confirm stop",
            `confirm-stop:${row.runId}`,
            () => void runControl(row, "stop", { run: row.runId, repo: row.repo }),
            "danger",
          ),
          controlButton("Cancel", `cancel-stop:${row.runId}`, () => {
            confirmStopFor = null
            notify()
          }),
        )
      } else {
        buttons.push(
          controlButton("Stop", `stop:${row.runId}`, () => {
            confirmStopFor = row.runId
            notify()
          }),
        )
      }
    }
    if (controls.requeueStep !== null && controls.requeueStep !== undefined) {
      buttons.push(
        controlButton("Requeue", `requeue:${row.runId}`, () =>
          void runControl(row, "requeue", {
            run: row.runId,
            step: controls.requeueStep,
            repo: row.repo,
          }),
        ),
      )
    }

    const children = [
      ui.text(`Detail · ${row.runId}`, {
        key: `detail-title:${row.runId}`,
        size: 12,
        weight: "semibold",
        color: "text-base",
      }),
    ]
    if (buttons.length > 0) {
      children.push(ui.row({ key: `controls:${row.runId}`, w: "full", gap: 8, align: "center", px: 8 }, buttons))
    }
    if (detailError !== null) {
      children.push(
        ui.text(detailError, {
          key: `control-error:${row.runId}`,
          size: 11,
          color: "#dd3c3c",
          wrap: true,
          px: 8,
        }),
      )
    }
    if (!detailLoaded) {
      children.push(
        ui.text("Loading detail…", {
          key: `detail-loading:${row.runId}`,
          size: 11,
          color: "text-base",
          opacity: 0.65,
          px: 8,
        }),
      )
    } else if (detailUnavailable || detail === null) {
      children.push(
        ui.text(STATUS_UNAVAILABLE, {
          key: `detail-unavailable:${row.runId}`,
          size: 11,
          color: "text-base",
          opacity: 0.65,
          px: 8,
        }),
      )
    } else {
      const statusLine =
        detail.stopReason !== undefined
          ? `status ${detail.status} (${detail.stopReason})`
          : `status ${detail.status}`
      children.push(
        ui.text(statusLine, {
          key: `detail-status:${row.runId}`,
          size: 11,
          color: "text-base",
          opacity: 0.75,
          px: 8,
        }),
      )
      const questions = Array.isArray(detail.questions) ? detail.questions : []
      let answerRendered = false
      for (const question of questions) {
        const step = question.step || question.id
        if (controls.answerStep === step || controls.answerStep === question.id) {
          answerRendered = true
        }
        children.push(renderQuestion(row, question))
      }
      if (controls.answerStep !== null && controls.answerStep !== undefined && !answerRendered) {
        children.push(
          renderQuestion(row, {
            id: controls.answerStep,
            step: controls.answerStep,
            text: `Open question ${controls.answerStep}`,
            context: "",
          }),
        )
      }
    }
    return ui.col(
      {
        key: `detail:${row.runId}`,
        w: "full",
        gap: 6,
        px: 8,
        py: 8,
        fill: ROW_FILL,
        radius: 4,
        border: RULE,
      },
      children,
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
      const visible = showFinished ? rows : rows.filter((row) => !row.terminal)
      const visibleNodes = []
      for (const row of visible) {
        visibleNodes.push(renderFlyoutRow(row))
        if (expandedRunId === row.runId) visibleNodes.push(renderDetail(row))
      }
      body = [
        ui.row({ key: "flyout-header", w: "full", gap: 10, px: 8, pb: 4, align: "center" }, [
          headerCell("Run", 1),
          headerCell("Repository", 1.3),
          headerCell("Liveness", 0.7),
          headerCell("Status", 0.9),
          headerCell("Position", 1.1),
          headerCell("Verb", 1.3),
          headerCell("Work item", 0.8),
          headerCell("Budget", 1.5),
          headerCell("Tokens", 0.7),
          headerCell("Questions", 0.9),
          headerCell("Heartbeat", 0.6),
          headerCell("Statistics", 1.4),
          headerCell("Recovery", 1.6),
        ]),
        ...visibleNodes,
        ...(visible.length === 0
          ? [
              ui.text("No active runs", {
                key: "no-active-runs",
                size: 12,
                color: "text-base",
                opacity: 0.65,
                px: 4,
                py: 8,
              }),
            ]
          : []),
        ui.row({ key: "flyout-toggle", w: "full", justify: "end", px: 4, py: 4 }, [
          controlButton(
            "Show finished",
            "toggle-show-finished",
            toggleShowFinished,
            showFinished ? "primary" : "neutral",
          ),
        ]),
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
