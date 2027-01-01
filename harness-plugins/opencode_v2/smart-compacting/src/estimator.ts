import { Buffer } from "node:buffer"
import { estimateText, estimateTokens } from "./budget.js"

export interface UsageLike {
  readonly input?: number
  readonly output?: number
  readonly reasoning?: number
  readonly cache?: { readonly read?: number; readonly write?: number }
}

export interface StoredMessageLike {
  readonly type?: string
  readonly role?: string
  readonly tokens?: UsageLike
}

export interface PinnedEntryLike {
  readonly key: string
  readonly text: string
}

export interface EstimateRequestInput {
  readonly system?: ReadonlyArray<unknown>
  readonly tools?: Record<string, unknown>
  readonly messages: ReadonlyArray<unknown>
  readonly context?: ReadonlyArray<StoredMessageLike>
  readonly pinned?: ReadonlyArray<PinnedEntryLike>
  readonly substituted?: boolean
}

/** Whether a system part already carries the pinned instruction entry key. */
export function hasInstructionKey(system: ReadonlyArray<unknown>, key: string): boolean {
  for (const part of system) {
    if (!part || typeof part !== "object") continue
    const metadata = (part as Record<string, unknown>).metadata as
      | Record<string, unknown>
      | undefined
    const experimental = metadata?.experimental as Record<string, unknown> | undefined
    const instructions = experimental?.instructions as Record<string, unknown> | undefined
    if (instructions?.key === key) return true
  }
  return false
}

/** Estimates a token count from the UTF-8 JSON bytes of a value. */
function estimateJson(value: unknown): number {
  if (value === undefined) return 0
  try {
    const text = JSON.stringify(value)
    if (text === undefined) return 0
    return estimateTokens(Buffer.byteLength(text, "utf8"))
  } catch {
    return estimateText(String(value))
  }
}

/** Estimates the token size of the system parts. */
export function estimateSystem(system: ReadonlyArray<unknown> | undefined): number {
  if (!system || system.length === 0) return 0
  return estimateJson(system)
}

/** Estimates the token size of the tool schema map. */
export function estimateTools(tools: Record<string, unknown> | undefined): number {
  if (!tools) return 0
  const keys = Object.keys(tools)
  if (keys.length === 0) return 0
  return estimateJson(tools)
}

/** Estimates the token size of one message by its UTF-8 JSON bytes. */
export function estimateMessage(message: unknown): number {
  if (typeof message === "string") return estimateText(message)
  return estimateJson(message)
}

/** Estimates the token size of a list of messages. */
export function estimateMessages(messages: ReadonlyArray<unknown>): number {
  let total = 0
  for (const message of messages) total += estimateMessage(message)
  return total
}

/** The measured prompt-plus-output token count of one usage record. */
export function usageTotal(tokens: UsageLike): number {
  return (
    (tokens.input ?? 0) +
    (tokens.cache?.read ?? 0) +
    (tokens.cache?.write ?? 0) +
    (tokens.output ?? 0) +
    (tokens.reasoning ?? 0)
  )
}

export interface AssistantMeasurement {
  /** The measured token count of the last assistant message with usage. */
  readonly tokens: number
  /** How many context messages follow that assistant message. */
  readonly trailingCount: number
}

/**
 * Finds the last assistant message carrying usage and counts the stored
 * messages after it. Both lists end at the same message while their IDs do not
 * join, so the count aligns the trailing outgoing messages from the end.
 */
export function lastAssistantMeasurement(
  context: ReadonlyArray<StoredMessageLike> | undefined,
): AssistantMeasurement | undefined {
  if (!context || context.length === 0) return undefined
  for (let index = context.length - 1; index >= 0; index -= 1) {
    const message = context[index]
    const isAssistant = message.type === "assistant" || message.role === "assistant"
    if (!isAssistant) continue
    if (!message.tokens) continue
    const tokens = usageTotal(message.tokens)
    // A rejection's error assistant message carries `tokens: {}` with a zero
    // total; skip it and use the last successful measured message.
    if (tokens <= 0) continue
    return {
      tokens,
      trailingCount: context.length - 1 - index,
    }
  }
  return undefined
}

/** Estimates the size of the pinned entries not already present in system. */
function estimatePinned(
  pinned: ReadonlyArray<PinnedEntryLike> | undefined,
  system: ReadonlyArray<unknown> | undefined,
): number {
  if (!pinned || pinned.length === 0) return 0
  const systemParts = system ?? []
  let total = 0
  for (const entry of pinned) {
    if (hasInstructionKey(systemParts, entry.key)) continue
    total += estimateText(entry.text)
  }
  return total
}

/**
 * Estimates the whole outgoing request. When the previous request was not
 * substituted and a last assistant measurement exists, the measurement already
 * includes system instructions and tool schemas, so only the trailing messages
 * and the pinned entries absent from system are added. Otherwise system, tools,
 * and all messages are estimated directly. Pinned entries already present in
 * system are not added again.
 */
export function estimateRequestSize(input: EstimateRequestInput): number {
  const measurement = lastAssistantMeasurement(input.context)
  const pinnedTokens = estimatePinned(input.pinned, input.system)
  if (measurement && input.substituted !== true) {
    const count = Math.min(measurement.trailingCount, input.messages.length)
    const trailing =
      count > 0 ? input.messages.slice(input.messages.length - count) : []
    return measurement.tokens + estimateMessages(trailing) + pinnedTokens
  }
  return (
    estimateSystem(input.system) +
    estimateTools(input.tools) +
    estimateMessages(input.messages) +
    pinnedTokens
  )
}
