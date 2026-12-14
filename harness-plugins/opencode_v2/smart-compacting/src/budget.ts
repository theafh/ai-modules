import { Buffer } from "node:buffer"

/**
 * Bytes per token used to turn a request size into a token estimate. A value
 * below the usual 4 bytes per token deliberately over-estimates: the trigger
 * then fires slightly earlier than the gateway's own count, while
 * `triggerSize` carries the remaining safety margin.
 */
export const BYTES_PER_TOKEN = 3.5

/** Estimates a token count from a byte count, over-estimating on purpose. */
export function estimateTokens(bytes: number, safetyFactor = 1): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0
  return Math.ceil((bytes / BYTES_PER_TOKEN) * safetyFactor)
}

/** Estimates a token count from a UTF-8 string. */
export function estimateText(text: string, safetyFactor = 1): number {
  if (!text) return 0
  return estimateTokens(Buffer.byteLength(text, "utf8"), safetyFactor)
}
