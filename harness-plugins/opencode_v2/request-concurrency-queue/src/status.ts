import type {
  BlockedCounts,
  ProviderStatus,
  QueueGate,
  SessionDetail,
  StatusSnapshot,
  Summary,
  TransitionKind,
  TransitionRecord,
} from "./rpc.js"
import type { SubagentStatus } from "./subagents.js"

/** One provider row as the dialog renders it. */
export interface ProviderRow {
  readonly providerID: string
  readonly active: number
  readonly queued: number
  /** The effective maximum, which adaptive control may lower and raise. */
  readonly max: number
  /** The configured maximum that adaptive control never exceeds. */
  readonly ceiling: number
  /** Distinct sessions holding a slot right now. */
  readonly sessions: number
  /** Active plus queued, the dialog's combined load count. */
  readonly total: number
  /** `active/max`, the bar's in-flight slot count. */
  readonly slotLabel: string
  /** `+queued` when anything waits, otherwise an empty string. */
  readonly queueLabel: string
  /** The bar item's tooltip: slot use, session count, waiters, and tokens. */
  readonly title: string
  /** Utilization as a whole-percent string, e.g. `50%`. */
  readonly utilization: string
  /** Demand as a whole-percent string, e.g. `75%`. */
  readonly demand: string
  /** CSS color for the active count and utilization, by `active / max`. */
  readonly utilizationColor: string
  /**
   * CSS color for the combined count, the queued count, and demand, by
   * `(active + queued) / max`.
   */
  readonly demandColor: string
  /** Whole tokens the new-context bucket holds. */
  readonly tokensAvailable: number
  /** The bucket's capacity; 0 when the provider has no token budget. */
  readonly tokensCapacity: number
  /** Epoch milliseconds until which a `Retry-After` pauses requests; 0 when not paused. */
  readonly tokensPausedUntil: number
  /** Which gate each waiting request is blocked on. */
  readonly blocked: BlockedCounts
  /** Compact `ctx 2 · budget 1` label, or an empty string when nothing waits. */
  readonly blockedLabel: string
  /** Compact `available / capacity` label, or an empty string when there is no budget. */
  readonly tokensLabel: string
  /**
   * CSS color for the token count, by the remaining share mapped onto the load
   * scale: `loadColor((1 - available / capacity) * 300)`, dark green when the
   * bucket is full and dark red when it is empty.
   */
  readonly tokensColor: string
}

/**
 * The load scale's eight anchor points: dark green at zero, light green at
 * 100%, light yellow at 150%, orange at 200%, light red at 250%, dark red at
 * 300%, dark pink at 350%, and magenta at 400% and beyond. Between anchors the
 * color is interpolated, so a row warms up as its load climbs instead of
 * snapping between bands. Past dark red the hue keeps falling below zero —
 * dark pink at -24 is 336°, magenta at -40 is 320° — so interpolation travels
 * the short way around the wheel instead of jumping back through green.
 */
const LOAD_ANCHORS = [
  { percent: 0, hue: 145, saturation: 60, lightness: 28 },
  { percent: 100, hue: 120, saturation: 60, lightness: 60 },
  { percent: 150, hue: 60, saturation: 85, lightness: 70 },
  { percent: 200, hue: 32, saturation: 95, lightness: 55 },
  { percent: 250, hue: 12, saturation: 90, lightness: 68 },
  { percent: 300, hue: 0, saturation: 70, lightness: 35 },
  { percent: 350, hue: -24, saturation: 75, lightness: 42 },
  { percent: 400, hue: -40, saturation: 70, lightness: 30 },
] as const

/**
 * The color for a load percentage on the dark-green-to-magenta scale. A value
 * below zero or one that is not a number reads as no load; a value at or past
 * 400% holds the magenta anchor.
 */
export function loadColor(percent: number): string {
  const value = Number.isFinite(percent) ? Math.max(0, percent) : 0
  const last = LOAD_ANCHORS[LOAD_ANCHORS.length - 1]
  if (value >= last.percent) return anchorColor(last)
  for (let index = 1; index < LOAD_ANCHORS.length; index += 1) {
    const lower = LOAD_ANCHORS[index - 1]
    const upper = LOAD_ANCHORS[index]
    if (value > upper.percent) continue
    const progress = (value - lower.percent) / (upper.percent - lower.percent)
    return `hsl(${Math.round(lerp(lower.hue, upper.hue, progress))} ${Math.round(
      lerp(lower.saturation, upper.saturation, progress),
    )}% ${Math.round(lerp(lower.lightness, upper.lightness, progress))}%)`
  }
  return anchorColor(last)
}

function anchorColor(anchor: (typeof LOAD_ANCHORS)[number]): string {
  return `hsl(${anchor.hue} ${anchor.saturation}% ${anchor.lightness}%)`
}

function lerp(from: number, to: number, progress: number): number {
  return from + (to - from) * progress
}

/** The `location` option the status RPC accepts, selecting the routed instance. */
export interface StatusCallOptions {
  readonly location?: { readonly directory: string }
}

/**
 * The part of a routed server's RPC client that status reads. It mirrors
 * `client.rpc(statusRpc)` without pulling the GUI bundle into this module.
 */
export interface StatusClient {
  status(input: unknown, options?: StatusCallOptions): Promise<StatusSnapshot>
  /** The bar's compact view: provider rows and the subagent line, without the feed. */
  summary(input: unknown, options?: StatusCallOptions): Promise<Summary>
  readonly events: {
    on(name: "changed", handler: () => void | Promise<void>): () => void
  }
}

/** How `subscribeStatus` reads and refreshes the shared snapshot. */
export interface SubscribeStatusOptions {
  /**
   * The mounted session's workspace directory, sent as the RPC location so the
   * call reaches that location's instance. The shared store makes every
   * instance return the same snapshot.
   */
  readonly directory?: string
  /** How often to refetch even without a `changed` event. */
  readonly refetchIntervalMs?: number
  /** Which server method to read: the bar's summary or the dialog's full snapshot. */
  readonly method?: "status" | "summary"
  /** How long `changed` events coalesce into one refetch. */
  readonly coalesceWindowMs?: number
}

/** Slow refetch that recovers a snapshot when a `changed` event was missed. */
export const DEFAULT_REFETCH_INTERVAL_MS = 5000

/** A burst of transitions refetches at most once per this window. */
export const COALESCE_WINDOW_MS = 500

/** Turns one provider's snapshot record into its rendered row. */
export function providerRow(provider: ProviderStatus): ProviderRow {
  const tokens = provider.tokensCapacity
  const gates = blockedLabel(provider.blocked)
  const sessions = provider.sessions ?? 0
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
    blockedLabel: blockedLabel(provider.blocked),
    tokensLabel:
      tokens === 0
        ? ""
        : `${formatTokens(provider.tokensAvailable)} / ${formatTokens(tokens)}`,
    tokensColor: tokens === 0 ? "" : loadColor((1 - provider.tokensAvailable / tokens) * 300),
  }
}

/** The last path segment of a project directory, without pulling in `node:path`. */
function directoryName(directory: string | undefined): string {
  if (!directory) return ""
  const parts = directory.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? ""
}

/** A session ID's leading characters, for a row whose title is unknown. */
function shortSessionID(sessionID: string): string {
  return sessionID.replace(/^ses_/, "").slice(0, 8)
}

/**
 * The bar item's tooltip. It names the in-flight requests, how many sessions
 * they come from, what waits behind them, and the provider's token allowance,
 * so a count that spans the whole server process explains itself.
 */
function barTitle(provider: ProviderStatus, sessions: number, gates: string): string {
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

/** A compact label naming the gates that hold waiting requests back. */
export function blockedLabel(blocked: BlockedCounts): string {
  const parts: string[] = []
  if (blocked.slots > 0) parts.push(`slots ${blocked.slots}`)
  if (blocked.context > 0) parts.push(`context ${blocked.context}`)
  if (blocked.budget > 0) parts.push(`budget ${blocked.budget}`)
  if (blocked.breaker > 0) parts.push(`breaker ${blocked.breaker}`)
  if (blocked.draining > 0) parts.push(`draining ${blocked.draining}`)
  return parts.join(" · ")
}

/** The fan-out gate's state as one compact line, or undefined when it is off. */
export interface SubagentRow {
  readonly live: number
  /** Live children currently calling the model; the rest are running a tool. */
  readonly calling: number
  readonly queued: number
  readonly max: number
  readonly capacity: number
  readonly label: string
}

/** Turns the snapshot's subagent block into its rendered line. */
export function subagentRow(status: SubagentStatus | undefined): SubagentRow | undefined {
  if (!status) return undefined
  const ceiling = status.capacity < status.max ? `${status.capacity} of ${status.max}` : String(status.max)
  const calling = status.calling ?? 0
  // The child count and the ceiling count different things: `max` and
  // `capacity` bound live permits, while `live` counts the child sessions that
  // hold them, so the two are never rendered as one ratio.
  const children = status.live === 1 ? "1 child" : `${status.live} children`
  return {
    live: status.live,
    calling,
    queued: status.queued,
    max: status.max,
    capacity: status.capacity,
    label: `${children} · ${ceiling} permit ceiling · ${calling} calling${
      status.queued > 0 ? ` · ${status.queued} waiting` : ""
    }`,
  }
}

/** Formats a token count compactly, e.g. `400k` or `1.2m`. */
export function formatTokens(tokens: number): string {
  const value = Number.isFinite(tokens) ? Math.max(0, tokens) : 0
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`
  // Rounding first would turn 999,500–999,999 into `1000k`; those values round
  // to the next unit instead.
  if (value >= 999_500) return "1m"
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`
  return String(Math.round(value))
}

/** Turns every provider in a snapshot into its rendered row, in snapshot order. */
export function providerRows(snapshot: StatusSnapshot): ProviderRow[] {
  return snapshot.providers.map((provider) => providerRow(provider))
}

/** The newest transitions the dialog renders; the store keeps more history. */
export const PANEL_TRANSITION_LIMIT = 60

/** One recent transition as the dialog renders it. */
export interface TransitionRow {
  /** Local clock time, `HH:MM:SS`. */
  readonly time: string
  readonly providerID: string
  readonly kind: TransitionKind
  readonly sessionID: string
  /** The session's title, or its short ID when the runtime could not be read. */
  readonly sessionLabel: string
  /** The session's agent, or an empty string when it could not be resolved. */
  readonly agent: string
  /** The session's project directory name, or an empty string when unknown. */
  readonly project: string
  /** A short reason for a `queued` row, or an empty string for every other kind. */
  readonly reason: string
  readonly active: number
  readonly queued: number
}

/** The short label each queue gate renders in the reason cell. */
const QUEUE_GATE_LABELS: Record<QueueGate, string> = {
  slots: "slots full",
  context: "context cap",
  budget: "token budget",
  breaker: "breaker open",
  draining: "draining",
}

/**
 * Turns the snapshot's recent transitions into rendered rows, newest first.
 * The rendered window is capped so a long history scrolls instead of growing
 * the dialog without bound.
 */
export function transitionRows(
  snapshot: StatusSnapshot,
  limit = PANEL_TRANSITION_LIMIT,
): TransitionRow[] {
  // `slice(-0)` returns the whole array, so a non-positive window must return
  // no rows rather than every transition.
  if (limit <= 0) return []
  const details = new Map((snapshot.sessionDetails ?? []).map((detail) => [detail.sessionID, detail]))
  return snapshot.transitions
    .slice(-limit)
    .reverse()
    .map((transition) => transitionRow(transition, details.get(transition.sessionID)))
}

/**
 * Turns one transition record into its rendered row. The session column carries
 * the session's name, because a row is where the dialog explains which session
 * a transition belongs to; the ID stays in the row for matching.
 */
export function transitionRow(
  transition: TransitionRecord,
  detail?: SessionDetail,
): TransitionRow {
  const reason = transition.kind === "queued" && transition.reason ? QUEUE_GATE_LABELS[transition.reason] : ""
  return {
    time: formatClock(transition.timestamp),
    providerID: transition.providerID,
    kind: transition.kind,
    sessionID: transition.sessionID,
    sessionLabel: detail?.title?.trim() || shortSessionID(transition.sessionID),
    agent: detail?.agent ?? "",
    project: directoryName(detail?.directory),
    reason,
    active: transition.active,
    queued: transition.queued,
  }
}

/**
 * Reads a fresh payload, then refetches when the server signals a `changed`
 * event and on a slow interval. The returned function is that registration's
 * unsubscribe function.
 *
 * `changed` events coalesce: a burst schedules at most one refetch per
 * `coalesceWindowMs`, so a handoff of two records costs one call. The newest
 * response wins, so an out-of-order response cannot overwrite a fresher one.
 *
 * A successful fetch delivers a `StatusSnapshot`, or the bar's `Summary` when
 * `method` is `"summary"`. A rejected fetch delivers `null`, so the bar reports
 * that status is unavailable instead of leaving stale or zeroed rows on screen;
 * a later successful fetch restores the rows. On the summary path an unchanged
 * payload is not delivered again, so the bar does not re-render; a `null`
 * delivery resets that comparison, so recovery always delivers.
 */
export function subscribeStatus<T = StatusSnapshot>(
  getClient: () => StatusClient,
  onChange: (snapshot: T | null) => void,
  options: SubscribeStatusOptions = {},
): () => void {
  const client = getClient()
  const method = options.method ?? "status"
  const interval = options.refetchIntervalMs ?? DEFAULT_REFETCH_INTERVAL_MS
  const window = options.coalesceWindowMs ?? COALESCE_WINDOW_MS
  const dedupe = method === "summary"
  let cancelled = false
  let latest = 0
  let baseline: string | null = null
  let coalescing: ReturnType<typeof setTimeout> | undefined

  const read = async (): Promise<T> => {
    const call = locationOption(options.directory)
    return (method === "summary" ? await client.summary({}, call) : await client.status({}, call)) as T
  }

  const deliver = (payload: T | null): void => {
    if (payload === null) {
      baseline = null
      onChange(null)
      return
    }
    if (dedupe) {
      const key = barKey(payload)
      if (key === baseline) return
      baseline = key
    }
    onChange(payload)
  }

  const publish = async (): Promise<void> => {
    const request = ++latest
    let payload: T
    try {
      payload = await read()
    } catch {
      // A failed fetch reports the outage; the next event or interval retries.
      if (!cancelled && request === latest) deliver(null)
      return
    }
    // A response older than the newest one started must not overwrite it.
    if (!cancelled && request === latest) deliver(payload)
  }

  void publish()
  const unsubscribe = client.events.on("changed", () => {
    if (coalescing) return
    coalescing = setTimeout(() => {
      coalescing = undefined
      void publish()
    }, window)
  })
  const timer = setInterval(() => {
    void publish()
  }, interval)
  return () => {
    cancelled = true
    clearInterval(timer)
    if (coalescing) {
      clearTimeout(coalescing)
      coalescing = undefined
    }
    unsubscribe()
  }
}

/**
 * The bar's rendered state as a stable string: the provider rows it reads and
 * the subagent line. Comparing this excludes a non-displayed live countdown
 * such as `breakerRetryAfterMs`, so an unchanged poll does not re-render.
 */
function barKey(payload: unknown): string {
  const summary = payload as Summary
  return JSON.stringify({
    providers: summary.providers.map(providerRow),
    subagents: subagentRow(summary.subagents) ?? null,
  })
}

function locationOption(directory: string | undefined): StatusCallOptions | undefined {
  return directory === undefined ? undefined : { location: { directory } }
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`
}

function formatClock(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (value: number): string => String(value).padStart(2, "0")
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}
