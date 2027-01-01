import { BYTES_PER_TOKEN } from "./budget.js"
import { estimateMessages } from "./estimator.js"
import { computeKeepBoundary } from "./keep.js"
import { formatTranscript, formatTranscriptMessage, hashText, messageKey } from "./messages.js"

/** A model reference in the shape the runtime uses. */
export interface ModelRefLike {
  readonly id?: string
  readonly providerID?: string
  readonly variant?: string
}

/** The held rolling summary for one session. */
export interface HeldSummary {
  /** The one-level summary text built from original messages. */
  summary: string
  /** Exclusive index of the last message covered by the summary. */
  coveredEnd: number
  /** Number of kept-tail messages at preparation time. */
  tailLength: number
  /** Request model reference identity. */
  model: string
  /** Hash of the initial system instructions. */
  instructionsHash: string
  /** Identity of the first conversation message. */
  firstMessageKey: string
  /** Epoch milliseconds when the summary was last prepared. */
  updatedAt: number
}

export interface SummaryFingerprint {
  readonly model: string
  readonly instructionsHash: string
  readonly firstMessageKey: string
  readonly toolsHash: string
}

export interface SummaryCheckInput extends SummaryFingerprint {
  readonly messages: ReadonlyArray<unknown>
  readonly keepSize: number
  readonly minTailTurns: number
}

/** A stable string identity for a model reference. */
export function modelKey(model: ModelRefLike | undefined): string {
  if (!model) return ""
  return `${model.providerID ?? ""}/${model.id ?? ""}${model.variant ? `#${model.variant}` : ""}`
}

/**
 * Hashes the initial system instructions, excluding only the instruction
 * entries the plugin pinned (by key) and any summary part the plugin appended,
 * so pinning a guardrail does not look like an instruction change while any
 * other runtime instruction source still changes the hash.
 */
export function instructionsHashFromSystem(
  system: ReadonlyArray<unknown> | undefined,
  pinnedInstructionKeys?: ReadonlySet<string>,
): string {
  if (!system || system.length === 0) return hashText("")
  const texts: string[] = []
  for (const part of system) {
    if (!part || typeof part !== "object") {
      texts.push(String(part))
      continue
    }
    const record = part as Record<string, unknown>
    const metadata = record.metadata as Record<string, unknown> | undefined
    const experimental = metadata?.experimental as Record<string, unknown> | undefined
    const instructions = experimental?.instructions as Record<string, unknown> | undefined
    if (instructions !== undefined) {
      const key = instructions.key
      if (typeof key === "string" && pinnedInstructionKeys?.has(key)) continue
    }
    if (metadata?.smartCompacting !== undefined) continue
    if (typeof record.text === "string") texts.push(record.text)
    else texts.push(JSON.stringify(part))
  }
  return hashText(texts.join("\n"))
}

/** Hashes the tools schema map; an absent or empty schema hashes as empty. */
export function toolsHashFromTools(tools: Record<string, unknown> | undefined): string {
  if (!tools) return hashText("")
  if (Object.keys(tools).length === 0) return hashText("")
  let json: string
  try {
    json = JSON.stringify(tools) ?? String(tools)
  } catch {
    json = String(tools)
  }
  return hashText(json)
}

/** Builds the freshness fingerprint of one request. */
export function fingerprintOf(input: {
  model?: ModelRefLike
  system?: ReadonlyArray<unknown>
  messages: ReadonlyArray<unknown>
  tools?: Record<string, unknown>
  pinnedInstructionKeys?: ReadonlySet<string>
}): SummaryFingerprint {
  return {
    model: modelKey(input.model),
    instructionsHash: instructionsHashFromSystem(input.system, input.pinnedInstructionKeys),
    firstMessageKey: input.messages.length > 0 ? messageKey(input.messages[0]) : "",
    toolsHash: toolsHashFromTools(input.tools),
  }
}

/** Whether a held summary covers the request's prefix identity. */
export function prefixMatches(summary: HeldSummary, fingerprint: SummaryFingerprint): boolean {
  return (
    summary.model === fingerprint.model &&
    summary.instructionsHash === fingerprint.instructionsHash &&
    summary.firstMessageKey === fingerprint.firstMessageKey
  )
}

/** The token size of the messages after the summary's covered range. */
export function uncoveredTailTokens(summary: HeldSummary, messages: ReadonlyArray<unknown>): number {
  if (summary.coveredEnd >= messages.length) return 0
  return estimateMessages(messages.slice(summary.coveredEnd))
}

/**
 * Whether a held summary covers the kept tail without an uncovered gap: it
 * covers a non-empty range inside the message list, and the current keep
 * boundary starts at or before the covered range so every message is either
 * summarized or kept. An oversized kept tail widened by `minTailTurns` is fine
 * because the boundary still starts at the covered range.
 */
export function summaryCoversTail(
  summary: HeldSummary,
  input: Pick<SummaryCheckInput, "messages" | "keepSize" | "minTailTurns">,
): boolean {
  if (summary.coveredEnd <= 0 || summary.coveredEnd > input.messages.length) return false
  const boundary = computeKeepBoundary(input.messages, {
    keepSize: input.keepSize,
    minTailTurns: input.minTailTurns,
  })
  return boundary.startIndex <= summary.coveredEnd
}

/**
 * Whether a held summary is fresh for compaction: its prefix identity matches
 * the request and it covers the kept tail without an uncovered gap.
 */
export function isSummaryFresh(summary: HeldSummary, input: SummaryCheckInput): boolean {
  if (!prefixMatches(summary, input)) return false
  return summaryCoversTail(summary, input)
}

/**
 * The per-request new-token limit for one summary generation request. The relay
 * rejects a cursor-less request whose new-token estimate reaches its
 * 350,000-token per-turn bound, so the plugin keeps every prompt comfortably
 * below that bound.
 */
export const SUMMARY_REQUEST_TOKEN_LIMIT = 300_000

const SUMMARY_INSTRUCTION =
  "\n\nSummarize the conversation above into a concise summary that preserves decisions, findings, open questions, and the current state of the work. Do not add new information."

/**
 * Builds the summarizer prompt with the transcript first and the instruction
 * last, so the prompt stays a true prefix of the conversation and the warm
 * prompt cache serves it. The previous summary text is never included.
 */
export function buildSummaryPrompt(messages: ReadonlyArray<unknown>): string {
  const transcript = formatTranscript(messages)
  return `${transcript}${SUMMARY_INSTRUCTION}`
}

function sliceTextByBytes(text: string, maxBytes: number): string[] {
  const pieces: string[] = []
  let start = 0
  while (start < text.length) {
    let low = start + 1
    let high = text.length
    let best = start
    while (low <= high) {
      const mid = (low + high) >>> 1
      const bytes = Buffer.byteLength(text.slice(start, mid), "utf8")
      if (bytes <= maxBytes) {
        best = mid
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    if (best === start) best = Math.min(text.length, start + 1)
    // Never split a UTF-16 surrogate pair across two pieces.
    if (
      best < text.length &&
      best > start &&
      text.charCodeAt(best - 1) >= 0xd800 &&
      text.charCodeAt(best - 1) <= 0xdbff &&
      text.charCodeAt(best) >= 0xdc00 &&
      text.charCodeAt(best) <= 0xdfff
    ) {
      best = best - 1 > start ? best - 1 : best + 1
    }
    pieces.push(text.slice(start, best))
    start = best
  }
  return pieces
}

/**
 * Splits a transcript into prompts that each stay at or below the summary
 * request token limit, so every generated request stays acceptable to the
 * relay's per-turn new-token rule. A single oversized message entry is sliced
 * by UTF-8 byte budget rather than sent whole.
 */
export function buildSummaryPrompts(
  messages: ReadonlyArray<unknown>,
  maxTokens = SUMMARY_REQUEST_TOKEN_LIMIT,
): string[] {
  if (messages.length === 0) return [buildSummaryPrompt(messages)]
  const promptByteBudget = Math.floor(maxTokens * BYTES_PER_TOKEN)
  const transcriptByteBudget = promptByteBudget - Buffer.byteLength(SUMMARY_INSTRUCTION, "utf8")
  if (transcriptByteBudget <= 0) return [buildSummaryPrompt(messages)]

  const entries = messages.map((message, index) => formatTranscriptMessage(message, index))
  const chunks: string[] = []
  let current = ""
  let currentBytes = 0
  const separator = "\n\n"
  const separatorBytes = Buffer.byteLength(separator, "utf8")

  const flush = () => {
    if (current.length > 0) {
      chunks.push(current)
      current = ""
      currentBytes = 0
    }
  }

  for (const entry of entries) {
    const entryBytes = Buffer.byteLength(entry, "utf8")
    const pieces = entryBytes <= transcriptByteBudget
      ? [entry]
      : sliceTextByBytes(entry, transcriptByteBudget)
    for (const piece of pieces) {
      const pieceBytes = Buffer.byteLength(piece, "utf8")
      const needed = current.length > 0 ? currentBytes + separatorBytes + pieceBytes : pieceBytes
      if (current.length > 0 && needed > transcriptByteBudget) flush()
      if (current.length > 0) {
        current += separator + piece
        currentBytes += separatorBytes + pieceBytes
      } else {
        current = piece
        currentBytes = pieceBytes
      }
    }
  }
  flush()
  if (chunks.length === 0) chunks.push("")
  return chunks.map((chunk) => `${chunk}${SUMMARY_INSTRUCTION}`)
}

/** Extends a summary with a delta summary without summarizing the summary. */
export function combineSummary(previous: string, delta: string): string {
  if (!previous) return delta
  if (!delta) return previous
  return `${previous}\n${delta}`
}
