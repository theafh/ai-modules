import { Plugin } from "@opencode/plugin"
import { Buffer } from "node:buffer"
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { estimateTokens, parseRetryAfter, type TokenBudgetOptions } from "./budget.js"
import { ChatUsageTap } from "./usage.js"
import { statusRpc, type ConfigSnapshot, type SaveResult } from "./rpc.js"
import type { RequestCost, SchedulerSlot } from "./scheduler.js"
import { createSessionDescriber, DEFAULT_SESSION_LOOKUP_TIMEOUT_MS } from "./sessions.js"
import {
  adoptStore,
  applyConfig,
  releaseStore,
  setSubagentProbe,
  snapshotOf,
  subscribeStore,
  summaryOf,
  type Attempt,
  type BodyMeasure,
  type Entry,
  type RequestKind,
  type SchedulerConfig,
  type ProviderLimit,
  type Store,
} from "./store.js"
import { extractSessionID, type LivenessProbe, type SubagentGateOptions } from "./subagents.js"

/** How many clean completions restore one adaptive concurrency step. */
const RECOVERY_STREAK = 4

/**
 * The size above which an image scan can run, matching the gateway's
 * `tokens::IMAGE_SCAN_BYTES`.
 *
 * A body at or below this count is measured by its actual UTF-8 byte count
 * without an image walk. Above it, a body carrying a `;base64,` marker or a run
 * of 2048 base64 characters is parsed once and each declared image payload is
 * subtracted from the text count and charged a flat image cost. The prefilter
 * steps over the two-byte `\n`, `\r`, and `\/` escapes a JSON encoder writes
 * inside a wrapped blob, counting each as the one character it decodes to; it
 * does not resolve `\uXXXX` escapes.
 */
const IMAGE_SCAN_BYTES = 256_000

/** The `;base64,` marker of a data URI, as its ASCII bytes. */
const BASE64_MARKER = new Uint8Array([0x3b, 0x62, 0x61, 0x73, 0x65, 0x36, 0x34, 0x2c])

/** How many contiguous base64 characters make a bare blob worth parsing. */
const BASE64_RUN_BYTES = 2_048

/**
 * What one image costs on the token dimensions. The provider bills an image by
 * its rendered size, not by the base64 bytes on the wire, so a fixed charge
 * replaces a byte count that would overstate it by orders of magnitude.
 */
const IMAGE_TOKENS = 1_200

/**
 * How long a 429 body may take to emit its first chunk before the response hook
 * classifies it as capacity pressure and stops waiting. A stalled body must not
 * hold the hook, and with it the request's slot, for as long as the provider
 * keeps the stream open; a quarter second keeps the classification honest for
 * every body that arrives promptly while bounding a dead one.
 */
const CAPACITY_BODY_TIMEOUT_MS = 250

/** A measured request and the cursor update that belongs with its admission. */
interface CostEstimate {
  readonly cost: RequestCost
  /** The server-derived admission class, matching the gateway's classifier. */
  readonly kind: RequestKind
  /** Records this body as the session's new baseline. Call once admitted. */
  commit(): void
}

export interface TokenBudgetConfig {
  capacity: number
  refillPerMinute: number
  safetyFactor?: number
}

export interface SubagentConfig {
  /** Hard ceiling on live child-session permits. */
  max: number
  /** Reduce the ceiling from host load; defaults to false. */
  hostAware?: boolean
}

export interface RequestConcurrencyQueueOptions {
  maxConcurrency?: number
  providers?: string[] | Record<string, number>
  tokens?: Record<string, TokenBudgetConfig>
  scheduler?: SchedulerConfig
  subagents?: SubagentConfig
  adaptive?: boolean
  /** How long a disposed store stays adoptable by a reload, in milliseconds. */
  reloadGraceMs?: number
  log?: boolean
}

export interface RequestConcurrencyQueueFileConfig {
  maxConcurrency?: number
  providers?: string[] | Record<string, number>
  tokens?: Record<string, TokenBudgetConfig>
  scheduler?: SchedulerConfig
  subagents?: SubagentConfig
  adaptive?: boolean
  /** How long a disposed store stays adoptable by a reload, in milliseconds. */
  reloadGraceMs?: number
  log?: boolean
}

const DEFAULT_MAX_CONCURRENCY = 1

export default Plugin.define({
  id: "request-concurrency-queue",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as RequestConcurrencyQueueOptions
    // The logger exists before the load, so a failed load can report itself. A
    // file that turns logging on refines it once the load returned, matching the
    // `options.log ?? file.log ?? env` precedence the file's own settings follow.
    const makeLog = (enabled: boolean) =>
      enabled
        ? (...args: unknown[]) => console.log("[request-concurrency-queue]", ...args)
        : () => {}
    let log = makeLog(options.log ?? envLog())
    let fileConfig: RequestConcurrencyQueueFileConfig | undefined
    try {
      fileConfig = loadConfigFile()
    } catch (error) {
      // A malformed or half-written file must not stop the plugin from loading:
      // the re-read path already survives the same failure, so the load path
      // keeps the defaults and says so instead of rejecting setup.
      console.warn(
        "[request-concurrency-queue] config load failed; using defaults",
        errorMessage(error),
      )
    }
    if (fileConfig) log = makeLog(options.log ?? fileConfig.log ?? envLog())

    // One limiter set per server process, shared by every location. The first
    // instance creates it; a later instance with a different configuration
    // keeps the existing set and logs the mismatch instead of reconfiguring
    // the process behind the other locations.
    const store = adoptStore(
      resolveProviderLimits(options, fileConfig),
      resolveTokenBudgets(options, fileConfig),
      resolveScheduler(options, fileConfig),
      resolveSubagents(options, fileConfig),
      options.adaptive ?? fileConfig?.adaptive ?? false,
      (existing, configured) => {
        log("config mismatch: keeping the process-wide store", { existing, configured })
      },
    )
    const limits = store.providers

    // The reconciler reads the runtime session tree through the instance's own
    // `ctx`, so a reload replaces the probe on the adopted store and gate.
    const livenessProbe: LivenessProbe = {
      get: async ({ sessionID }) =>
        await ctx.session.get({ sessionID: sessionID as Parameters<typeof ctx.session.get>[0]["sessionID"] }),
      list: async ({ parentID, directory, cursor }) =>
        await ctx.session.list({
          parentID,
          ...(directory !== undefined ? { directory } : {}),
          ...(cursor !== undefined ? { cursor } : {}),
        } as Parameters<typeof ctx.session.list>[0]),
    }
    setSubagentProbe(store, livenessProbe)

    // The settings form must see the file as it is now, not as it was when the
    // plugin loaded: a save rewrites it, and a stale snapshot would show the
    // old values and write them back on the next save.
    const currentFileConfig = (): RequestConcurrencyQueueFileConfig | undefined => {
      try {
        return loadConfigFile()
      } catch (error) {
        log("config re-read failed; using the load-time snapshot", error)
        return fileConfig
      }
    }

    // The dialog names the sessions it renders, which the store cannot: a
    // title and a project directory live in the runtime, not in the limiter.
    const describeSessions = createSessionDescriber(
      async (sessionID) =>
        ctx.session.get({ sessionID: sessionID as Parameters<typeof ctx.session.get>[0]["sessionID"] }),
      { onError: (sessionID, error) => log("session detail lookup failed", { sessionID }, error) },
    )

    const registration = await ctx.rpc.register(statusRpc, {
      status: async () => describeSessions(snapshotOf(store)),
      summary: async () => summaryOf(store),
      config: async () => configSnapshot(store, currentFileConfig(), options),
      save: async (input) => saveConfig(store, input as ConfigSnapshot),
    })
    // A transition anywhere in the process must reach every location's event
    // stream, so each instance forwards the shared store's changes.
    const unsubscribeStore = subscribeStore(store, () => {
      void Promise.resolve(registration.events.emit("changed", {})).catch(() => {})
    })

    // One identity token per instance, recorded on the store so a reload's
    // adopting instance can tell which entries belong to an instance that has
    // already disposed. It is added only after `adoptStore` returns, because a
    // replacement store is a different object.
    const instanceToken = Symbol("request-concurrency-queue instance")
    store.liveInstances.add(instanceToken)

    // The per-session entry bookkeeping lives on the shared store, so the
    // instance that adopts the store after a reload reaches the entries and
    // attempts the disposing instance's hook frame creates.
    const bySession = store.bySession
    const attempts = store.attempts
    const bodyMeasure = store.bodyMeasure
    const resetGeneration = store.resetGeneration
    // A request object is only ever seen by the instance whose hook frame
    // handled it, so these two maps stay per instance.
    const byRequest = new WeakMap<Request, Entry>()
    // The auxiliary attempt each request recorded, so a completed 2xx response
    // prunes its own record instead of another in-flight auxiliary's.
    const auxAttemptByRequest = new WeakMap<Request, Attempt>()

    log("initialized", {
      providers: Object.fromEntries([...limits].map(([providerID, limit]) => [providerID, limit.maxConcurrency])),
      tokens: Object.fromEntries([...limits].map(([providerID, limit]) => [providerID, limit.scheduler.budgetSnapshot?.capacity ?? 0])),
      adaptive: store.adaptive,
      subagents: store.subagents?.status(),
    })

    const addEntry = (
      sessionID: string,
      providerID: string,
      kind: RequestKind,
      slot: SchedulerSlot,
      request: Request,
    ): Entry => {
      const entry: Entry = { sessionID, providerID, kind, slot, owner: instanceToken, released: false }
      let entries = bySession.get(sessionID)
      if (!entries) {
        entries = new Set()
        bySession.set(sessionID, entries)
      }
      entries.add(entry)
      byRequest.set(request, entry)

      const limit = limits.get(providerID)
      // An auxiliary request holds a slot but the runtime gives it no failure
      // signal before its response headers. The admission lease is that release
      // path: a request that dies with neither `http.response` nor `retry` frees
      // its slot once the client has abandoned it.
      if (kind !== "primary" && limit) {
        const lease = limit.scheduler.auxiliaryLeaseMs
        if (lease > 0) {
          entry.leaseTimer = setTimeout(() => releaseEntry(entry, "admission-lease"), lease)
        }
      }
      log("acquired", {
        sessionID,
        providerID,
        active: limit?.scheduler.activeCount,
        queued: limit?.scheduler.queuedCount,
      })
      return entry
    }

    /**
     * Records an attempt a retry may later replace. A primary attempt is
     * appended beside any auxiliary record already waiting, never over it.
     */
    const recordAttempt = (
      sessionID: string,
      providerID: string,
      attempt: Omit<Attempt, "seq">,
      request?: Request,
    ): Attempt => {
      let byProvider = attempts.get(sessionID)
      if (!byProvider) {
        byProvider = new Map()
        attempts.set(sessionID, byProvider)
      }
      let records = byProvider.get(providerID)
      if (!records) {
        records = []
        byProvider.set(providerID, records)
      }
      const recorded: Attempt = { ...attempt, seq: ++store.attemptSeq }
      records.push(recorded)
      if (request) auxAttemptByRequest.set(request, recorded)
      return recorded
    }

    /** Removes one recorded attempt, keeping the per-provider structure clean. */
    const dropAttempt = (sessionID: string, providerID: string, attempt: Attempt): void => {
      const byProvider = attempts.get(sessionID)
      const records = byProvider?.get(providerID)
      if (!byProvider || !records) return
      const index = records.indexOf(attempt)
      if (index < 0) return
      records.splice(index, 1)
      if (records.length === 0) byProvider.delete(providerID)
      if (byProvider.size === 0) attempts.delete(sessionID)
    }

    /**
     * Consumes the newest recorded attempt, so one retry consumes one attempt
     * and a shadowed primary record is left for the retry that finds it newest.
     */
    const takeAttempt = (sessionID: string, providerID: string): Attempt | undefined => {
      const byProvider = attempts.get(sessionID)
      const records = byProvider?.get(providerID)
      if (!byProvider || !records || records.length === 0) return undefined
      let newest = 0
      for (let index = 1; index < records.length; index += 1) {
        if (records[index].seq > records[newest].seq) newest = index
      }
      const [attempt] = records.splice(newest, 1)
      if (records.length === 0) byProvider.delete(providerID)
      if (byProvider.size === 0) attempts.delete(sessionID)
      return attempt
    }

    /** Drops the record that carries a released primary entry. */
    const dropEntryAttempt = (entry: Entry): void => {
      const records = attempts.get(entry.sessionID)?.get(entry.providerID)
      if (!records) return
      const attempt = records.find((record) => record.entry === entry)
      if (attempt) dropAttempt(entry.sessionID, entry.providerID, attempt)
    }

    const releaseEntry = (entry: Entry, reason: string): void => {
      if (entry.released) return
      entry.released = true
      if (entry.leaseTimer) {
        clearTimeout(entry.leaseTimer)
        entry.leaseTimer = undefined
      }
      entry.slot.release()

      const entries = bySession.get(entry.sessionID)
      if (entries) {
        entries.delete(entry)
        if (entries.size === 0) bySession.delete(entry.sessionID)
      }
      // A completed primary request cannot be retried, so its record is spent.
      dropEntryAttempt(entry)

      const limit = limits.get(entry.providerID)
      log("released", {
        sessionID: entry.sessionID,
        providerID: entry.providerID,
        reason,
        active: limit?.scheduler.activeCount,
        queued: limit?.scheduler.queuedCount,
      })
    }

    const releaseSession = (sessionID: string, reason: string): void => {
      // A child session going idle frees the fan-out permit it held. The dispose
      // path does not come through here: the children keep running, and the
      // instance that adopts the store releases each permit when its own idle
      // event arrives.
      store.subagents?.releaseSession(sessionID)
      // An attempt belongs to a live session's in-flight retry, so it never
      // outlives the session that recorded it.
      attempts.delete(sessionID)
      // The body cursor must survive a turn boundary. Deleting it on idle made
      // the next request charge its whole body as new tokens instead of the
      // delta, draining the budget every turn.
      if (reason === "session.deleted") {
        bodyMeasure.delete(sessionID)
        resetGeneration.delete(sessionID)
      }
      // A waiting request is not in `bySession` until it holds a slot, so it
      // must be cancelled here or it is dispatched later for a session that
      // has already ended.
      for (const limit of limits.values()) limit.scheduler.cancelSession(sessionID)
      const entries = bySession.get(sessionID)
      if (!entries) return
      for (const entry of [...entries]) releaseEntry(entry, reason)
    }

    // Adaptive concurrency follows the provider's real capacity from outcomes:
    // a rate limit or a retry halves the effective maximum, and a run of clean
    // completions raises it one step at a time back to the configured ceiling.
    const recordFailure = (limit: ProviderLimit | undefined): void => {
      if (!store.adaptive || !limit) return
      limit.successes = 0
      const next = Math.max(1, Math.floor(limit.scheduler.maxConcurrency / 2))
      if (next < limit.scheduler.maxConcurrency) limit.scheduler.setMax(next)
    }

    const recordSuccess = (limit: ProviderLimit | undefined): void => {
      if (!store.adaptive || !limit) return
      limit.successes += 1
      if (limit.successes < RECOVERY_STREAK) return
      limit.successes = 0
      const next = limit.scheduler.maxConcurrency + 1
      if (next <= limit.maxConcurrency) limit.scheduler.setMax(next)
    }

    /**
     * Sizes one request on both admission dimensions without buffering a small
     * body. For a primary request the difference from the same session's
     * previous admitted request is this turn's new context, and the total is
     * what the request occupies in flight.
     *
     * Base64 image bytes are not text tokens: charging them at the text rate
     * made one screenshot look like hundreds of thousands of new tokens and
     * could exhaust the whole budget or context cap on its own. Images are
     * charged a fixed amount instead, and only the text bytes feed the text
     * estimate.
     *
     * Every measurement is counted in UTF-8 bytes: the body's raw byte count
     * minus the bytes of each image payload it carries. A body at or below the
     * scan threshold is prefiltered in its raw bytes and returned without a
     * decode or a parse when it carries no base64 shape; the prefilter
     * recognises a `;base64,` marker and a 2048-character base64 run, stepping
     * over `\n`, `\r`, and `\/` escapes (each counting as the character it
     * decodes to) but not `\uXXXX` ones. A larger body, or a matching one, is
     * decoded and parsed once. A declared length at or below the threshold is
     * used as-is, without a scan.
     *
     * A compaction rewrites the transcript into a new prompt that no longer
     * shares the primary request's cached prefix, so it is charged its whole
     * prompt and, once admitted, clears the session's body cursor and bumps its
     * reset generation: the next primary request has no previous body to measure
     * against and is charged its whole prompt too. A title or generate request
     * carries its own small prompt and does not represent the conversation, so
     * it is charged its whole prompt and leaves the cursor where it is.
     *
     * The cursor moves only when the request is admitted, so a request that
     * dies in the queue cannot make the next turn look smaller than it is. A
     * primary captures the reset generation when it estimates and skips the
     * commit when that generation has moved by admission time: a primary that
     * queued across a compaction must not write its pre-compaction body over the
     * reset the compaction performed.
     */
    const estimateRequestCost = async (
      request: Request,
      sessionID: string,
      safetyFactor: number,
    ): Promise<CostEstimate> => {
      const measured = await measureRequest(request, log)
      const previous = bodyMeasure.get(sessionID) ?? { textBytes: 0, images: 0 }
      const generation = resetGeneration.get(sessionID) ?? 0
      // The gateway derives the admission class from the body and the session
      // cursor alone; the plugin uses the same classifier so both sides charge
      // and move the cursor identically for the same request stream.
      const cost = tokenCosts(measured, previous, safetyFactor)
      return {
        cost: { newTokens: cost.newTokens, contextTokens: cost.contextTokens },
        kind: cost.kind,
        commit: () => {
          if (cost.kind === "compaction") {
            bodyMeasure.delete(sessionID)
            resetGeneration.set(sessionID, (resetGeneration.get(sessionID) ?? 0) + 1)
            return
          }
          if (cost.kind !== "primary") return
          if ((resetGeneration.get(sessionID) ?? 0) !== generation) return
          bodyMeasure.set(sessionID, measured.measure)
        },
      }
    }

    await ctx.session.hook("http.request", async (event) => {
      const limit = limits.get(event.model.providerID)
      if (!limit) return

      // Cost first, admission second: the scheduler waits without holding a
      // slot, so a large request cannot park on a slot and starve small ones.
      // A store from an older build may hold a scheduler without this method;
      // estimating is always safe, so it is the fallback.
      const needsEstimate =
        typeof limit.scheduler.costEstimateRequired === "function"
          ? limit.scheduler.costEstimateRequired()
          : true
      const estimate: CostEstimate | undefined = needsEstimate
        ? await estimateRequestCost(
            event.request,
            event.sessionID,
            limit.scheduler.budgetSafetyFactor,
          )
        : undefined
      const cost = estimate?.cost ?? { newTokens: 0, contextTokens: 0 }

      // Give the relay the exact session identity and derived kind the plugin
      // accounted under, so the relay groups sessions and moves cursors the same
      // way instead of falling back to its body-derived identity heuristics.
      try {
        event.request.headers.set("x-relay-session", event.sessionID)
        if (estimate) event.request.headers.set("x-relay-kind", estimate.kind)
        if (typeof event.agent === "string" && event.agent.length > 0) {
          event.request.headers.set("x-relay-agent", event.agent)
        }
      } catch {
        // A request whose headers cannot be mutated is still measured and
        // forwarded; the relay falls back to its own session derivation.
      }

      if (event.kind !== "primary") {
        // Auxiliary requests (title, compaction, generate) hold a concurrency
        // slot like a primary request, so the provider never sees more than the
        // configured maximum, and they are admitted ahead of a waiting primary.
        // They are exempt from the context cap: a compaction resends the whole
        // transcript as one large burst, and the scheduler applies that
        // exemption by lane.
        const slot = await limit.scheduler.acquire(event.sessionID, cost, event.request.signal, "auxiliary")
        estimate?.commit()
        addEntry(event.sessionID, event.model.providerID, event.kind, slot, event.request)
        recordAttempt(event.sessionID, event.model.providerID, { kind: event.kind }, event.request)
        return
      }

      const slot = await limit.scheduler.acquire(event.sessionID, cost, event.request.signal)
      estimate?.commit()
      const entry = addEntry(event.sessionID, event.model.providerID, event.kind, slot, event.request)
      recordAttempt(event.sessionID, event.model.providerID, { kind: "primary", entry })
    })

    /**
     * Distinguishes a slot shortage from a token-budget rejection. A
     * `burst_protection` 429 is answered by pausing the bucket; the other 429
     * codes mean the provider has no free concurrent slot. An unreadable body
     * is treated as capacity pressure, the conservative choice.
     *
     * The body is read from a clone under a hard bound: a 429 whose body never
     * emits a chunk would otherwise leave this hook pending, and with it the
     * request's slot, for as long as the provider keeps the stream open.
     */
    const isCapacityPressure = async (response: Response): Promise<boolean> => {
      // A body another consumer already holds cannot be cloned or read, and a
      // clone of it can still arrive locked. That is unreadable in the sense
      // above, so it is capacity pressure too rather than a rejection of the
      // response hook.
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
      try {
        const body = response.clone().body
        if (!body) return true
        reader = body.getReader()
      } catch {
        return true
      }
      if (!reader) return true
      const decoder = new TextDecoder()
      const readBody = async (): Promise<string> => {
        let text = ""
        while (text.length < 8_192) {
          const { done, value } = await reader.read()
          if (done) break
          text += decoder.decode(value, { stream: true })
        }
        return text
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const stalled = new Promise<"stalled">((resolve) => {
        timer = setTimeout(() => resolve("stalled"), CAPACITY_BODY_TIMEOUT_MS)
      })
      // The abandoned read settles on its own once the reader is cancelled, and
      // its rejection is caught here so a stalled body raises no unhandled one.
      const outcome = await Promise.race([
        readBody().then(
          (text) => ({ text }),
          () => ({ text: undefined }),
        ),
        stalled,
      ])
      if (timer !== undefined) clearTimeout(timer)
      if (outcome === "stalled") {
        // Cancel without awaiting: a source that never emits may also stall its
        // own cancel, and the hook must not wait on it either.
        void reader.cancel().catch(() => {})
        return true
      }
      void reader.cancel().catch(() => {})
      if (outcome.text === undefined) return true
      // Too large to classify: treat it as capacity pressure, the safe side.
      if (outcome.text.length >= 8_192) return true
      try {
        const code = (JSON.parse(outcome.text) as { error?: { code?: string } })?.error?.code
        return code !== "burst_protection"
      } catch {
        return true
      }
    }

    await ctx.session.hook("http.response", async (event) => {
      const limit = limits.get(event.model.providerID)
      const response = event.response

      // A 429 is answered for every kind of request: an auxiliary compaction
      // can exhaust the provider's burst allowance just as a primary request
      // can, and ignoring it left the whole provider unpaused.
      if (response.status === 429) {
        if (await isCapacityPressure(response)) {
          // The provider has no free concurrent slot. A narrower width is the
          // right answer; the token bucket is not what ran out.
          recordFailure(limit)
        } else {
          // `burst_protection`: the new-token allowance is spent. Wait as long
          // as the provider asks, and only that long. A missing header is a
          // one-second wait, never a minute: the provider itself asks for about
          // a second, and a minute-long pause would freeze every request while
          // a full bucket sits unused.
          const seconds = parseRetryAfter(response.headers.get("retry-after"))
          limit?.scheduler.pauseBudget(seconds > 0 ? seconds : 1)
        }
      }

      // A 5xx is a provider stall whether or not its body is drained by the
      // caller, so it is counted here instead of on the retry path, which only
      // sees it when the body was left unread.
      if (response.status >= 500) {
        recordFailure(limit)
        limit?.scheduler.recordStall()
      }

      // An auxiliary response owns the entry keyed by its request and must not
      // fall through to the session's primary entry while that primary body is
      // still streaming. The slot is released on every terminal body event —
      // response end, error, or cancel — and on a response that arrives with no
      // body, mirroring the primary `finish` path. A 2xx body that ends, or that
      // is cancelled after delivering a chunk, is recovery evidence and spends
      // the auxiliary's own record. An error status, a failed body, and a cancel
      // before any chunk keep the record: the retry that follows the failed
      // auxiliary request must consume its own record, not the primary's.
      if (event.kind !== "primary") {
        const entry = byRequest.get(event.request)
        // The response headers have arrived, so the admission lease has done its
        // job: from here the body's own terminal event is the release path.
        if (entry?.leaseTimer) {
          clearTimeout(entry.leaseTimer)
          entry.leaseTimer = undefined
        }
        const recorded = auxAttemptByRequest.get(event.request)
        const served = response.status >= 200 && response.status < 300
        const body = response.body
        if (response.status === 429) entry?.slot.refund()
        if (!body) {
          if (served && recorded) {
            dropAttempt(event.sessionID, event.model.providerID, recorded)
          }
          if (entry) releaseEntry(entry, "response-without-body")
          return
        }
        const auxReader = body.getReader()
        const auxTap = new ChatUsageTap(response.headers.get("content-type"))
        let auxFinished = false
        // Whether the provider body produced output. A body the runtime cancels
        // before any chunk is an aborted request, not a served one; one it
        // cancels after a chunk is the healthy completion signal, because the
        // runtime cancels a completed provider stream instead of reading it to
        // `done`.
        let auxDelivered = false
        const finishAux = (reason: string) => {
          if (auxFinished) return
          auxFinished = true
          const completed =
            reason === "response-end" || (reason === "response-cancel" && auxDelivered)
          if (entry && completed) {
            const actual = auxTap.finish()
            if (actual !== undefined) entry.slot.reconcile(actual)
          }
          if (served && completed) {
            if (recorded) dropAttempt(event.sessionID, event.model.providerID, recorded)
            recordSuccess(limit)
            limit?.scheduler.recordSuccess()
          }
          if (entry) releaseEntry(entry, reason)
        }
        const auxStream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const result = await auxReader.read()
              if (result.done) {
                finishAux("response-end")
                controller.close()
                return
              }
              if (result.value.byteLength > 0) {
                auxDelivered = true
                auxTap.observe(result.value)
              }
              controller.enqueue(result.value)
            } catch (error) {
              finishAux("response-error")
              controller.error(error)
            }
          },
          async cancel(reason) {
            finishAux("response-cancel")
            await auxReader.cancel(reason)
          },
        })
        event.response = new Response(auxStream, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        })
        return
      }
      const entry = byRequest.get(event.request) ?? soleEntry(bySession.get(event.sessionID))
      if (!entry) return
      if (response.status === 429) entry.slot.refund()

      const body = response.body
      if (!body) {
        releaseEntry(entry, "response-without-body")
        return
      }

      const reader = body.getReader()
      const tap = new ChatUsageTap(response.headers.get("content-type"))
      let finished = false
      // Whether the provider body produced output. A body cancelled before any
      // chunk is an aborted request, not a served one; a body cancelled after a
      // chunk is a served response, because the runtime cancels a completed
      // provider stream instead of reading it to `done`.
      let delivered = false
      const finish = (reason: string) => {
        if (finished) return
        finished = true
        const completed =
          reason === "response-end" || (reason === "response-cancel" && delivered)
        if (completed) {
          const actual = tap.finish()
          if (actual !== undefined) entry.slot.reconcile(actual)
        }
        // Only a served request counts as recovery evidence; a 429 or 5xx
        // response that ends its body is still a failure. A 2xx body the client
        // cancels after delivering a chunk is a served response too.
        const served = response.status >= 200 && response.status < 300
        if (served && completed) {
          recordSuccess(limit)
          limit?.scheduler.recordSuccess()
        }
        releaseEntry(entry, reason)
      }

      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const result = await reader.read()
            if (result.done) {
              finish("response-end")
              controller.close()
              return
            }
            if (result.value.byteLength > 0) {
              delivered = true
              tap.observe(result.value)
            }
            controller.enqueue(result.value)
          } catch (error) {
            finish("response-error")
            controller.error(error)
          }
        },
        async cancel(reason) {
          finish("response-cancel")
          await reader.cancel(reason)
        },
      })

      event.response = new Response(stream, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    })

    await ctx.session.hook("retry", async (event) => {
      // The retry event names only the session and provider. The newest
      // recorded attempt says whether it was a primary request (whose slot
      // must be released) or an auxiliary one (which holds a slot but is never
      // released here), so a background compaction retry can never free a
      // primary request that is still streaming, nor over-admit past the
      // configured maximum. A primary shadowed by a newer auxiliary record stays
      // recorded for the retry that later finds it newest, or for idle.
      const attempt = takeAttempt(event.sessionID, event.model.providerID)
      const entry = attempt?.kind === "primary" ? attempt.entry : undefined
      if (entry && !entry.released) releaseEntry(entry, "retry")
      const dispatched = attempt !== undefined

      // Only a capacity signal narrows the width. A 429 is classified by the
      // response hook, which also carries Retry-After; an invalid request, a
      // context-size rejection, or a plan/quota error is not concurrency
      // pressure and must not cost a step.
      const error = event.error ?? {}
      // A rejection produced by this plugin is not a provider stall. Counting
      // it would reopen the breaker on its own output and keep it open forever.
      const message = typeof error.message === "string" ? error.message : ""
      if (/^(request-concurrency-queue:|request cancelled:|subagent launch cancelled:)/.test(message)) {
        return
      }
      if (error.status === 429) return
      // A request that never got a slot was killed by the client's own timeout
      // while queued. That is this plugin's queue, not a provider stall.
      if (!dispatched) return
      // A 5xx already produced a response and was counted by the response hook,
      // so only a transport failure that produced no response counts here.
      if (error.type !== "provider.transport") return
      const limit = limits.get(event.model.providerID)
      recordFailure(limit)
      // An attempt that produced no response is a provider stall: it counts
      // toward the circuit breaker and may shrink the in-flight context cap.
      limit?.scheduler.recordStall()
    })

    // The subagent tool returns as soon as a child is launched, so a permit is
    // bound to the returned session ID and released when that child goes idle.
    // Registered unconditionally: the gate can be enabled or disabled from the
    // Config tab, so the wrapper must read it per call rather than capture it.
    //
    // Child-creating paths enumerated in this harness:
    // - `rg -n 'editor\.(get|update)\("' harness-plugins/opencode_v2/*/src` yields
    //   `editor.get("subagent")` and `editor.update("subagent", …)` in this
    //   wrapper: covered by the bind site below and the gate's reconciliation.
    // - `rg -n 'session\.create\(' harness-plugins/opencode_v2/*/src` yields
    //   `macro-loop/src/index.ts` `ctx.session.create`: macro-loop spawns its
    //   own run sessions directly rather than through the `subagent` tool, so
    //   the gate does not wrap it; it is the task's declared Out of scope entry
    //   (macro-loop's own child liveness).
    const childBelongsToParent = async (child: string, parentID: string): Promise<boolean> => {
      try {
        const record = await withLookupTimeout(
          Promise.resolve().then(() =>
            ctx.session.get({ sessionID: child as Parameters<typeof ctx.session.get>[0]["sessionID"] }),
          ),
        )
        // An unreadable record cannot disprove the result's claim; a readable
        // one must name this launch's session as the child's parent.
        if (!record) return true
        return record.parentID === parentID
      } catch {
        return true
      }
    }
    await ctx.tool.transform((editor) => {
      const tool = editor.get("subagent")
      if (!tool) {
        log("subagent tool not found; fan-out gate inactive")
        return
      }
      const original = tool.execute
      editor.update("subagent", (draft) => {
        draft.execute = async (input: unknown, context: any) => {
          const gate = store.subagents
          if (!gate) return original(input, context)
          const parentID = context?.sessionID ?? "unknown"
          const permit = await gate.acquire(parentID, context?.signal)
          try {
            const result = await original(input, context)
            // A launch with no launching session ID cannot be scoped by any
            // parent listing, so it gives its permit back at tool return.
            if (parentID === "unknown") {
              permit.release()
              return result
            }
            const child = extractSessionID(result)
            if (child && (await childBelongsToParent(child, parentID))) {
              permit.bind(child)
            }
            // Otherwise the launch stays pending with its launching session ID
            // recorded for the reconciler to bind or drop.
            return result
          } catch (error) {
            permit.release()
            throw error
          }
        }
      })
    })

    await ctx.session.hook("experimental.idle", async (event) => {
      releaseSession(event.sessionID, "idle")
    })

    const controller = new AbortController()
    const types = [
      "session.idle",
      "session.deleted",
      "session.execution.failed",
      "session.execution.interrupted",
    ] as const
    const subscription = ctx.event.subscribe({ types, signal: controller.signal })

    const eventLoop = (async () => {
      try {
        for await (const event of subscription) {
          releaseSession(event.data.sessionID, event.type)
        }
      } catch (error) {
        if (!controller.signal.aborted) log("event subscription failed", error)
      }
    })()

    return async () => {
      controller.abort()
      // This instance is no longer live. Dropping its token first makes every
      // entry it created releasable, including one a queued waiter creates in
      // this hook frame after the dispose has finished.
      store.liveInstances.delete(instanceToken)
      // Running entries release their slots, but admission stops first so a
      // freed slot cannot be handed to a waiter this instance can no longer
      // gate. Only the last instance drains: while another location still holds
      // the store, its freed slots must keep being handed out.
      if (store.refcount <= 1) {
        for (const limit of limits.values()) limit.scheduler.beginDrain()
        store.subagents?.beginDrain()
      }
      // Live child sessions keep their permits: they are still running, and the
      // instance that adopts the store releases each one when its own idle
      // event arrives. Releasing them here would let a reload admit a full new
      // fan-out on top of the children it just forgot.
      for (const sessionID of [...bySession.keys()]) {
        const entries = bySession.get(sessionID)
        if (!entries) continue
        // Release every entry whose owner is no longer live: the entries this
        // instance created and those an already-disposed instance left behind.
        // An entry a live instance created is left untouched, so a second live
        // location keeps its entry, its attempt record, and its slot.
        for (const entry of [...entries]) {
          if (store.liveInstances.has(entry.owner)) continue
          releaseEntry(entry, "dispose")
        }
        // Only when no live instance's entry survives in the session may its
        // queued waiters be cancelled and its records dropped. A session that
        // still holds a live instance's entry keeps that instance's waiter and
        // attempt record. A session holding no entry at all is never visited
        // here, so its waiters stay in the store through the grace period.
        const survivors = bySession.get(sessionID)
        if (survivors && survivors.size > 0) continue
        for (const limit of limits.values()) limit.scheduler.cancelSession(sessionID)
        attempts.delete(sessionID)
        bodyMeasure.delete(sessionID)
        resetGeneration.delete(sessionID)
      }
      await eventLoop.catch(() => {})
      unsubscribeStore()
      await registration.dispose()
      releaseStore(store, options.reloadGraceMs ?? fileConfig?.reloadGraceMs ?? 5_000)
    }
  },
})

/**
 * The plugin options' provider setting, which decides whether the snapshot
 * reads the provider set from the file or from the store.
 */
export interface ConfigSnapshotOptions {
  /** The options' provider setting, when one is configured. */
  providers?: string[] | Record<string, number>
  /** The options' shared default maximum for a provider list. */
  maxConcurrency?: number
}

/**
 * The effective settings, with defaults filled in for anything unset.
 *
 * Every live limit is read from the store, whichever source configured it:
 * plugin options, the environment, or the config file. The provider set is the
 * one exception: while a provider-set change waits for a restart the file holds
 * the pending set, so the dialog must show that set and not the store's. The
 * file speaks only when the plugin options carry no provider set of their own —
 * the same `options.providers ?? fileConfig?.providers ?? envProviders()` order
 * the store loaded with — and its value is resolved through
 * `resolveProviderLimits` so a `string[]` becomes a `Record<string, number>` at
 * the shared default the store used.
 */
export function configSnapshot(
  store: Store,
  fileConfig?: RequestConcurrencyQueueFileConfig,
  options: ConfigSnapshotOptions = {},
): ConfigSnapshot {
  const fileProviders = options.providers === undefined ? fileConfig?.providers : undefined
  const providers: Record<string, number> = {}
  if (fileProviders !== undefined && fileProviders !== null) {
    for (const [providerID, maxConcurrency] of resolveProviderLimits(options, fileConfig)) {
      providers[providerID] = maxConcurrency
    }
  } else {
    for (const [providerID, limit] of store.providers) providers[providerID] = limit.maxConcurrency
  }

  // A provider the store gates without a budget reports no entry, so the form
  // shows no fabricated default and an unchanged save leaves the file alone.
  // The budget map names the same provider set the provider map does: a
  // provider the file's pending set no longer names keeps gating requests until
  // the restart, and reporting its budget here would hand it back to the next
  // save, which then writes the removed provider's entry into the file again.
  const tokens: Record<string, { capacity: number; refillPerMinute: number; safetyFactor: number }> = {}
  for (const [providerID, limit] of store.providers) {
    if (!Object.hasOwn(providers, providerID)) continue
    const budget = limit.scheduler.budgetConfig
    if (!budget) continue
    tokens[providerID] = {
      capacity: budget.capacity,
      refillPerMinute: budget.refillPerMinute,
      safetyFactor: budget.safetyFactor,
    }
  }

  // Every provider starts from the one configured scheduler, and `applyConfig`
  // writes one scheduler configuration back to all of them, so the first
  // provider's live values speak for the process. A cap that adaptive control
  // lowered is reported as it stands.
  const [firstProvider] = store.providers.values()
  const liveScheduler = firstProvider?.scheduler
  const scheduler = liveScheduler
    ? {
        contextCapacity: liveScheduler.status().contextCapacity,
        contextCeiling: liveScheduler.contextCeiling,
        reserveShare: liveScheduler.reserveShare,
        smallShare: liveScheduler.smallShare,
        agingMs: liveScheduler.agingMs,
        queueDeadlineMs: liveScheduler.queueDeadlineMs,
        auxiliaryLeaseMs: liveScheduler.auxiliaryLeaseMs,
        breaker: liveScheduler.breakerConfig,
      }
    : {
        contextCapacity: 0,
        contextCeiling: 0,
        reserveShare: 0.25,
        smallShare: 0.1,
        agingMs: 30_000,
        queueDeadlineMs: 0,
        auxiliaryLeaseMs: 330_000,
        breaker: { threshold: 3, cooldownMs: 60_000, mode: "fail" as const },
      }

  return {
    providers,
    // Plugin options win at load, so an edit to the set they own would be
    // discarded on the next reload; the dialog hides add and remove then.
    providerSetEditable: options.providers === undefined,
    tokens,
    scheduler,
    subagents: {
      max: store.subagents?.status().max ?? 0,
      // The gate's live value, not the file's: an options-configured gate has no
      // file entry, and a saved change must read back as what the gate uses.
      hostAware: store.subagents?.hostAware ?? false,
    },
    // The running store is the source of truth for adaptive control: a save
    // applies it there, and the file is only the persistence of that value.
    adaptive: store.adaptive,
  }
}

/** The file operations a save uses, injected so a test can force each failure. */
export interface SaveIo {
  /** Reads the current config file as text; throws when it is absent or unreadable. */
  readFile: (path: string) => string
  /** Moves the temporary file over the config file. */
  rename: (from: string, to: string) => void
}

const defaultSaveIo: SaveIo = {
  readFile: (path) => readFileSync(path, "utf8"),
  rename: renameSync,
}

/**
 * Validates an edited configuration, writes it to the config file, and applies
 * it to the running store. Nothing is written unless every check passes.
 *
 * A failed read or rename leaves the file and the store untouched. An apply
 * that throws after the rename is undone by restoring the bytes read here — or
 * by removing the file when there was none — so the two sides never describe
 * different edits, apart from a provider-set change, which the store defers to
 * a restart.
 */
export function saveConfig(
  store: Store,
  input: ConfigSnapshot,
  filePath = configFilePath(),
  io: SaveIo = defaultSaveIo,
): SaveResult {
  const errors: string[] = []

  for (const [providerID, max] of Object.entries(input.providers)) {
    if (!Number.isInteger(max) || max < 1) {
      errors.push(`providers.${providerID} must be a positive integer`)
    }
  }
  for (const [providerID, budget] of Object.entries(input.tokens)) {
    // The loader accepts any finite positive number here, so the save must too:
    // an unchanged save of a fractional loaded budget has to succeed.
    if (!Number.isFinite(budget.capacity) || budget.capacity <= 0) {
      errors.push(`tokens.${providerID}.capacity must be a finite number greater than zero`)
    }
    if (!Number.isFinite(budget.refillPerMinute) || budget.refillPerMinute <= 0) {
      errors.push(`tokens.${providerID}.refillPerMinute must be a finite number greater than zero`)
    }
    if (!Number.isFinite(budget.safetyFactor) || budget.safetyFactor <= 0) {
      errors.push(`tokens.${providerID}.safetyFactor must be positive`)
    }
  }
  const scheduler = input.scheduler
  if (!Number.isInteger(scheduler.contextCapacity) || scheduler.contextCapacity < 0) {
    errors.push("scheduler.contextCapacity must be a non-negative integer")
  }
  if (!Number.isInteger(scheduler.contextCeiling) || scheduler.contextCeiling < 0) {
    errors.push("scheduler.contextCeiling must be a non-negative integer")
  }
  if (
    scheduler.contextCeiling > 0 &&
    scheduler.contextCapacity > 0 &&
    scheduler.contextCeiling < scheduler.contextCapacity
  ) {
    errors.push("scheduler.contextCeiling must be at least contextCapacity, or 0 for no growth")
  }
  for (const key of ["reserveShare", "smallShare"] as const) {
    const value = scheduler[key]
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      errors.push(`scheduler.${key} must be between 0 and 1`)
    }
  }
  for (const key of ["agingMs", "queueDeadlineMs"] as const) {
    if (!Number.isInteger(scheduler[key]) || scheduler[key] < 0) {
      errors.push(`scheduler.${key} must be a non-negative integer`)
    }
  }
  if (!Number.isInteger(scheduler.auxiliaryLeaseMs) || scheduler.auxiliaryLeaseMs < 300_000) {
    errors.push(
      "scheduler.auxiliaryLeaseMs must be an integer of at least 300000 (the client's header timeout)",
    )
  }
  if (!Number.isInteger(scheduler.breaker.threshold) || scheduler.breaker.threshold < 1) {
    errors.push("scheduler.breaker.threshold must be a positive integer")
  }
  if (!Number.isInteger(scheduler.breaker.cooldownMs) || scheduler.breaker.cooldownMs < 0) {
    errors.push("scheduler.breaker.cooldownMs must be a non-negative integer")
  }
  if (scheduler.breaker.mode !== "fail" && scheduler.breaker.mode !== "wait") {
    errors.push('scheduler.breaker.mode must be "fail" or "wait"')
  }
  if (!Number.isInteger(input.subagents.max) || input.subagents.max < 0) {
    errors.push("subagents.max must be a non-negative integer")
  }
  if (errors.length > 0) return { ok: false, errors, restartRequired: false }

  const tokens: Record<string, TokenBudgetConfig> = {}
  for (const [providerID, budget] of Object.entries(input.tokens)) {
    tokens[providerID] = {
      capacity: budget.capacity,
      refillPerMinute: budget.refillPerMinute,
      safetyFactor: budget.safetyFactor,
    }
  }

  // Read the current file before touching it: a malformed file is reported as a
  // save error, and its exact bytes are what a failed apply is restored to.
  const existing = readExistingConfig(io, filePath)
  if ("error" in existing) return { ok: false, errors: [existing.error], restartRequired: false }

  // The snapshot covers only providers the store gates with a live budget, so a
  // provider outside that set has no entry. Keep the file's own budget for it
  // instead of deleting it on an unchanged save. This map is what the file
  // keeps; `tokens` above is what the store applies, so a provider the store
  // gates without a bucket is never handed its dormant file entry on a save.
  //
  // A provider this save removes loses its budget with its maximum: carrying
  // every uncovered entry over resurrected a removed provider's tokens on each
  // save. An entry is carried only when the previous file did not list it among
  // its providers — a dormant leftover from a hand-edited file — or when the
  // saved set keeps that provider.
  const fileTokens: Record<string, TokenBudgetConfig> = { ...tokens }
  const existingTokens = existing.value?.tokens
  const previousProviders = providerIDSet(existing.value?.providers)
  if (existingTokens && typeof existingTokens === "object" && !Array.isArray(existingTokens)) {
    for (const [providerID, entry] of Object.entries(existingTokens as Record<string, unknown>)) {
      if (providerID in fileTokens) continue
      if (previousProviders.has(providerID) && !(providerID in input.providers)) continue
      fileTokens[providerID] = entry as TokenBudgetConfig
    }
  }

  const next: Record<string, unknown> = {
    ...existing.value,
    providers: input.providers,
    tokens: fileTokens,
    scheduler: {
      contextCapacity: scheduler.contextCapacity,
      contextCeiling: scheduler.contextCeiling,
      reserveShare: scheduler.reserveShare,
      smallShare: scheduler.smallShare,
      agingMs: scheduler.agingMs,
      queueDeadlineMs: scheduler.queueDeadlineMs,
      auxiliaryLeaseMs: scheduler.auxiliaryLeaseMs,
      breaker: scheduler.breaker,
    },
    adaptive: input.adaptive,
  }
  if (input.subagents.max > 0) next.subagents = input.subagents
  else delete next.subagents

  // Write the new file first and rename it into place, then apply it. A failed
  // write or rename leaves both sides on the old configuration. An apply that
  // throws is restored to the bytes read above, or removed when there was no
  // previous file, so the store and the file never describe different edits.
  const temporary = `${filePath}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`)
  } catch (error) {
    return {
      ok: false,
      errors: [`Could not write the settings file: ${errorMessage(error)}`],
      restartRequired: false,
    }
  }

  try {
    io.rename(temporary, filePath)
  } catch (error) {
    try {
      unlinkSync(temporary)
    } catch {
      // The rename failed, so a leftover temporary file is harmless.
    }
    return {
      ok: false,
      errors: [`Could not rename the settings file into place: ${errorMessage(error)}`],
      restartRequired: false,
    }
  }

  let applied: { restartRequired: boolean }
  try {
    applied = applyConfig(store, {
      providers: new Map(Object.entries(input.providers)),
      tokens: new Map(Object.entries(tokens)),
      scheduler: {
        contextCapacity: scheduler.contextCapacity,
        contextCeiling: scheduler.contextCeiling,
        reserveShare: scheduler.reserveShare,
        smallShare: scheduler.smallShare,
        agingMs: scheduler.agingMs,
        queueDeadlineMs: scheduler.queueDeadlineMs,
        auxiliaryLeaseMs: scheduler.auxiliaryLeaseMs,
        breaker: scheduler.breaker,
      },
      subagents:
        input.subagents.max > 0
          ? { max: input.subagents.max, hostAware: input.subagents.hostAware }
          : undefined,
      adaptive: input.adaptive,
    })
  } catch (error) {
    // The up-front validation makes this unreachable in practice; restoring the
    // file keeps it bounded if a store method ever throws.
    try {
      if (existing.bytes === undefined) unlinkSync(filePath)
      else writeFileSync(filePath, existing.bytes)
    } catch {
      // Nothing more can be done here; the save still reports the failure.
    }
    return {
      ok: false,
      errors: [`Could not apply the settings: ${errorMessage(error)}`],
      restartRequired: false,
    }
  }

  return { ok: true, errors: [], restartRequired: applied.restartRequired }
}

/**
 * Reads the current config file through the save seam. A missing file is not an
 * error: it means a fresh install with nothing to preserve or restore.
 */
function readExistingConfig(
  io: SaveIo,
  filePath: string,
): { value?: Record<string, unknown>; bytes?: string } | { error: string } {
  let bytes: string
  try {
    bytes = io.readFile(filePath)
  } catch (error) {
    if (isMissingFile(error)) return { value: undefined }
    return { error: `Failed to read ${filePath}: ${errorMessage(error)}` }
  }
  try {
    const parsed = JSON.parse(bytes) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("config must be a JSON object")
    }
    return { value: parsed as Record<string, unknown>, bytes }
  } catch (error) {
    return { error: `Failed to read ${filePath}: ${errorMessage(error)}` }
  }
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "ENOENT"
  )
}

/**
 * The provider IDs a config file's `providers` value names, whether it holds a
 * list or a per-provider number map. Anything else names no provider.
 */
function providerIDSet(providers: unknown): Set<string> {
  if (Array.isArray(providers)) {
    return new Set(providers.filter((providerID): providerID is string => typeof providerID === "string"))
  }
  if (providers && typeof providers === "object") return new Set(Object.keys(providers))
  return new Set()
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Bounds the child-record read a subagent result must pass before it binds. */
function withLookupTimeout<T>(work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error("session lookup timed out"))
    }, DEFAULT_SESSION_LOOKUP_TIMEOUT_MS)
    timer.unref?.()
    work.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

export function configFilePath(): string {
  const explicit = process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG
  if (explicit) return explicit.startsWith("~") ? join(homedir(), explicit.slice(1)) : explicit
  return join(homedir(), ".config", "opencode", "request-concurrency-queue.json")
}

export function loadConfigFile(filePath = configFilePath()): RequestConcurrencyQueueFileConfig | undefined {
  if (!existsSync(filePath)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("config must be a JSON object")
    }
    return parsed as RequestConcurrencyQueueFileConfig
  } catch (error) {
    throw new Error(`Failed to read ${filePath}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export function resolveSubagents(
  options: RequestConcurrencyQueueOptions,
  fileConfig?: RequestConcurrencyQueueFileConfig,
): SubagentGateOptions | undefined {
  const configured = options.subagents ?? fileConfig?.subagents
  if (!configured) return undefined
  if (typeof configured !== "object" || Array.isArray(configured)) {
    throw new Error("subagents must be an object")
  }
  if (!Number.isInteger(configured.max) || configured.max < 0) {
    throw new Error(`subagents.max must be a non-negative integer, got ${String(configured.max)}`)
  }
  // `max: 0` is the documented "off" value, not an invalid ceiling: `saveConfig`
  // deletes the section on 0 and `configSnapshot` reports 0 for a store with no
  // gate, so a file holding 0 loads as no gate instead of failing setup.
  if (configured.max === 0) return undefined
  return { max: configured.max, hostAware: configured.hostAware ?? false }
}

export function resolveScheduler(
  options: RequestConcurrencyQueueOptions,
  fileConfig?: RequestConcurrencyQueueFileConfig,
): SchedulerConfig | undefined {
  const configured = options.scheduler ?? fileConfig?.scheduler
  if (!configured) return undefined
  const capacity = configured.contextCapacity ?? 0
  if (!Number.isInteger(capacity) || capacity < 0) {
    throw new Error(
      `scheduler.contextCapacity must be a non-negative integer, got ${String(configured.contextCapacity)}`,
    )
  }
  const deadline = configured.queueDeadlineMs
  if (deadline !== undefined && (!Number.isInteger(deadline) || deadline < 0)) {
    throw new Error(
      `scheduler.queueDeadlineMs must be a non-negative integer, got ${String(deadline)}`,
    )
  }
  const ceiling = configured.contextCeiling
  if (ceiling !== undefined && (!Number.isInteger(ceiling) || ceiling < 0)) {
    throw new Error(
      `scheduler.contextCeiling must be a non-negative integer, got ${String(ceiling)}`,
    )
  }
  // The pair `saveConfig` refuses must not load either: a ceiling below the
  // capacity would be clamped by the scheduler and silently cap what the file
  // asked for. `contextCeiling: 0` is the fixed-cap sentinel and stays valid
  // beside any capacity.
  if (ceiling !== undefined && ceiling > 0 && capacity > 0 && ceiling < capacity) {
    throw new Error(
      `scheduler.contextCeiling must be at least contextCapacity, or 0 for no growth; got ${String(ceiling)} below ${String(capacity)}`,
    )
  }
  for (const key of ["reserveShare", "smallShare"] as const) {
    const value = configured[key]
    if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > 1)) {
      throw new Error(`scheduler.${key} must be between 0 and 1, got ${String(value)}`)
    }
  }
  const aging = configured.agingMs
  if (aging !== undefined && (!Number.isInteger(aging) || aging < 0)) {
    throw new Error(`scheduler.agingMs must be a non-negative integer, got ${String(aging)}`)
  }
  const auxiliaryLease = configured.auxiliaryLeaseMs
  if (auxiliaryLease !== undefined && (!Number.isInteger(auxiliaryLease) || auxiliaryLease < 300_000)) {
    throw new Error(
      `scheduler.auxiliaryLeaseMs must be an integer of at least 300000 (the client's header timeout), got ${String(auxiliaryLease)}`,
    )
  }
  const breaker = configured.breaker
  if (breaker) {
    if (breaker.threshold !== undefined && (!Number.isInteger(breaker.threshold) || breaker.threshold < 1)) {
      throw new Error(`scheduler.breaker.threshold must be a positive integer, got ${String(breaker.threshold)}`)
    }
    if (breaker.cooldownMs !== undefined && (!Number.isInteger(breaker.cooldownMs) || breaker.cooldownMs < 0)) {
      throw new Error(`scheduler.breaker.cooldownMs must be a non-negative integer, got ${String(breaker.cooldownMs)}`)
    }
    if (breaker.mode !== undefined && breaker.mode !== "fail" && breaker.mode !== "wait") {
      throw new Error(`scheduler.breaker.mode must be "fail" or "wait", got ${String(breaker.mode)}`)
    }
  }
  return {
    contextCapacity: capacity,
    contextCeiling: configured.contextCeiling,
    reserveShare: configured.reserveShare,
    smallShare: configured.smallShare,
    agingMs: configured.agingMs,
    queueDeadlineMs: deadline,
    auxiliaryLeaseMs: auxiliaryLease,
    breaker,
  }
}

export function resolveTokenBudgets(
  options: RequestConcurrencyQueueOptions,
  fileConfig?: RequestConcurrencyQueueFileConfig,
): Map<string, TokenBudgetOptions> {
  const configured = options.tokens ?? fileConfig?.tokens
  const budgets = new Map<string, TokenBudgetOptions>()
  if (!configured) return budgets

  for (const [providerID, budget] of Object.entries(configured)) {
    if (!providerID) continue
    if (!budget || typeof budget !== "object") {
      throw new Error(`tokens for provider "${providerID}" must be an object`)
    }
    const safetyFactor = budget.safetyFactor
    if (safetyFactor !== undefined && (!Number.isFinite(safetyFactor) || safetyFactor <= 0)) {
      throw new Error(
        `tokens for provider "${providerID}" safetyFactor must be a finite number greater than zero, got ${String(safetyFactor)}`,
      )
    }
    budgets.set(providerID, {
      capacity: budget.capacity,
      refillPerMinute: budget.refillPerMinute,
      safetyFactor,
    })
  }
  return budgets
}

export function resolveProviderLimits(
  options: RequestConcurrencyQueueOptions,
  fileConfig?: RequestConcurrencyQueueFileConfig,
): Map<string, number> {
  const defaultMax = options.maxConcurrency ?? fileConfig?.maxConcurrency ?? envMaxConcurrency() ?? DEFAULT_MAX_CONCURRENCY
  const configured = options.providers ?? fileConfig?.providers ?? envProviders()
  const limits = new Map<string, number>()

  if (!configured) return limits

  if (Array.isArray(configured)) {
    for (const providerID of configured) {
      if (typeof providerID === "string" && providerID.length > 0) limits.set(providerID, defaultMax)
    }
  } else if (typeof configured === "object") {
    for (const [providerID, max] of Object.entries(configured)) {
      if (!providerID) continue
      if (typeof max !== "number") {
        throw new Error(`maxConcurrency for provider "${providerID}" must be a number`)
      }
      limits.set(providerID, max)
    }
  } else {
    // A value that is neither a list nor a map would otherwise match no branch
    // and leave the map empty, so the plugin would load gating nothing while the
    // operator's setting silently did nothing.
    throw new Error(
      `providers must be a provider list or a provider map, got ${typeof configured}`,
    )
  }

  for (const [providerID, max] of limits) {
    if (!Number.isInteger(max) || max < 1) {
      throw new Error(`maxConcurrency for provider "${providerID}" must be a positive integer, got ${String(max)}`)
    }
  }

  return limits
}

export function envProviders(): string[] | Record<string, number> | undefined {
  const raw = process.env.OPENCODE_REQUEST_CONCURRENCY_PROVIDERS
  if (!raw) return undefined

  const value = raw.trim()
  if (value.startsWith("{")) {
    const parsed = JSON.parse(value) as unknown
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const result: Record<string, number> = {}
      for (const [providerID, entry] of Object.entries(parsed as Record<string, unknown>)) {
        const max = typeof entry === "number" ? entry : Number(entry)
        if (!providerID || !Number.isInteger(max) || max < 1) {
          throw new Error(`maxConcurrency for provider "${providerID}" must be a positive integer`)
        }
        result[providerID] = max
      }
      return result
    }
  }

  const defaultMax = envMaxConcurrency() ?? DEFAULT_MAX_CONCURRENCY
  const result: Record<string, number> = {}
  for (const entry of value.split(",").map((item) => item.trim()).filter(Boolean)) {
    const [providerID, rawMax] = entry.split("=")
    if (!providerID) continue
    if (rawMax === undefined) {
      result[providerID] = defaultMax
      continue
    }
    const max = Number(rawMax)
    if (!Number.isInteger(max) || max < 1) {
      throw new Error(`maxConcurrency for provider "${providerID}" must be a positive integer`)
    }
    result[providerID] = max
  }
  return result
}

/**
 * The session's entry when exactly one primary request is unreleased.
 *
 * The response hook prefers the entry keyed by the request object; this is only
 * the fallback for a runtime that hands back a different object. Releasing the
 * wrong entry would free another request's slot, so an ambiguous session
 * releases nothing and lets the idle/delete path clean up.
 */
function soleEntry(entries: Set<Entry> | undefined): Entry | undefined {
  if (!entries) return undefined
  let found: Entry | undefined
  for (const entry of entries) {
    if (entry.released || entry.kind !== "primary") continue
    if (found) return undefined
    found = entry
  }
  return found
}

export interface BodyMeasurement {
  /** The measured text bytes and image count. */
  readonly measure: BodyMeasure
  /** The raw body byte count, before any image payload is subtracted. */
  readonly rawBytes: number
  /** The system text the title classifier reads. */
  readonly systemText: string
  /** The first user text the title classifier reads. */
  readonly firstUserText: string
}

const EMPTY_MEASUREMENT: BodyMeasurement = {
  measure: { textBytes: 0, images: 0 },
  rawBytes: 0,
  systemText: "",
  firstUserText: "",
}

/**
 * Measures one request body exactly as the gateway's `tokens::facts` does.
 *
 * The declared `content-length` is never trusted: the actual body bytes are
 * read and counted. A body at or below `IMAGE_SCAN_BYTES`, or one whose raw
 * bytes carry neither a `;base64,` marker nor a 2,048-character base64 run, is
 * charged entirely by its byte count. Above the threshold and carrying a
 * marker, the body is parsed and every declared image payload is subtracted
 * from the text count and charged as one image.
 */
export async function measureBody(
  request: Request,
  log: (...args: unknown[]) => void,
): Promise<BodyMeasure> {
  return (await measureRequest(request, log)).measure
}

/** Measures the body and extracts the texts the title classifier reads. */
export async function measureRequest(
  request: Request,
  log: (...args: unknown[]) => void,
): Promise<BodyMeasurement> {
  try {
    const body = request.clone().body
    if (!body) return EMPTY_MEASUREMENT
    const reader = body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        chunks.push(value)
        total += value.byteLength
      }
    } finally {
      reader.releaseLock()
    }
    const bytes = concatBytes(chunks, total)
    return measureBytes(bytes, total)
  } catch (error) {
    log("token estimate skipped", error)
    return EMPTY_MEASUREMENT
  }
}

/** Joins the streamed chunks into one buffer; a lone chunk is returned as it came. */
function concatBytes(chunks: Uint8Array[], total: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/** Mirrors the gateway's `tokens::facts` over one complete body. */
function measureBytes(bytes: Uint8Array, rawBytes: number): BodyMeasurement {
  let parsed: unknown
  let hasJson = false
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes))
    hasJson = true
  } catch {
    // Malformed JSON is measured by its raw byte count, with no texts.
  }
  let measure: BodyMeasure = { textBytes: rawBytes, images: 0 }
  if (hasJson && rawBytes > IMAGE_SCAN_BYTES && mayCarryImage(bytes)) {
    const totals = { images: 0, bytes: 0 }
    collectImages(parsed, false, totals)
    measure = {
      textBytes: Math.max(0, rawBytes - totals.bytes),
      images: totals.images,
    }
  }
  const [systemText, firstUserText] = hasJson ? extractTexts(parsed) : ["", ""]
  return { measure, rawBytes, systemText, firstUserText }
}

/**
 * Whether a raw body carries a shape a base64 image payload takes.
 *
 * Matching on the bytes keeps the text-only path free of a decoded string and a
 * parse. The check is deliberately coarse: a false positive costs one parse and
 * changes no measurement, while a miss would charge image bytes as text. A
 * `;base64,` marker or a run of 2048 base64 characters is enough. The scan
 * steps over the two-byte `\n`, `\r`, and `\/` escapes so a payload wrapped
 * with them still reads as one run; a `\uXXXX` escape is not resolved, which is
 * the boundary of this prefilter.
 */
function mayCarryImage(bytes: Uint8Array): boolean {
  let run = 0
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index]
    if (byte === 0x3b /* ; */ && matchesBase64Marker(bytes, index)) return true
    if (byte === 0x5c /* \ */ && index + 1 < bytes.length) {
      const next = bytes[index + 1]
      if (next === 0x6e /* n */ || next === 0x72 /* r */ || next === 0x2f /* / */) {
        index += 1
        run += 1
        if (run >= BASE64_RUN_BYTES) return true
        continue
      }
    }
    if (isBase64Byte(byte)) {
      run += 1
      if (run >= BASE64_RUN_BYTES) return true
      continue
    }
    run = 0
  }
  return false
}

/** Whether `;base64,` starts at `start`, ignoring ASCII case. */
function matchesBase64Marker(bytes: Uint8Array, start: number): boolean {
  if (start + BASE64_MARKER.length > bytes.length) return false
  for (let offset = 0; offset < BASE64_MARKER.length; offset += 1) {
    if (lowerAscii(bytes[start + offset]) !== BASE64_MARKER[offset]) return false
  }
  return true
}

function lowerAscii(byte: number): number {
  return byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte
}

/** The characters a base64 payload is made of, including its `=` padding. */
function isBase64Byte(byte: number): boolean {
  return (
    (byte >= 0x41 && byte <= 0x5a) ||
    (byte >= 0x61 && byte <= 0x7a) ||
    (byte >= 0x30 && byte <= 0x39) ||
    byte === 0x2b /* + */ ||
    byte === 0x2f /* / */ ||
    byte === 0x3d /* = */
  )
}

interface ImageTotals {
  images: number
  bytes: number
}

/** Walks the JSON document, counting only declared image payloads. */
function collectImages(value: unknown, inImagePart: boolean, totals: ImageTotals): void {
  if (typeof value === "string") {
    if (isDeclaredImage(value, inImagePart)) {
      totals.images += 1
      totals.bytes += Buffer.byteLength(value, "utf8")
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectImages(item, inImagePart, totals)
    return
  }
  if (value !== null && typeof value === "object") {
    const map = value as Record<string, unknown>
    const imagePart = inImagePart || isImagePart(map)
    for (const child of Object.values(map)) collectImages(child, imagePart, totals)
  }
}

function isImagePart(map: Record<string, unknown>): boolean {
  const type = map.type
  return type === "image" || type === "image_url" || type === "input_image"
}

function isDeclaredImage(text: string, inImagePart: boolean): boolean {
  if (isImageDataUri(text)) return true
  return inImagePart && isBase64Blob(text)
}

/** A `data:image/<subtype>[;param...];base64,<payload>` URI. */
function isImageDataUri(text: string): boolean {
  if (!text.startsWith("data:")) return false
  const comma = text.indexOf(",")
  if (comma < 0) return false
  const metadata = asciiLower(text.slice(5, comma))
  if (!metadata.endsWith(";base64")) return false
  const media = metadata.slice(0, metadata.length - ";base64".length)
  const kind = media.split(";")[0] ?? ""
  return kind.startsWith("image/")
}

/** A base64 blob of at least 2,048 characters (base64 or ASCII whitespace). */
function isBase64Blob(text: string): boolean {
  if (Array.from(text).length < 2_048) return false
  for (const char of text) {
    const code = char.codePointAt(0) ?? -1
    if (!(isAsciiBase64Code(code) || isAsciiWhitespaceCode(code))) return false
  }
  return true
}

function isAsciiBase64Code(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x2b ||
    code === 0x2f ||
    code === 0x3d
  )
}

function isAsciiWhitespaceCode(code: number): boolean {
  return code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d || code === 0x20
}

function asciiLower(text: string): string {
  let out = ""
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    out += code >= 0x41 && code <= 0x5a ? String.fromCharCode(code + 0x20) : char
  }
  return out
}

/** The system text and first user text, matching the gateway's `extract_texts`. */
function extractTexts(value: unknown): [string, string] {
  let system = ""
  let firstUser = ""
  let foundUser = false
  const top = asObject(value)
  if (top && "system" in top) system += textOf(top.system)
  if (top && Array.isArray(top.messages)) {
    for (const item of top.messages) {
      const message = asObject(item)
      if (!message) continue
      const role = typeof message.role === "string" ? message.role : ""
      if (role === "system" && system.length === 0) {
        if ("content" in message) system += textOf(message.content)
      } else if (role === "user" && !foundUser) {
        if ("content" in message) {
          firstUser += textOf(message.content)
          foundUser = true
        }
      }
    }
  }
  return [system, firstUser]
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function textOf(value: unknown): string {
  if (typeof value === "string") return filterBilling(value)
  if (Array.isArray(value)) return value.map(textOf).join("")
  const object = asObject(value)
  if (object && typeof object.text === "string") return filterBilling(object.text)
  return ""
}

function filterBilling(text: string): string {
  return text.trimStart().startsWith("x-anthropic-billing-header") ? "" : text
}

/** The gateway's costs for one measured body against a session cursor. */
export function tokenCosts(
  measured: BodyMeasurement,
  cursor: BodyMeasure,
  safetyFactor: number,
): { kind: RequestKind; newTokens: number; contextTokens: number } {
  const kind = classifyBody(
    measured.rawBytes,
    cursor.textBytes,
    measured.systemText,
    measured.firstUserText,
  )
  const contextTokens =
    estimateTokens(measured.measure.textBytes, safetyFactor) +
    measured.measure.images * IMAGE_TOKENS
  const newTokens =
    kind === "primary"
      ? estimateTokens(
          Math.max(0, measured.measure.textBytes - cursor.textBytes),
          safetyFactor,
        ) + Math.max(0, measured.measure.images - cursor.images) * IMAGE_TOKENS
      : contextTokens
  return { kind, newTokens, contextTokens }
}

/** The gateway's server-derived admission class, from body and cursor alone. */
function classifyBody(
  bodyLen: number,
  cursorTextBytes: number,
  systemText: string,
  firstUserText: string,
): RequestKind {
  if (cursorTextBytes > 0 && bodyLen * 100 <= cursorTextBytes * 70) return "compaction"
  if (bodyLen < 4_096 && titleShaped(systemText, firstUserText)) return "title"
  return "primary"
}

function titleShaped(systemText: string, firstUserText: string): boolean {
  const text = asciiLower(`${systemText} ${firstUserText}`)
  return (
    text.includes("title") &&
    ["generate", "write", "create", "summar", "short"].some((needle) => text.includes(needle))
  )
}

function envMaxConcurrency(): number | undefined {
  const raw = process.env.OPENCODE_REQUEST_CONCURRENCY_MAX
  if (!raw) return undefined
  const value = Number(raw)
  return Number.isInteger(value) && value > 0 ? value : undefined
}

function envLog(): boolean {
  return process.env.OPENCODE_REQUEST_CONCURRENCY_LOG === "1"
}
