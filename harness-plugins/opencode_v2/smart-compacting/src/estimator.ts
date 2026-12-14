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

export interface EstimateRequestInput {
  readonly system?: ReadonlyArray<unknown>
  readonly tools?: Record<string, unknown>
  readonly messages: ReadonlyArray<unknown>
  readonly context?: ReadonlyArray<StoredMessageLike>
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
    if (!message.tokens) return undefined
    return {
      tokens: usageTotal(message.tokens),
      trailingCount: context.length - 1 - index,
    }
  }
  return undefined
}

/**
 * Estimates the whole outgoing request: system instructions, tool schemas, the
 * last assistant measurement, and a byte-based estimate of the messages after
 * it.
 */
export function estimateRequestSize(input: EstimateRequestInput): number {
  const measurement = lastAssistantMeasurement(input.context)
  const systemTokens = estimateSystem(input.system)
  const toolsTokens = estimateTools(input.tools)
  if (measurement) {
    const count = Math.min(measurement.trailingCount, input.messages.length)
    const trailing =
      count > 0 ? input.messages.slice(input.messages.length - count) : []
    return systemTokens + toolsTokens + measurement.tokens + estimateMessages(trailing)
  }
  return systemTokens + toolsTokens + estimateMessages(input.messages)
}
