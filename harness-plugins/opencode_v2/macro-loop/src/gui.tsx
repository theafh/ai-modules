/**
 * The macro-loop desktop surface: a window-bottom bar showing the active run
 * count and a registry-derived health state, and a flyout listing each run's
 * id, repository, position, heartbeat age, liveness, per-verb statistics, and
 * recovery hint. Both poll; macro-loop emits no `changed` event, so a poll is
 * the only way the bar notices a run that went quiet.
 */

import { For, Show, createEffect, createSignal, onCleanup } from "solid-js"
import { Plugin, Slot, Style, usePlugin } from "@opencode/plugin/gui"
import { PANEL_STYLE } from "./panel-style.js"
import { macroRpc } from "./rpc.js"
import {
  STATUS_UNAVAILABLE,
  barStateFrom,
  flyoutRows,
  type MacroClient,
  type StatusFlyoutRow,
  type Summary,
} from "./summary.js"

/** How often the bar and the open flyout refetch. */
export const REFETCH_INTERVAL_MS = 5000

/**
 * Polls `read` immediately and every `intervalMs`, delivering each result to
 * `deliver` and a rejected fetch as `null`. The newest request wins, so an
 * out-of-order response cannot overwrite a fresher one. The returned function
 * stops the poll.
 */
export function startPolling<T>(
  read: () => Promise<T>,
  deliver: (value: T | null) => void,
  intervalMs = REFETCH_INTERVAL_MS,
): () => void {
  let cancelled = false
  let latest = 0
  const publish = async (): Promise<void> => {
    const request = ++latest
    try {
      const value = await read()
      if (!cancelled && request === latest) deliver(value)
    } catch {
      if (!cancelled && request === latest) deliver(null)
    }
  }
  void publish()
  const timer = setInterval(() => {
    void publish()
  }, intervalMs)
  return () => {
    cancelled = true
    clearInterval(timer)
  }
}

/**
 * The compact bar the window-bottom slot shows and the control that opens the
 * flyout. It renders the count line and health state `barStateFrom` derives, and
 * carries the health as `data-health` so the indicator reads from one attribute.
 */
export function StatusBarBody(props: { summary: Summary | null; onOpen: () => void }) {
  const state = () => barStateFrom(props.summary)
  return (
    <button
      type="button"
      class="macro-loop-bar"
      title="Open macro loop details"
      aria-label="Open macro loop details"
      data-health={state().health}
      on:click={() => props.onOpen()}
    >
      <span class="macro-loop-bar-label">Macro loop</span>
      <span class="macro-loop-bar-status">{state().text}</span>
    </button>
  )
}

/**
 * The flyout's presentational body. It renders each run's own fields and
 * statistics, and its hint when it has one; a `live` row's hint slot is empty.
 * Every cell that can truncate carries its full text as a native `title`, so a
 * hover reveals what the ellipsis hides. The hint carries no `title` when the
 * row has no hint, leaving the live row's empty slot attribute-free.
 */
export function StatusFlyoutBody(props: { rows: StatusFlyoutRow[] }) {
  return (
    <div class="macro-loop-flyout">
      <Show
        when={props.rows.length > 0}
        fallback={<div class="macro-loop-flyout-empty">No macro runs</div>}
      >
        <div class="macro-loop-flyout-header" aria-hidden="true">
          <span>Run</span>
          <span>Repository</span>
          <span>Liveness</span>
          <span>Position</span>
          <span>Heartbeat</span>
          <span>Statistics</span>
          <span>Recovery</span>
        </div>
        <For each={props.rows}>
          {(row) => (
            <div class="macro-loop-flyout-row" data-liveness={row.liveness}>
              <span class="macro-loop-flyout-run" title={row.runId}>
                {row.runId}
              </span>
              <span class="macro-loop-flyout-repo" title={row.repo}>
                {row.repo}
              </span>
              <span class="macro-loop-flyout-liveness" title={row.liveness}>
                {row.liveness}
              </span>
              <span class="macro-loop-flyout-position" title={row.position}>
                {row.position}
              </span>
              <span class="macro-loop-flyout-heartbeat" title={row.heartbeatAge}>
                {row.heartbeatAge}
              </span>
              <span class="macro-loop-flyout-stats" title={row.stats}>
                {row.stats}
              </span>
              <span class="macro-loop-flyout-hint" title={row.hint ?? undefined}>
                {row.hint ?? ""}
              </span>
            </div>
          )}
        </For>
      </Show>
    </div>
  )
}

/**
 * The flyout's fetching container. It takes the `macroRpc` client the bar
 * already resolved, reads `runs` for the structured report and each run's hint,
 * then fetches that run's own `stats` through `flyoutRows`. It re-polls while
 * open and renders `StatusFlyoutBody` with the rows.
 */
export function StatusFlyout(props: { client: MacroClient }) {
  const [rows, setRows] = createSignal<StatusFlyoutRow[]>([])
  const [loaded, setLoaded] = createSignal(false)
  const [unavailable, setUnavailable] = createSignal(false)

  createEffect(() => {
    const stop = startPolling(
      async () => {
        const payload = await props.client.runs({})
        return flyoutRows(props.client, payload.report, payload.hints)
      },
      (next) => {
        setUnavailable(next === null)
        setRows(next ?? [])
        setLoaded(true)
      },
    )
    onCleanup(stop)
  })

  return (
    <Show when={loaded()} fallback={<div class="macro-loop-flyout-unavailable">Loading…</div>}>
      <Show
        when={!unavailable()}
        fallback={<div class="macro-loop-flyout-unavailable">{STATUS_UNAVAILABLE}</div>}
      >
        <StatusFlyoutBody rows={rows()} />
      </Show>
    </Show>
  )
}

/**
 * The window-bottom bar. It reads the bar's compact summary from the built-in
 * server, so it shows the same state on Home as in a session, and stays hidden
 * until the first fetch settles, success or failure, so it never flashes empty
 * rows. A click opens the flyout in the app's dialog frame.
 */
export function StatusBar() {
  const ctx = usePlugin()
  const [summary, setSummary] = createSignal<Summary | null>(null)
  const [loaded, setLoaded] = createSignal(false)
  const [client, setClient] = createSignal<MacroClient | null>(null)

  createEffect(() => {
    // The registry is process-wide, so the built-in server serves the same
    // summary as any session.
    const servers = ctx.servers.list().map((id) => ctx.servers.get(id))
    const server = servers.find((candidate) => candidate?.builtin) ?? servers.find(Boolean)
    if (!server) return
    const macroClient = server.client.rpc(macroRpc) as unknown as MacroClient
    setClient(macroClient)
    const stop = startPolling(
      () => macroClient.summary({}),
      (next) => {
        // A rejected first poll still reveals, reporting the outage in red.
        setSummary(next)
        setLoaded(true)
      },
    )
    onCleanup(stop)
  })

  const open = () => {
    const macroClient = client()
    if (macroClient === null) return
    ctx.dialogs.open((dialog) => (
      <ctx.ui.Dialog
        title="Macro loop"
        size="x-large"
        footer={<ctx.ui.Button onClick={dialog.close}>Close</ctx.ui.Button>}
      >
        <StatusFlyout client={macroClient} />
      </ctx.ui.Dialog>
    ))
  }

  return (
    <Show when={loaded()}>
      <StatusBarBody summary={summary()} onOpen={open} />
    </Show>
  )
}

export default Plugin.define({
  setup(ctx) {
    ctx.add(Slot, { at: "window.bottom", render: () => <StatusBar /> })
    ctx.add(Style, PANEL_STYLE)
  },
})
