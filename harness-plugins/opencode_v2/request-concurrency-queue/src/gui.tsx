import { For, Show, createEffect, createSignal, onCleanup, type Accessor } from "solid-js"
import { Plugin, Slot, Style, usePlugin } from "@opencode/plugin/gui"
import { CONFIG_STYLE, PANEL_STYLE } from "./panel-style.js"
import {
  statusRpc,
  type ConfigSnapshot,
  type SaveResult,
  type StatusSnapshot,
  type Summary,
  type TokenConfig,
} from "./rpc.js"
import {
  providerRow,
  providerRows,
  subagentRow,
  subscribeStatus,
  transitionRows,
  type ProviderRow,
  type StatusClient,
  type SubagentRow,
  type TransitionRow,
} from "./status.js"

/** The text the bar and dialog show when the status fetch fails. */
export const STATUS_UNAVAILABLE = "Status unavailable"

/** The summary the bar shows before the first fetch resolves. */
const EMPTY_SUMMARY: Summary = { providers: [] }

/** What the status body shows: the outage notice, or the last delivered state. */
export interface StatusBodyState {
  readonly unavailable: boolean
  readonly rows: ProviderRow[]
  readonly transitions: TransitionRow[]
  /** The fan-out gate's line, when the gate is configured. */
  readonly subagents?: SubagentRow
}

/**
 * Decides the status body's state. `null` means the status fetch failed, so the
 * body reports that instead of showing silent zeros; a later successful fetch
 * replaces it with provider rows and the recent transition feed.
 */
export function statusBodyState(snapshot: StatusSnapshot | null): StatusBodyState {
  if (snapshot === null) return { unavailable: true, rows: [], transitions: [] }
  const subagents = subagentRow(snapshot.subagents)
  return {
    unavailable: false,
    rows: providerRows(snapshot),
    transitions: transitionRows(snapshot),
    ...(subagents ? { subagents } : {}),
  }
}

/** What the compact bar shows: the outage notice, or the last delivered summary. */
export interface BarState {
  readonly unavailable: boolean
  readonly rows: ProviderRow[]
  /** The fan-out gate's line, when the gate is configured. */
  readonly subagents?: SubagentRow
}

/**
 * Decides the bar's state from the summary alone. The bar never renders the
 * transition feed, so this builder has no `transitions` field to build.
 */
export function barStateFrom(summary: Summary | null): BarState {
  if (summary === null) return { unavailable: true, rows: [] }
  const subagents = subagentRow(summary.subagents)
  return {
    unavailable: false,
    rows: summary.providers.map(providerRow),
    ...(subagents ? { subagents } : {}),
  }
}

/**
 * Seeds the dialog's first frame from the bar's summary: the bar's counts with
 * an empty feed, so opening the dialog never flashes the outage notice. A
 * summary of `null` (the bar's own outage) returns `null` so the notice stays
 * until the dialog's own fetch resolves.
 */
export function seedSnapshot(summary: Summary | null): StatusSnapshot | null {
  if (summary === null) return null
  return {
    providers: summary.providers,
    transitions: [],
    ...(summary.subagents ? { subagents: summary.subagents } : {}),
  }
}

/**
 * Starts one surface's status subscription. The bar always polls and reads the
 * compact summary; the dialog reads the full snapshot while it is open. `open`
 * is a test seam for the dialog's closed case, which unmounting produces in the
 * app; a surface that should not poll returns `null`.
 *
 * Each surface's overload types its callback by the payload that surface
 * receives, so a bar callback cannot read a field only the full snapshot has.
 * The implementation takes the callback as `never` because each overload's
 * narrower payload must stay assignable to it, and casts it back to the union
 * both payloads form so the one `subscribeStatus` call serves either surface.
 */
export function startSubscription(
  surface: "bar",
  open: boolean,
  client: StatusClient,
  onChange: (value: Summary | null) => void,
): (() => void) | null
export function startSubscription(
  surface: "dialog",
  open: boolean,
  client: StatusClient,
  onChange: (value: StatusSnapshot | null) => void,
): (() => void) | null
export function startSubscription(
  surface: "bar" | "dialog",
  open: boolean,
  client: StatusClient,
  onChange: (value: never) => void,
): (() => void) | null {
  if (surface === "dialog" && !open) return null
  return subscribeStatus<Summary | StatusSnapshot>(
    () => client,
    onChange as (value: Summary | StatusSnapshot | null) => void,
    surface === "bar" ? { method: "summary" } : { method: "status" },
  )
}

/** Renders the status body from the last delivered snapshot. */
export function StatusBody(props: { snapshot: StatusSnapshot | null }) {
  const state = () => statusBodyState(props.snapshot)
  return (
    <div class="request-concurrency-status">
      <Show
        when={!state().unavailable}
        fallback={<div class="request-concurrency-status-unavailable">{STATUS_UNAVAILABLE}</div>}
      >
        <Show when={state().rows.length > 0}>
          <div class="request-concurrency-status-header" aria-hidden="true">
            <span>Provider</span>
            <span>Active</span>
            <span>Queued</span>
            <span>Tokens</span>
            <span>Util</span>
            <span>Demand</span>
          </div>
        </Show>
        <For each={state().rows}>
          {(row) => (
            <>
              <div
                class="request-concurrency-status-row"
                style={{ "border-left-color": row.demandColor }}
              >
                <span class="request-concurrency-status-provider" title={row.providerID}>
                  {row.providerID}
                </span>
                <span
                  class="request-concurrency-status-active"
                  title={`${row.active} of ${row.max} slots in use by ${row.sessions} ${
                    row.sessions === 1 ? "session" : "sessions"
                  }`}
                >
                  <span style={{ color: row.utilizationColor }}>{row.active}</span>
                  <span class="request-concurrency-status-max">{` / ${row.max}`}</span>
                </span>
                <span
                  class="request-concurrency-status-queued"
                  style={{ color: row.demandColor }}
                  title={
                    row.blockedLabel === ""
                      ? `${row.queued} waiting`
                      : `${row.queued} waiting (${row.blockedLabel})`
                  }
                >
                  {row.queued}
                </span>
                <span
                  class="request-concurrency-status-tokens"
                  style={{ color: row.tokensColor }}
                  title={
                    row.tokensCapacity > 0
                      ? `${row.tokensAvailable} of ${row.tokensCapacity} new-context tokens available`
                      : "No token budget configured"
                  }
                >
                  {row.tokensCapacity > 0 ? row.tokensLabel : "—"}
                </span>
                <span
                  class="request-concurrency-status-utilization"
                  style={{ color: row.utilizationColor }}
                  title="Utilization: active / max, capped at 100%"
                >
                  {row.utilization}
                </span>
                <span
                  class="request-concurrency-status-demand"
                  style={{ color: row.demandColor }}
                  title="Demand: (active + queued) / max"
                >
                  {row.demand}
                </span>
              </div>
            </>
          )}
        </For>
        <Show when={state().subagents}>
          {(subagents) => (
            <div class="request-concurrency-subagents">
              <span class="request-concurrency-subagents-label">Subagents</span>
              <span
                class="request-concurrency-subagents-count"
                title={`${subagents().live} live child sessions hold a permit (${subagents().active} are active on the model, the rest are running a tool); ${subagents().permits} permits are held; ${subagents().queued} launches wait for a permit, which is a separate limit from the model-request queue`}
              >
                {subagents().label}
              </span>
            </div>
          )}
        </Show>
        <Show when={state().transitions.length > 0}>
          <div class="request-concurrency-feed">
            <div class="request-concurrency-feed-title">Recent activity</div>
            <For each={state().transitions}>
              {(transition) => (
                <div class="request-concurrency-feed-row">
                  <span class="request-concurrency-feed-time">{transition.time}</span>
                  <span class={`request-concurrency-feed-kind is-${transition.kind}`}>
                    {transition.kind}
                  </span>
                  <span class="request-concurrency-feed-provider" title={transition.providerID}>
                    {transition.providerID}
                  </span>
                  <span class="request-concurrency-feed-agent">{transition.agent}</span>
                  <span class="request-concurrency-feed-reason">{transition.reason}</span>
                  <span
                    class="request-concurrency-feed-session"
                    title={
                      transition.project === ""
                        ? transition.sessionID
                        : `${transition.sessionID} · ${transition.project}`
                    }
                  >
                    <span class="request-concurrency-feed-session-name">
                      {transition.sessionLabel}
                    </span>
                    <Show when={transition.project !== ""}>
                      <span class="request-concurrency-feed-session-meta">{` · ${transition.project}`}</span>
                    </Show>
                  </span>
                  <span class="request-concurrency-feed-counts">
                    {`${transition.active} active · ${transition.queued} queued`}
                  </span>
                </div>
              )}
            </For>
          </div>
        </Show>
      </Show>
    </div>
  )
}

/** The settings methods the dialog calls on the routed server. */
export interface ConfigClient {
  /** The RPC client requires the method's input object, even when it is empty. */
  config(input: Record<string, never>): Promise<ConfigSnapshot>
  save(input: ConfigSnapshot): Promise<SaveResult>
}

/** One immutable edit of a nested config field. */
function editConfig(root: ConfigSnapshot, path: readonly string[], value: unknown): ConfigSnapshot {
  if (path.length === 0) return value as ConfigSnapshot
  const [head, ...rest] = path
  const clone = { ...(root as unknown as Record<string, unknown>) }
  const current = clone[head] as unknown
  clone[head] = rest.length === 0 ? value : editConfig(current as ConfigSnapshot, rest, value)
  return clone as unknown as ConfigSnapshot
}

function NumberField(props: {
  label: string
  value: number
  step?: number
  help?: string
  onChange: (value: number) => void
}) {
  return (
    <label class="request-concurrency-field">
      <span class="request-concurrency-field-text">
        <span class="request-concurrency-field-label">{props.label}</span>
        <Show when={props.help}>
          <span class="request-concurrency-field-help">{props.help}</span>
        </Show>
      </span>
      <input
        class="request-concurrency-input"
        type="number"
        step={props.step ?? 1}
        value={String(props.value)}
        on:input={(event) => {
          const next = Number((event.currentTarget as HTMLInputElement).value)
          if (Number.isFinite(next)) props.onChange(next)
        }}
      />
    </label>
  )
}

function CheckField(props: { label: string; help?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label class="request-concurrency-field request-concurrency-field-inline">
      <span class="request-concurrency-field-text">
        <span class="request-concurrency-field-label">{props.label}</span>
        <Show when={props.help}>
          <span class="request-concurrency-field-help">{props.help}</span>
        </Show>
      </span>
      <input
        type="checkbox"
        checked={props.value}
        on:change={(event) => props.onChange((event.currentTarget as HTMLInputElement).checked)}
      />
    </label>
  )
}

function SelectField(props: {
  label: string
  help?: string
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
}) {
  return (
    <label class="request-concurrency-field">
      <span class="request-concurrency-field-text">
        <span class="request-concurrency-field-label">{props.label}</span>
        <Show when={props.help}>
          <span class="request-concurrency-field-help">{props.help}</span>
        </Show>
      </span>
      <select
        class="request-concurrency-input"
        value={props.value}
        on:change={(event) => props.onChange((event.currentTarget as HTMLSelectElement).value)}
      >
        <For each={props.options}>
          {(option) => <option value={option.value}>{option.label}</option>}
        </For>
      </select>
    </label>
  )
}

/** The subagent gate's editable fields. */
export interface SubagentsValue {
  max: number
  hostAware: boolean
}

/**
 * The edited `subagents` object a field change produces. It stays pure so the
 * panel test can prove the edit payload without simulating a DOM event.
 */
export function editedSubagents(
  current: SubagentsValue,
  edit: Partial<SubagentsValue>,
): SubagentsValue {
  return { ...current, ...edit }
}

/**
 * The Subagents section of the settings form, exported as a pure component so
 * the panel test can render it through `renderToString`: `ConfigForm` fills its
 * snapshot in an async effect, which server rendering never runs.
 */
export function SubagentsSection(props: {
  max: number
  hostAware: boolean
  onChange: (next: SubagentsValue) => void
}) {
  return (
    <>
      <div class="request-concurrency-config-title">Subagents</div>
      <p class="request-concurrency-config-help">
        A guard on how many live child-session permits exist at once, for host load and cost — not a
        model-request limit. A child waiting for a tool holds a permit but no provider slot,
        so a ceiling near the provider's concurrency throttles the fan-out below what the
        provider allows and adds a second queue. Set it well above the provider maximum, or
        leave it at 0 to turn the guard off. The live, active, and permit counts are reported
        either way when the guard is on.
      </p>
      <NumberField
        label="Live child permits"
        help="A runaway guard, not a concurrency limit. A child running a tool holds a permit here but not against the provider. 0 turns the guard off."
        value={props.max}
        onChange={(value) =>
          props.onChange(
            editedSubagents({ max: props.max, hostAware: props.hostAware }, { max: value }),
          )
        }
      />
      <CheckField
        label="Host-aware ceiling"
        help="When on, the machine's one-minute load average lowers the permit ceiling above, so a busy machine admits fewer launches than the maximum permits. When off, the maximum always applies."
        value={props.hostAware}
        onChange={(value) =>
          props.onChange(
            editedSubagents({ max: props.max, hostAware: props.hostAware }, { hostAware: value }),
          )
        }
      />
    </>
  )
}

/** The two provider maps one provider add or remove edits. */
export interface ProviderMaps {
  providers: Record<string, number>
  tokens: Record<string, TokenConfig>
}

/** One provider add or remove, as the Providers section requests it. */
export type ProviderEdit =
  | { kind: "add"; providerID: string; max: number }
  | { kind: "remove"; providerID: string }

/**
 * Applies one provider add or remove to the form's maps.
 *
 * Adding appends only the maximum: a maximum must be a positive integer, while a
 * token budget is optional per provider, so the add row never fabricates one.
 * Removing drops the provider's maximum and its token budget together, so a
 * removed provider cannot leave its budget behind.
 *
 * A refused edit throws instead of returning a half-edited pair: an empty or
 * duplicate provider ID and a maximum that is not a positive integer are
 * reported to the operator before a save is attempted.
 */
export function editedProviders(current: ProviderMaps, edit: ProviderEdit): ProviderMaps {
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

/**
 * The two transient messages the settings form shows. Both belong to the edit
 * that produced them, so any new edit or save clears them together.
 */
export interface ConfigMessages {
  readonly providerError: string
  readonly notice: string
}

/** The form's messages after an edit or save clears both. */
export function clearedMessages(_current: ConfigMessages): ConfigMessages {
  return { providerError: "", notice: "" }
}

/**
 * Whether Save must stay disabled after the last save. A save that only wrote a
 * provider-set change leaves the dialog showing a set the running server does
 * not gate yet, so saving again would repeat the same deferred write; reopening
 * the dialog reads the file's set back and clears the state.
 */
export function saveDisabled(result: SaveResult | null): boolean {
  return result !== null && result.ok && result.restartRequired
}

/**
 * The Providers section of the settings form: one maximum per provider with a
 * remove control, and an add row taking a provider ID and a maximum.
 *
 * Exported as a pure component so the panel test can render it through
 * `renderToString`: `ConfigForm` fills its snapshot in an async effect, which
 * server rendering never runs.
 */
export function ProvidersSection(props: {
  providers: Record<string, number>
  onMaxChange: (providerID: string, max: number) => void
  onRemove: (providerID: string) => void
  /** Returns whether the provider was accepted, so a refused add keeps its input. */
  onAdd: (providerID: string, max: number) => boolean
  /** A refused add or remove, shown under the add row. */
  error?: string
  /**
   * Whether the provider set may be edited here. Plugin options own the set
   * when they carry one, so an edit would be discarded on the next load; the
   * section then edits maximums only.
   */
  setEditable?: boolean
}) {
  const [newProviderID, setNewProviderID] = createSignal("")
  const [newProviderMax, setNewProviderMax] = createSignal("1")
  const setEditable = () => props.setEditable ?? true
  const add = () => {
    if (!props.onAdd(newProviderID(), Number(newProviderMax()))) return
    setNewProviderID("")
    setNewProviderMax("1")
  }
  return (
    <>
      <div class="request-concurrency-config-title">Providers</div>
      <p class="request-concurrency-config-help">
        How many requests may be sent to each provider at the same time. Anything beyond
        that waits in a queue rather than failing. Set this to the number of parallel
        requests your plan allows; a higher number is not served by the provider.
      </p>
      <Show when={!setEditable()}>
        <p class="request-concurrency-config-help">
          The provider set comes from the plugin's options, so this dialog edits each
          maximum only. A maximum edited here applies to the running server and is
          discarded at the next start, so set a lasting maximum, and any add or remove,
          in the plugin options.
        </p>
      </Show>
      <For each={Object.keys(props.providers)}>
        {(providerID) => (
          <div class="request-concurrency-provider-row">
            <NumberField
              label={`${providerID} · max concurrent`}
              value={props.providers[providerID]}
              onChange={(value) => props.onMaxChange(providerID, value)}
            />
            <Show when={setEditable()}>
              <button
                type="button"
                class="request-concurrency-provider-remove"
                aria-label={`Remove ${providerID}`}
                title={`Remove ${providerID}`}
                on:click={() => props.onRemove(providerID)}
              >
                Remove
              </button>
            </Show>
          </div>
        )}
      </For>
      <Show when={setEditable()}>
        <div class="request-concurrency-provider-add">
          <input
            class="request-concurrency-input request-concurrency-provider-add-id"
            type="text"
            placeholder="provider ID"
            aria-label="New provider ID"
            value={newProviderID()}
            on:input={(event) => setNewProviderID((event.currentTarget as HTMLInputElement).value)}
          />
          <input
            class="request-concurrency-input"
            type="number"
            min="1"
            step="1"
            aria-label="New provider maximum"
            value={newProviderMax()}
            on:input={(event) => setNewProviderMax((event.currentTarget as HTMLInputElement).value)}
          />
          <button type="button" class="request-concurrency-provider-add-button" on:click={add}>
            Add provider
          </button>
        </div>
      </Show>
      <Show when={props.error}>
        <div class="request-concurrency-config-error">{props.error}</div>
      </Show>
    </>
  )
}

/** The editable settings, with server-side validation and a save action. */
export function ConfigForm(props: { client: ConfigClient }) {
  const [form, setForm] = createSignal<ConfigSnapshot | null>(null)
  const [errors, setErrors] = createSignal<string[]>([])
  const [notice, setNotice] = createSignal("")
  const [providerError, setProviderError] = createSignal("")
  const [saving, setSaving] = createSignal(false)
  const [loading, setLoading] = createSignal(true)
  const [lastResult, setLastResult] = createSignal<SaveResult | null>(null)
  /** Bumped by the fallback's Retry control; the load effect reads it to re-run. */
  const [reload, setReload] = createSignal(0)

  createEffect(() => {
    // Reading the counter in the body is what makes a Retry click re-run this
    // same load instead of leaving the fallback static.
    reload()
    let cancelled = false
    // Deferring the call keeps a synchronous throw inside the promise chain, so
    // a broken client shows an error instead of leaving the form on "Loading".
    void Promise.resolve()
      .then(() => props.client.config({}))
      .then((next) => {
        if (cancelled) return
        setForm(next)
        setLoading(false)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setErrors([
          `Could not read the plugin settings: ${error instanceof Error ? error.message : String(error)}`,
        ])
        setLoading(false)
      })
    onCleanup(() => {
      cancelled = true
    })
  })

  const set = (path: readonly string[], value: unknown) => {
    const current = form()
    if (!current) return
    setForm(editConfig(current, path, value))
    const cleared = clearedMessages({ providerError: providerError(), notice: notice() })
    setProviderError(cleared.providerError)
    setNotice(cleared.notice)
  }

  /**
   * Re-runs the config load after a failed read. Clearing the errors and
   * showing "Loading settings…" first means a successful retry does not leave
   * the previous load error rendered below the loaded form.
   */
  const retry = () => {
    setErrors([])
    setLoading(true)
    setReload((count) => count + 1)
  }

  /**
   * Applies one provider add or remove. A refused edit leaves the form and the
   * maps untouched and shows the reason instead of letting a save fail later.
   */
  const editProviders = (edit: ProviderEdit): boolean => {
    const current = form()
    if (!current) return false
    try {
      const next = editedProviders(
        { providers: current.providers, tokens: current.tokens },
        edit,
      )
      setForm({ ...current, providers: next.providers, tokens: next.tokens })
      setProviderError("")
      setNotice("")
      return true
    } catch (error: unknown) {
      setProviderError(error instanceof Error ? error.message : String(error))
      return false
    }
  }

  const save = async () => {
    const current = form()
    if (!current) return
    setSaving(true)
    setErrors([])
    const cleared = clearedMessages({ providerError: providerError(), notice: notice() })
    setProviderError(cleared.providerError)
    setNotice(cleared.notice)
    try {
      const result = await props.client.save(current)
      setLastResult(result)
      if (result.ok) {
        setNotice(
          result.restartRequired
            ? "Saved. Changing the provider set needs a restart; reopen this dialog to edit the saved set."
            : "Saved and applied to the running server.",
        )
      } else {
        setErrors(result.errors)
      }
    } catch (error: unknown) {
      setLastResult(null)
      setErrors([`The save request failed: ${error instanceof Error ? error.message : String(error)}`])
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Show
        when={form()}
        fallback={
          <div class="request-concurrency-status-unavailable">
            {loading() ? "Loading settings…" : "Settings unavailable"}
            <Show when={!loading()}>
              <button type="button" class="request-concurrency-retry" on:click={retry}>
                Retry
              </button>
            </Show>
          </div>
        }
      >
        {(current) => (
          <div class="request-concurrency-config">
            <p class="request-concurrency-config-intro">
              These settings decide how many requests may run at once and what happens when a
              provider is slow or stops answering. Save applies the change to the running server
              immediately. Only adding or removing a provider needs a restart.
            </p>

            <ProvidersSection
              providers={current().providers}
              onMaxChange={(providerID, max) => set(["providers", providerID], max)}
              onRemove={(providerID) => editProviders({ kind: "remove", providerID })}
              onAdd={(providerID, max) => editProviders({ kind: "add", providerID, max })}
              error={providerError()}
              setEditable={current().providerSetEditable}
            />

            <div class="request-concurrency-config-title">Token budget</div>
            <p class="request-concurrency-config-help">
              Some providers cap how much brand-new text you may send in a short burst — text
              they have not already cached from earlier turns. This allowance refills over time.
              When it is used up, new requests wait for it to refill instead of being rejected.
            </p>
            <For each={Object.keys(current().tokens)}>
              {(providerID) => (
                <div class="request-concurrency-config-group">
                  <div class="request-concurrency-config-subtitle">{providerID}</div>
                  <NumberField
                    label="Capacity"
                    help="Brand-new tokens that may be sent in one burst before requests have to wait. Use the provider's documented burst allowance, for example 500000."
                    value={current().tokens[providerID].capacity}
                    onChange={(value) => set(["tokens", providerID, "capacity"], value)}
                  />
                  <NumberField
                    label="Refill per minute"
                    help="How many brand-new tokens become available again each minute. Use the provider's documented refill rate, for example 500000 per minute."
                    value={current().tokens[providerID].refillPerMinute}
                    onChange={(value) => set(["tokens", providerID, "refillPerMinute"], value)}
                  />
                  <NumberField
                    label="Safety factor"
                    step={0.05}
                    help="How much to over-estimate a request before charging it. 1.1 adds a 10% margin, so the allowance is reached slightly early rather than exceeded."
                    value={current().tokens[providerID].safetyFactor}
                    onChange={(value) => set(["tokens", providerID, "safetyFactor"], value)}
                  />
                </div>
              )}
            </For>

            <div class="request-concurrency-config-title">Admission</div>
            <p class="request-concurrency-config-help">
              These decide how many requests run at once and in what order waiting ones are
              served. The context cap matters most for big fan-outs: it counts the full prompt of
              every running request, not just the new text, so many long conversations at once can
              overload a provider even when the request count is within its limit.
            </p>
            <NumberField
              label="Context in flight (tokens)"
              help="The sum of the full prompts of all running requests. A request waits if sending it would push that total over this number. 0 turns the cap off."
              value={current().scheduler.contextCapacity}
              onChange={(value) => set(["scheduler", "contextCapacity"], value)}
            />
            <NumberField
              label="Context ceiling (tokens)"
              help="The largest value the context cap above may grow back to after a stall. The cap shrinks only when the breaker opens, then grows back in quarters on clean completions. 0 keeps the cap fixed at the value above."
              value={current().scheduler.contextCeiling}
              onChange={(value) => set(["scheduler", "contextCeiling"], value)}
            />
            <NumberField
              label="Reserve share"
              step={0.05}
              help="The part of the token budget that small requests may not use, so a large request is not blocked by a stream of small ones. 0.25 keeps 25% free."
              value={current().scheduler.reserveShare}
              onChange={(value) => set(["scheduler", "reserveShare"], value)}
            />
            <NumberField
              label="Small-request share"
              step={0.05}
              help="A request whose cost is at most this fraction of the budget counts as small and must leave the reserve alone. Anything larger may use the reserve."
              value={current().scheduler.smallShare}
              onChange={(value) => set(["scheduler", "smallShare"], value)}
            />
            <NumberField
              label="Queue aging (ms)"
              help="After this many milliseconds a waiting request stops respecting the reserve and the context cap, so a large request cannot be blocked forever by smaller ones. 0 disables the window: a waiting request keeps respecting both."
              value={current().scheduler.agingMs}
              onChange={(value) => set(["scheduler", "agingMs"], value)}
            />
            <NumberField
              label="Queue deadline (ms)"
              help="How long a request may wait before the plugin gives up and reports a queue timeout. 0 waits as long as needed. Note that the client already abandons a request after 300000 ms, so a larger deadline never fires."
              value={current().scheduler.queueDeadlineMs}
              onChange={(value) => set(["scheduler", "queueDeadlineMs"], value)}
            />
            <NumberField
              label="Auxiliary lease (ms)"
              help="How long a title, compaction, or generate request may hold a slot with no response before the plugin frees it. The value must be at least 300000 ms, the client's header timeout, so a request the client still considers alive is never freed; a shorter value is rejected."
              value={current().scheduler.auxiliaryLeaseMs}
              onChange={(value) => set(["scheduler", "auxiliaryLeaseMs"], value)}
            />

            <div class="request-concurrency-config-title">Circuit breaker</div>
            <p class="request-concurrency-config-help">
              If a provider accepts a request but never answers, every request would sit until it
              times out and the queue would keep growing. The breaker notices repeated silent
              failures and stops sending new requests for a while, so the queue stays small and
              you see the problem quickly.
            </p>
            <NumberField
              label="Stalls before opening"
              help="How many failed attempts in a row, with no response at all, open the breaker. 3 gives the provider three chances."
              value={current().scheduler.breaker.threshold}
              onChange={(value) => set(["scheduler", "breaker", "threshold"], value)}
            />
            <NumberField
              label="Cooldown (ms)"
              help="How long the breaker stays open. After this, one test request is allowed: if it succeeds the breaker closes, if it stalls the breaker reopens."
              value={current().scheduler.breaker.cooldownMs}
              onChange={(value) => set(["scheduler", "breaker", "cooldownMs"], value)}
            />
            <SelectField
              label="When open"
              help="fail fast: new requests are rejected immediately, so you notice the outage now. wait: they stay queued and resume when the cooldown ends."
              value={current().scheduler.breaker.mode}
              options={[
                { value: "fail", label: "fail fast" },
                { value: "wait", label: "wait for cooldown" },
              ]}
              onChange={(value) => set(["scheduler", "breaker", "mode"], value)}
            />

            <SubagentsSection
              max={current().subagents.max}
              hostAware={current().subagents.hostAware}
              onChange={(next) => {
                set(["subagents", "hostAware"], next.hostAware)
                set(["subagents", "max"], next.max)
              }}
            />

            <div class="request-concurrency-config-title">Behaviour</div>
            <CheckField
              label="Adaptive request width"
              help="When on, the number of concurrent requests is halved after a capacity failure (a concurrency 429, a transport failure, or a 5xx) and raised by one after four successful requests in a row. A burst-protection 429 pauses the token bucket instead. When off, the provider maximum above is always used."
              value={current().adaptive}
              onChange={(value) => set(["adaptive"], value)}
            />

            <div class="request-concurrency-config-actions">
              <button
                type="button"
                class="request-concurrency-save"
                disabled={saving() || saveDisabled(lastResult())}
                on:click={save}
              >
                {saving() ? "Saving…" : "Save"}
              </button>
              <Show when={notice()}>
                <span class="request-concurrency-config-notice">{notice()}</span>
              </Show>
            </div>
          </div>
        )}
      </Show>
      <For each={errors()}>
        {(error) => <div class="request-concurrency-config-error">{error}</div>}
      </For>
    </>
  )
}

/** The compact bar the window-bottom slot shows, and the whole control that opens details. */
export function StatusBarBody(props: { summary: Summary | null; onOpen: () => void }) {
  const state = () => barStateFrom(props.summary)
  return (
    <Show when={state().unavailable || state().rows.length > 0}>
      <button
        type="button"
        class="request-concurrency-bar"
        title="Open concurrency details"
        aria-label="Open concurrency details"
        on:click={() => props.onOpen()}
      >
        <span class="request-concurrency-bar-label">Concurrency</span>
        <Show
          when={!state().unavailable}
          fallback={<span class="request-concurrency-bar-muted">{STATUS_UNAVAILABLE}</span>}
        >
          <span class="request-concurrency-bar-items">
            <For each={state().rows}>
              {(row) => (
                <span class="request-concurrency-bar-item">
                  <span class="request-concurrency-bar-provider">{row.providerID}</span>
                  <span
                    class="request-concurrency-bar-slots"
                    style={{ color: row.utilizationColor }}
                    title={row.title}
                  >
                    {row.slotLabel}
                  </span>
                  <Show when={row.queued > 0}>
                    <span
                      class="request-concurrency-bar-queue"
                      style={{ color: row.demandColor }}
                      title={row.title}
                    >
                      {row.queueLabel}
                    </span>
                  </Show>
                </span>
              )}
            </For>
            <Show when={state().subagents}>
              {(subagents) => (
                <span
                  class="request-concurrency-bar-item"
                  title={`${subagents().live} live child sessions hold a permit (${subagents().active} active on the model); ${subagents().permits} permits are held; ${subagents().queued} launches wait for a permit`}
                >
                  <span class="request-concurrency-bar-provider">subagents</span>
                  <span>{subagents().label}</span>
                </span>
              )}
            </Show>
          </span>
        </Show>
      </button>
    </Show>
  )
}

/** The larger view the status bar opens, with the full table and the activity feed. */
function StatusDialog(props: {
  summary: Accessor<Summary | null>
  client: ConfigClient | null
  statusClient: StatusClient | null
}) {
  const ctx = usePlugin()
  const [tab, setTab] = createSignal<"queue" | "config">("queue")
  const [snapshot, setSnapshot] = createSignal<StatusSnapshot | null>(seedSnapshot(props.summary()))

  createEffect(() => {
    const client = props.statusClient
    if (!client) return
    const unsubscribe = startSubscription("dialog", true, client, (next) => setSnapshot(next))
    onCleanup(() => unsubscribe?.())
  })

  return (
    <ctx.ui.Dialog title="Concurrency" size="x-large">
      <div class="request-concurrency-dialog">
        <div class="request-concurrency-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab() === "queue"}
            class={`request-concurrency-tab${tab() === "queue" ? " is-active" : ""}`}
            on:click={() => setTab("queue")}
          >
            Queue
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab() === "config"}
            class={`request-concurrency-tab${tab() === "config" ? " is-active" : ""}`}
            on:click={() => setTab("config")}
          >
            Config
          </button>
        </div>
        {/*
          Both panels stay mounted and the inactive one is hidden through an
          inline `display`, so switching tabs never discards the config form's
          unsaved edits. The `hidden` attribute cannot do this: the panels'
          own `display: flex` rule beats the user-agent `[hidden]` rule.
        */}
        <div style={{ display: tab() === "queue" ? "block" : "none" }}>
          <StatusBody snapshot={snapshot()} />
        </div>
        <div style={{ display: tab() === "config" ? "block" : "none" }}>
          <Show
            when={props.client}
            fallback={<div class="request-concurrency-status-unavailable">Settings unavailable</div>}
          >
            {(client) => <ConfigForm client={client()} />}
          </Show>
        </div>
      </div>
    </ctx.ui.Dialog>
  )
}

/**
 * The window-bottom status bar. It reads the bar's compact summary from the
 * built-in server, so it shows the same state on Home as in a session, and
 * stays hidden until the first fetch settles so it never flashes empty rows.
 */
export function StatusBar() {
  const ctx = usePlugin()
  const [summary, setSummary] = createSignal<Summary | null>(EMPTY_SUMMARY)
  const [loaded, setLoaded] = createSignal(false)
  const [configClient, setConfigClient] = createSignal<ConfigClient | null>(null)
  const [statusClient, setStatusClient] = createSignal<StatusClient | null>(null)

  createEffect(() => {
    // The status is process-wide, so the built-in server serves the same
    // summary as any session.
    const servers = ctx.servers.list().map((id) => ctx.servers.get(id))
    const server = servers.find((candidate) => candidate?.builtin) ?? servers.find(Boolean)
    if (!server) return
    setConfigClient(server.client.rpc(statusRpc) as unknown as ConfigClient)
    const client = server.client.rpc(statusRpc) as unknown as StatusClient
    setStatusClient(client)
    const unsubscribe = startSubscription("bar", true, client, (next) => {
      setSummary(next)
      setLoaded(true)
    })
    onCleanup(() => unsubscribe?.())
  })

  const open = () => {
    ctx.dialogs.open(() => (
      <StatusDialog summary={summary} client={configClient()} statusClient={statusClient()} />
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
    ctx.add(Style, PANEL_STYLE + CONFIG_STYLE)
  },
})
