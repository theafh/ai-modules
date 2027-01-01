import { Plugin } from "@opencode/plugin"
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { estimateText } from "./budget.js"
import {
  estimateMessages,
  estimateRequestSize,
  hasInstructionKey,
  lastAssistantMeasurement,
} from "./estimator.js"
import { computeKeepBoundary } from "./keep.js"
import { loadConfigFile, logFilePath, resolveOptions, type SmartCompactingOptions } from "./options.js"
import {
  buildSummaryPrompts,
  combineSummary,
  fingerprintOf,
  isSummaryFresh,
  prefixMatches,
  type HeldSummary,
  type ModelRefLike,
  type SummaryFingerprint,
} from "./summary.js"
import { hashText } from "./messages.js"

export {
  BYTES_PER_TOKEN,
  estimateText,
  estimateTokens,
} from "./budget.js"
export {
  estimateMessage,
  estimateMessages,
  estimateRequestSize,
  estimateSystem,
  estimateTools,
  lastAssistantMeasurement,
  usageTotal,
} from "./estimator.js"
export { computeKeepBoundary } from "./keep.js"
export {
  formatTranscript,
  formatTranscriptMessage,
  hashText,
  messageID,
  messageKey,
  messageRole,
  messageText,
} from "./messages.js"
export {
  DEFAULT_OPTIONS,
  DEFAULT_PIN_ENTRIES,
  configFilePath,
  loadConfigFile,
  logFilePath,
  resolveOptions,
  type SmartCompactingFileConfig,
  type SmartCompactingOptions,
} from "./options.js"
export {
  SUMMARY_REQUEST_TOKEN_LIMIT,
  buildSummaryPrompt,
  buildSummaryPrompts,
  combineSummary,
  fingerprintOf,
  instructionsHashFromSystem,
  isSummaryFresh,
  prefixMatches,
  summaryCoversTail,
  uncoveredTailTokens,
  type HeldSummary,
  type ModelRefLike,
  type SummaryFingerprint,
} from "./summary.js"

/**
 * The gateway's cold-context token limit. A substituted request estimated
 * above this is withheld and sent uncompacted instead of being rejected.
 */
export const GATEWAY_COLD_TOKEN_LIMIT = 350_000
const HOUR_MS = 3_600_000
/** Hard timeout for reading a cloned 4xx response body. */
const RESPONSE_BODY_TIMEOUT_MS = 250
/** Byte cap on the cloned 4xx response body read for classification. */
const RESPONSE_BODY_BYTE_CAP = 8_192
/** Largest pinned guardrail entry, in UTF-8 bytes, that will be pinned. */
const MAX_PIN_ENTRY_BYTES = 65_536

/** The storage key holding one session's rolling summary. */
export function summaryStorageKey(sessionID: string): string {
  return `smart-compacting:summary:${sessionID}`
}

/** The storage key holding one session's last-request and force state. */
export function requestStorageKey(sessionID: string): string {
  return `smart-compacting:request:${sessionID}`
}

export type RequestDecision =
  | "substituted"
  | "withheld"
  | "skipped-warm"
  | "skipped-no-summary"
  | "skipped-below-trigger"

interface RequestState {
  lastRequestAt?: number
  model?: string
  instructionsHash?: string
  firstMessageKey?: string
  toolsHash?: string
  force?: boolean
  lastRejectionAt?: number
  failedSummaryKey?: string
  /** Whether the previous outgoing request was substituted with a summary. */
  substituted?: boolean
  /** Whether the previous request's last turn alone exceeded `keepSize`. */
  oversizedLastTurn?: boolean
  /** Count of requests where `substitute` was true. */
  substitutions?: number
  /** Count of requests substituted through the force branch. */
  forcedSubstitutions?: number
  /** Outcome of the most recent `context` hook decision. */
  lastDecision?: RequestDecision
  /** Epoch milliseconds when `lastDecision` was recorded. */
  lastDecisionAt?: number
  /** Count of `compaction` hook calls that served the held summary. */
  compactionHookServes?: number
}

interface CachedRequest {
  readonly messages: ReadonlyArray<unknown>
  readonly system: ReadonlyArray<unknown>
  readonly tools: Record<string, unknown> | undefined
  readonly model: ModelRefLike | undefined
  readonly fingerprint: SummaryFingerprint
  readonly estimate: number
  readonly cold: boolean
}

interface PinnedEntry {
  readonly key: string
  readonly text: string
}

interface StoredContextMessage {
  readonly type?: string
  readonly role?: string
  readonly model?: ModelRefLike
  readonly tokens?: {
    input?: number
    output?: number
    reasoning?: number
    cache?: { read?: number; write?: number }
  }
}

function withPinnedParts(
  system: ReadonlyArray<unknown>,
  pinned: ReadonlyArray<PinnedEntry>,
): Array<unknown> {
  const next = [...system]
  for (const entry of pinned) {
    if (hasInstructionKey(next, entry.key)) continue
    next.push({
      type: "text",
      text: entry.text,
      metadata: { experimental: { instructions: { key: entry.key, text: entry.text } } },
    })
  }
  return next
}

export default Plugin.define({
  id: "smart-compacting",
  async setup(ctx) {
    const runtime = ctx as any
    let fileConfig: ReturnType<typeof loadConfigFile>
    if (ctx.options === undefined) {
      try {
        fileConfig = loadConfigFile()
      } catch (error) {
        console.warn("[smart-compacting] config load failed; using defaults", error)
      }
    }
    const options: SmartCompactingOptions = resolveOptions(
      ctx.options as Partial<SmartCompactingOptions> | undefined,
      fileConfig,
    )
    const pinnedInstructionKeys = new Set(Object.keys(options.pinEntries))
    const clock = options.now ?? Date.now
    const summaryExceedsCap = (summary: string): boolean =>
      estimateText(summary) > options.summarySize
    const retainedLogPath = logFilePath()
    const formatLogArg = (arg: unknown): string => {
      if (typeof arg === "string") return arg
      if (arg instanceof Error) return arg.message
      try {
        const json = JSON.stringify(arg)
        if (json !== undefined) return json
      } catch {}
      return String(arg)
    }
    const info = (...args: unknown[]) => {
      if (!options.log) return
      const line = `${new Date(clock()).toISOString()} [smart-compacting] ${args
        .map(formatLogArg)
        .join(" ")}`
      console.log(line)
      try {
        mkdirSync(dirname(retainedLogPath), { recursive: true })
        appendFileSync(retainedLogPath, `${line}\n`)
      } catch (error) {
        console.error("[smart-compacting] failed to append retained log", error)
      }
    }
    const warn = (...args: unknown[]) => console.warn("[smart-compacting]", ...args)
    const logError = (...args: unknown[]) => console.error("[smart-compacting]", ...args)

    // Per-instance caches over `ctx.storage`. `summaryCache` holds positive
    // entries only, so a miss re-reads storage and sees a later write.
    const summaryCache = new Map<string, HeldSummary>()
    const requestCache = new Map<string, RequestState | null>()
    const pinnedCache = new Map<string, ReadonlyArray<PinnedEntry>>()
    const lastRequestCache = new Map<string, CachedRequest>()

    const readSummary = async (sessionID: string): Promise<HeldSummary | undefined> => {
      const cached = summaryCache.get(sessionID)
      if (cached !== undefined) return cached
      let raw: unknown
      try {
        raw = await runtime.storage.get(summaryStorageKey(sessionID))
      } catch {
        raw = undefined
      }
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        const held = raw as HeldSummary
        if (typeof held.summary === "string" && typeof held.coveredEnd === "number") {
          summaryCache.set(sessionID, held)
          return held
        }
      }
      return undefined
    }

    const writeSummary = async (sessionID: string, held: HeldSummary): Promise<void> => {
      summaryCache.set(sessionID, held)
      try {
        await runtime.storage.set(summaryStorageKey(sessionID), held as any)
      } catch (error) {
        logError("failed to persist summary", error)
      }
    }

    const readRequestState = async (sessionID: string): Promise<RequestState | undefined> => {
      const cached = requestCache.get(sessionID)
      if (cached !== undefined) return cached ?? undefined
      let raw: unknown
      try {
        raw = await runtime.storage.get(requestStorageKey(sessionID))
      } catch {
        raw = undefined
      }
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        const state = raw as RequestState
        requestCache.set(sessionID, state)
        return state
      }
      requestCache.set(sessionID, null)
      return undefined
    }

    const writeRequestState = async (sessionID: string, state: RequestState): Promise<void> => {
      requestCache.set(sessionID, state)
      try {
        await runtime.storage.set(requestStorageKey(sessionID), state as any)
      } catch (error) {
        logError("failed to persist request state", error)
      }
    }

    // Serialize each session's read-modify-write so two concurrent updates
    // (a response-hook rejection and a context-hook request write) cannot both
    // read the same state and have the later write overwrite the earlier one.
    const requestUpdateQueues = new Map<string, Promise<void>>()
    const updateRequestState = (
      sessionID: string,
      update: (state: RequestState) => RequestState,
    ): Promise<void> => {
      const previous = requestUpdateQueues.get(sessionID) ?? Promise.resolve()
      const run = previous.then(async () => {
        const existing = (await readRequestState(sessionID)) ?? {}
        await writeRequestState(sessionID, update({ ...existing }))
      })
      const settled = run.catch(() => {})
      requestUpdateQueues.set(sessionID, settled)
      void settled.then(() => {
        if (requestUpdateQueues.get(sessionID) === settled) {
          requestUpdateQueues.delete(sessionID)
        }
      })
      return run
    }

    const ensurePinnedEntries = async (sessionID: string): Promise<ReadonlyArray<PinnedEntry>> => {
      const cached = pinnedCache.get(sessionID)
      if (cached) return cached
      const directory = typeof runtime.location?.directory === "string" ? runtime.location.directory : ""
      const entries: PinnedEntry[] = []
      for (const [key, relativePath] of Object.entries(options.pinEntries)) {
        if (typeof relativePath !== "string" || relativePath.length === 0) continue
        const filePath = join(directory, relativePath)
        if (!existsSync(filePath)) continue
        let bytes: Buffer
        try {
          bytes = readFileSync(filePath)
        } catch (error) {
          warn("could not read pinned entry", { key, path: filePath }, error)
          continue
        }
        if (bytes.length > MAX_PIN_ENTRY_BYTES) {
          warn(
            `skipping pinned entry ${key}: ${bytes.length} bytes exceeds ${MAX_PIN_ENTRY_BYTES} bytes`,
          )
          continue
        }
        const text = bytes.toString("utf8")
        try {
          await runtime.session.instructions.entry.put({ sessionID, key, value: text })
        } catch (error) {
          warn("could not write pinned entry", { key }, error)
        }
        entries.push({ key, text })
      }
      pinnedCache.set(sessionID, entries)
      return entries
    }

    const generateSummary = async (
      sessionID: string,
      cached: CachedRequest,
    ): Promise<HeldSummary | undefined> => {
      const { messages, model, fingerprint } = cached
      if (messages.length === 0) return undefined

      const boundary = computeKeepBoundary(messages, {
        keepSize: options.keepSize,
        minTailTurns: options.minTailTurns,
      })
      const coveredEnd = boundary.startIndex
      if (coveredEnd <= 0) return undefined

      const existing = await readSummary(sessionID)
      let previousSummary = ""
      let from = 0
      let extend = false
      if (existing && prefixMatches(existing, fingerprint)) {
        // An over-cap held summary is regenerated from the covered range before
        // the reuse and delta-extension branches run, so it is never reused
        // unchanged even when its coveredEnd also sits past the keep boundary.
        const existingOverCap = summaryExceedsCap(existing.summary)
        if (existingOverCap) {
          info("regenerating over-cap held summary", {
            sessionID,
            coveredEnd,
            summaryTokens: estimateText(existing.summary),
            summarySize: options.summarySize,
          })
        } else if (existing.coveredEnd >= coveredEnd && existing.coveredEnd <= messages.length) {
          // A held summary whose coveredEnd sits at or past the keep boundary
          // already covers the kept tail. Reusing it unchanged keeps its
          // recorded coveredEnd so a later forward extension starts from the
          // same index instead of re-summarising covered messages.
          info("summary reused", { sessionID, coveredEnd: existing.coveredEnd })
          return existing
        } else if (existing.coveredEnd > 0 && existing.coveredEnd < coveredEnd) {
          previousSummary = existing.summary
          from = existing.coveredEnd
          extend = true
        }
      }

      const delta = messages.slice(from, coveredEnd)
      if (delta.length === 0) return existing
      const prompts = buildSummaryPrompts(delta)
      const failureKey = hashText(
        [
          fingerprint.model,
          fingerprint.instructionsHash,
          fingerprint.firstMessageKey,
          String(options.summarySize),
          ...prompts,
        ].join("\u0000"),
      )
      const requestState = await readRequestState(sessionID)
      if (requestState?.failedSummaryKey === failureKey) {
        info("skipping unchanged failed summary preparation", { sessionID })
        return undefined
      }

      const recordFailure = async () => {
        await updateRequestState(sessionID, (state) => ({
          ...state,
          failedSummaryKey: failureKey,
        }))
      }
      const clearFailure = async () => {
        if (requestState?.failedSummaryKey === undefined) return
        await updateRequestState(sessionID, (state) => {
          const { failedSummaryKey: _cleared, ...rest } = state
          return rest
        })
      }

      const agent = await runtime.agent
        .get({ agentID: "compaction" })
        .catch(() => undefined)
      const summarizerModel = (agent?.data?.model as ModelRefLike | undefined) ?? model

      let text = ""
      try {
        for (const prompt of prompts) {
          const generated: unknown = await runtime.experimental.generate.text({
            prompt,
            ...(summarizerModel ? { model: summarizerModel } : {}),
          })
          const chunkText =
            typeof generated === "string"
              ? generated
              : typeof (generated as { text?: unknown })?.text === "string"
                ? ((generated as { text: string }).text)
                : ""
          if (!chunkText) {
            logError("summary preparation returned no text")
            await recordFailure()
            return undefined
          }
          text = text ? combineSummary(text, chunkText) : chunkText
        }
      } catch (error) {
        logError("summary preparation failed", error)
        await recordFailure()
        return undefined
      }
      await clearFailure()

      const summary = extend ? combineSummary(previousSummary, text) : text
      if (summaryExceedsCap(summary)) {
        info("withheld over-cap summary preparation", {
          sessionID,
          coveredEnd,
          summaryTokens: estimateText(summary),
          summarySize: options.summarySize,
        })
        await recordFailure()
        return undefined
      }

      const held: HeldSummary = {
        summary,
        coveredEnd,
        tailLength: messages.length - coveredEnd,
        model: fingerprint.model,
        instructionsHash: fingerprint.instructionsHash,
        firstMessageKey: fingerprint.firstMessageKey,
        updatedAt: clock(),
      }
      await writeSummary(sessionID, held)
      info("summary prepared", { sessionID, coveredEnd, extended: extend })
      return held
    }

    const prepareSummary = async (sessionID: string): Promise<void> => {
      // Derive the fingerprint and estimate only from a recorded request.
      // Without one there is no faithful fingerprint to store, and a summary
      // prepared from the stored context would never match the next real
      // request and force a full re-summarization; wait for the next
      // recorded request instead.
      const cached = lastRequestCache.get(sessionID)
      if (!cached) return
      // `session.step.ended` preparation is warm-only: a cold request is
      // refreshed inside the `context` hook before substitution.
      if (cached.cold) return
      if (cached.estimate < options.triggerSize - options.prepareMargin) return
      await generateSummary(sessionID, cached)
    }

    // Sweep stale request keys once before the session hooks are registered:
    // the per-instance caches are still empty, so a swept key has no cached
    // entry to resurrect it. Only request keys are removed; a session's summary
    // key stays in place because `readSummary` does not depend on request state.
    const sweepStaleRequestKeys = async (): Promise<void> => {
      const now = clock()
      const ttlMs = options.requestKeyTtlHours * HOUR_MS
      let after: string | undefined
      for (;;) {
        let page: any
        try {
          page = await runtime.storage.scan({
            prefix: "smart-compacting:request:",
            ...(after !== undefined ? { after } : {}),
          })
        } catch (error) {
          logError("request-key sweep scan failed", error)
          return
        }
        const entries: Array<{ key?: unknown; value?: unknown }> = Array.isArray(page?.entries)
          ? page.entries
          : []
        for (const entry of entries) {
          if (typeof entry?.key !== "string") continue
          const state = entry.value
          const timestamps =
            state && typeof state === "object" && !Array.isArray(state)
              ? [(state as RequestState).lastRequestAt, (state as RequestState).lastRejectionAt].filter(
                  (value): value is number => typeof value === "number" && Number.isFinite(value),
                )
              : []
          const latest = timestamps.length > 0 ? Math.max(...timestamps) : undefined
          if (latest !== undefined && now - latest <= ttlMs) continue
          try {
            await runtime.storage.remove(entry.key)
          } catch (error) {
            logError("failed to remove stale request key", entry.key, error)
          }
        }
        const next = page?.next
        if (typeof next !== "string" || next.length === 0) break
        after = next
      }
    }

    await sweepStaleRequestKeys()

    await runtime.session.hook("context", async (event: any) => {
      const sessionID = String(event.sessionID)
      const now = clock()
      const originalSystem: ReadonlyArray<unknown> = Array.isArray(event.system)
        ? [...event.system]
        : []
      const originalMessages: ReadonlyArray<unknown> = Array.isArray(event.messages)
        ? [...event.messages]
        : []
      const fingerprint = fingerprintOf({
        model: event.model as ModelRefLike | undefined,
        system: originalSystem,
        messages: originalMessages,
        tools: event.tools as Record<string, unknown> | undefined,
        pinnedInstructionKeys,
      })

      let contextList: StoredContextMessage[] = []
      try {
        contextList = (await runtime.session.context({ sessionID })) as StoredContextMessage[]
      } catch {
        contextList = []
      }
      const pinned = await ensurePinnedEntries(sessionID)
      const requestState = (await readRequestState(sessionID)) ?? {}
      const estimate = estimateRequestSize({
        system: originalSystem,
        tools: event.tools as Record<string, unknown> | undefined,
        messages: originalMessages,
        context: contextList,
        pinned,
        substituted: requestState.substituted === true,
      })
      // The new-token delta is the trailing-message estimate after the last
      // assistant measurement, not the gateway's whole-body minus previous
      // usage. A request with no last assistant measurement has no delta.
      const measurement = lastAssistantMeasurement(contextList)
      const trailingCount = measurement
        ? Math.min(measurement.trailingCount, originalMessages.length)
        : 0
      const newTokens =
        trailingCount > 0
          ? estimateMessages(originalMessages.slice(originalMessages.length - trailingCount))
          : 0
      let held = await readSummary(sessionID)

      const cold =
        requestState.lastRequestAt === undefined ||
        now - requestState.lastRequestAt > options.coldAfterHours * HOUR_MS ||
        requestState.model !== fingerprint.model ||
        requestState.instructionsHash !== fingerprint.instructionsHash ||
        requestState.firstMessageKey !== fingerprint.firstMessageKey ||
        requestState.toolsHash !== fingerprint.toolsHash

      const cached: CachedRequest = {
        messages: originalMessages,
        system: originalSystem,
        tools: event.tools as Record<string, unknown> | undefined,
        model: event.model as ModelRefLike | undefined,
        fingerprint,
        estimate,
        cold,
      }
      lastRequestCache.set(sessionID, cached)

      const summaryCheck = {
        ...fingerprint,
        messages: originalMessages,
        keepSize: options.keepSize,
        minTailTurns: options.minTailTurns,
      }
      const fresh = held ? isSummaryFresh(held, summaryCheck) : false
      const heldOverCap = held ? summaryExceedsCap(held.summary) : false
      if (cold && estimate >= options.triggerSize && (!fresh || heldOverCap)) {
        const refreshed = await generateSummary(sessionID, cached)
        if (refreshed) held = refreshed
      }

      // Substitution requires a fresh summary: the prefix identity must match
      // and the summary must cover the kept tail without a gap. On the cold
      // path the refresh above runs first, so a prefix-mismatched held summary
      // is not substituted when the refresh call rejects; on a later warm
      // request it stays unsubstituted until a refresh succeeds too.
      const valid = held ? isSummaryFresh(held, summaryCheck) : false

      const force = requestState.force === true
      let decision: RequestDecision
      if (force) {
        decision = valid ? "substituted" : "skipped-no-summary"
      } else if (estimate >= options.triggerSize) {
        if (options.autoCompact) decision = valid ? "substituted" : "skipped-no-summary"
        else if (cold) decision = valid ? "substituted" : "skipped-no-summary"
        else if (newTokens >= options.newTokenTriggerSize)
          decision = valid ? "substituted" : "skipped-no-summary"
        else decision = "skipped-warm"
      } else {
        decision = "skipped-below-trigger"
      }
      let substitute = decision === "substituted"

      const boundary = computeKeepBoundary(originalMessages, {
        keepSize: options.keepSize,
        minTailTurns: options.minTailTurns,
        onWarning: warn,
      })
      const oversizedLastTurn = boundary.warning !== undefined
      await updateRequestState(sessionID, (state) => ({ ...state, oversizedLastTurn }))

      event.system = withPinnedParts(originalSystem, pinned)
      if (substitute && held && summaryExceedsCap(held.summary)) {
        substitute = false
        decision = "withheld"
        info("withheld substitution: held summary exceeds summarySize", {
          sessionID,
          summaryTokens: estimateText(held.summary),
          summarySize: options.summarySize,
        })
      }
      if (substitute && held) {
        const substitutedSystem = [
          ...(event.system as unknown[]),
          {
            type: "text",
            text: held.summary,
            metadata: { smartCompacting: { kind: "summary" } },
          },
        ]
        const compactedEstimate = estimateRequestSize({
          system: substitutedSystem,
          tools: event.tools as Record<string, unknown> | undefined,
          messages: boundary.kept,
        })
        if (compactedEstimate > GATEWAY_COLD_TOKEN_LIMIT) {
          substitute = false
          decision = "withheld"
          info("withheld substitution: compacted request exceeds gateway cold limit", {
            sessionID,
            estimate,
            compactedEstimate,
            limit: GATEWAY_COLD_TOKEN_LIMIT,
            kept: boundary.kept.length,
          })
        } else {
          event.messages = [...boundary.kept]
          event.system = substitutedSystem
          info("substituted compacted request", {
            sessionID,
            estimate,
            kept: boundary.kept.length,
            coveredEnd: held.coveredEnd,
            force,
          })
        }
      }

      // Merge through updateRequestState so writes that landed while this hook
      // awaited (a response-hook rejection's force/lastRejectionAt, a cold-path
      // refresh's failedSummaryKey) are carried forward rather than overwritten
      // by a spread of the request state read at the start of the hook.
      await updateRequestState(sessionID, (state) => ({
        ...state,
        lastRequestAt: now,
        model: fingerprint.model,
        instructionsHash: fingerprint.instructionsHash,
        firstMessageKey: fingerprint.firstMessageKey,
        toolsHash: fingerprint.toolsHash,
        // Clear the force flag only when a substitution was actually applied;
        // a forced request with no valid held summary keeps the flag so a later
        // request can substitute.
        ...(substitute ? { force: false } : {}),
        substituted: substitute,
        oversizedLastTurn,
        substitutions: (state.substitutions ?? 0) + (substitute ? 1 : 0),
        forcedSubstitutions: (state.forcedSubstitutions ?? 0) + (substitute && force ? 1 : 0),
        lastDecision: decision,
        lastDecisionAt: now,
      }))
    })

    await runtime.session.hook("compaction", async (event: any) => {
      const sessionID = String(event.sessionID)
      const held = await readSummary(sessionID)
      if (!held) return
      const messages: ReadonlyArray<unknown> = Array.isArray(event.messages)
        ? event.messages
        : []
      const system: ReadonlyArray<unknown> = Array.isArray(event.system) ? event.system : []
      const fingerprint = fingerprintOf({
        model: event.model as ModelRefLike | undefined,
        system,
        messages,
        pinnedInstructionKeys,
      })
      if (
        !isSummaryFresh(held, {
          ...fingerprint,
          messages,
          keepSize: options.keepSize,
          minTailTurns: options.minTailTurns,
        })
      ) {
        return
      }
      if (summaryExceedsCap(held.summary)) {
        info("compaction hook withheld over-cap summary", {
          sessionID,
          coveredEnd: held.coveredEnd,
          summaryTokens: estimateText(held.summary),
          summarySize: options.summarySize,
        })
        return
      }
      event.result = { summary: held.summary }
      await updateRequestState(sessionID, (state) => ({
        ...state,
        compactionHookServes: (state.compactionHookServes ?? 0) + 1,
      }))
      info("compaction hook served held summary", {
        sessionID,
        coveredEnd: held.coveredEnd,
      })
    })

    await runtime.session.hook("http.response", async (event: any) => {
      const response: Response | undefined = event.response
      if (!response) return
      const status = response.status
      if (status < 400 || status >= 500) return
      let body = ""
      try {
        // Read a clone so the caller's response body stays readable by
        // OpenCode's overflow recovery and the sibling response hook. The read
        // is bounded by a timeout and a byte cap: a 4xx whose body never emits
        // or closes would otherwise leave this hook pending forever.
        const cloned = response.clone()
        const stream = cloned.body
        if (stream) {
          const reader = stream.getReader()
          const decoder = new TextDecoder()
          const readBody = async (): Promise<string> => {
            let text = ""
            while (text.length < RESPONSE_BODY_BYTE_CAP) {
              const { done, value } = await reader.read()
              if (done) break
              text += decoder.decode(value, { stream: true })
            }
            return text
          }
          let timer: ReturnType<typeof setTimeout> | undefined
          const stalled = new Promise<"stalled">((resolve) => {
            timer = setTimeout(() => resolve("stalled"), RESPONSE_BODY_TIMEOUT_MS)
          })
          const outcome = await Promise.race([
            readBody().then(
              (text) => ({ text }),
              () => ({ text: "" }),
            ),
            stalled,
          ])
          if (timer !== undefined) clearTimeout(timer)
          // Cancel without awaiting: a source that never emits may also stall
          // its own cancel, and the hook must not wait on it either.
          void reader.cancel().catch(() => {})
          if (outcome !== "stalled") body = outcome.text
        }
      } catch {
        body = ""
      }
      const namesLimit = /350[,\s]?000/.test(body)
      const limitClass = namesLimit
        ? "token-limit"
        : /\d+ bytes > \d+ maximum/.test(body)
          ? "byte-limit"
          : "unknown-size"
      const contextOverflow =
        status === 413 ||
        namesLimit ||
        /context[_-]?length[_-]?exceeded/i.test(body) ||
        /context window/i.test(body) ||
        /context overflow/i.test(body) ||
        /too long/i.test(body) ||
        /exceeds? (?:the )?context/i.test(body)
      if (!contextOverflow) return
      const sessionID = String(event.sessionID)
      await updateRequestState(sessionID, (state) => ({
        ...state,
        force: true,
        lastRejectionAt: clock(),
      }))
      info("recorded rejected request; forcing next substitution", {
        sessionID,
        status,
        limitClass,
      })
    })

    const controller = new AbortController()
    const subscription = runtime.event.subscribe({
      types: ["session.step.ended", "session.deleted"],
      signal: controller.signal,
    })
    const drain = (async () => {
      try {
        for await (const event of subscription as AsyncIterable<any>) {
          const sessionID = event?.data?.sessionID
          if (typeof sessionID !== "string" || sessionID.length === 0) continue
          if (event?.type === "session.deleted") {
            summaryCache.delete(sessionID)
            requestCache.delete(sessionID)
            pinnedCache.delete(sessionID)
            lastRequestCache.delete(sessionID)
            for (const key of [summaryStorageKey(sessionID), requestStorageKey(sessionID)]) {
              try {
                await runtime.storage.remove(key)
              } catch (error) {
                logError("failed to remove session storage", key, error)
              }
            }
            continue
          }
          await prepareSummary(sessionID)
        }
      } catch (error) {
        if (!controller.signal.aborted) logError("event subscription failed", error)
      }
    })()

    return async () => {
      controller.abort()
      await drain.catch(() => {})
    }
  },
})
