import { estimateMessages } from "./estimator.js"
import { computeKeepBoundary } from "./keep.js"
import { formatTranscript, hashText, messageKey } from "./messages.js"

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

/** Builds the freshness fingerprint of one request. */
export function fingerprintOf(input: {
  model?: ModelRefLike
  system?: ReadonlyArray<unknown>
  messages: ReadonlyArray<unknown>
  pinnedInstructionKeys?: ReadonlySet<string>
}): SummaryFingerprint {
  return {
    model: modelKey(input.model),
    instructionsHash: instructionsHashFromSystem(input.system, input.pinnedInstructionKeys),
    firstMessageKey: input.messages.length > 0 ? messageKey(input.messages[0]) : "",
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
 * Builds the summarizer prompt with the transcript first and the instruction
 * last, so the prompt stays a true prefix of the conversation and the warm
 * prompt cache serves it. The previous summary text is never included.
 */
export function buildSummaryPrompt(messages: ReadonlyArray<unknown>): string {
  const transcript = formatTranscript(messages)
  return `${transcript}\n\nSummarize the conversation above into a concise summary that preserves decisions, findings, open questions, and the current state of the work. Do not add new information.`
}

/** Extends a summary with a delta summary without summarizing the summary. */
export function combineSummary(previous: string, delta: string): string {
  if (!previous) return delta
  if (!delta) return previous
  return `${previous}\n${delta}`
}
