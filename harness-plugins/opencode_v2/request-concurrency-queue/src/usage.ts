/**
 * The response-side usage tap for Chat Completions.
 *
 * The gateway reconciles its token bucket to the upstream's actual new tokens
 * (`prompt_tokens - prompt_tokens_details.cached_tokens`) after a response.
 * The plugin must apply the same correction so both buckets charge the same
 * amount for the same request. This tap reads a copy of the response stream
 * without changing the bytes the harness receives, and mirrors the gateway's
 * Chat Completions usage merge: fields arrive across SSE frames and each
 * non-null field replaces the earlier value.
 */

/** The subset of Chat Completions usage the accounting needs. */
interface ChatUsageFields {
  promptTokens?: number
  cachedTokens?: number
}

function integer(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined
}

function readUsage(usage: unknown): ChatUsageFields {
  if (usage === null || typeof usage !== "object") return {}
  const record = usage as Record<string, unknown>
  const promptTokens = integer(record.prompt_tokens)
  const details = record.prompt_tokens_details
  const cachedTokens =
    details !== null && typeof details === "object"
      ? integer((details as Record<string, unknown>).cached_tokens)
      : undefined
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
  }
}

function merge(target: ChatUsageFields, next: ChatUsageFields): void {
  if (next.promptTokens !== undefined) target.promptTokens = next.promptTokens
  if (next.cachedTokens !== undefined) target.cachedTokens = next.cachedTokens
}

/** The actual new tokens, when both fields the gateway needs are present. */
export function actualNewTokens(fields: ChatUsageFields): number | undefined {
  if (fields.promptTokens === undefined || fields.cachedTokens === undefined) return undefined
  return Math.max(0, fields.promptTokens - fields.cachedTokens)
}

/**
 * Observes one Chat Completions response body.
 *
 * A `text/event-stream` body is parsed frame by frame, exactly as the gateway's
 * streaming observer does; any other body is held (under the gateway's 2 MiB
 * buffered response bound) and parsed as one JSON document at the end.
 */
export class ChatUsageTap {
  private readonly sse: boolean
  private readonly decoder = new TextDecoder()
  private readonly fields: ChatUsageFields = {}
  private buffer = ""
  private json = ""
  private jsonBytes = 0
  private readonly maxBytes = 2 * 1024 * 1024

  constructor(contentType: string | null) {
    this.sse = (contentType ?? "").toLowerCase().includes("text/event-stream")
  }

  observe(chunk: Uint8Array): void {
    if (chunk.byteLength === 0) return
    if (this.sse) {
      this.buffer += this.decoder.decode(chunk, { stream: true })
      this.processFrames()
      // A stream with no blank line for a megabyte is not SSE; stop growing the
      // parse buffer rather than holding it for the request.
      if (this.buffer.length > 1_048_576) this.buffer = ""
      return
    }
    if (this.jsonBytes + chunk.byteLength > this.maxBytes) return
    this.jsonBytes += chunk.byteLength
    this.json += this.decoder.decode(chunk, { stream: true })
  }

  /** Finish observing and return the actual new-token count, when reported. */
  finish(): number | undefined {
    if (this.sse) {
      this.buffer += this.decoder.decode()
      this.processFrames()
    } else {
      this.json += this.decoder.decode()
      if (this.jsonBytes <= this.maxBytes) {
        try {
          const value = JSON.parse(this.json) as unknown
          if (value !== null && typeof value === "object") {
            merge(this.fields, readUsage((value as Record<string, unknown>).usage))
          }
        } catch {
          // An unreadable body reports no usage, so no correction is applied.
        }
      }
    }
    return actualNewTokens(this.fields)
  }

  private processFrames(): void {
    for (;;) {
      const boundary = this.nextBoundary()
      if (!boundary) return
      const frame = this.buffer.slice(0, boundary.end)
      this.buffer = this.buffer.slice(boundary.next)
      this.frame(frame)
    }
  }

  private nextBoundary(): { end: number; next: number } | undefined {
    for (let index = 0; index < this.buffer.length; index += 1) {
      if (this.buffer[index] !== "\n") continue
      if (this.buffer[index + 1] === "\n") return { end: index, next: index + 2 }
      if (this.buffer[index + 1] === "\r" && this.buffer[index + 2] === "\n") {
        return { end: index, next: index + 3 }
      }
    }
    return undefined
  }

  private frame(frame: string): void {
    let data = ""
    for (const line of frame.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue
      const value = line.slice(5).startsWith(" ") ? line.slice(6) : line.slice(5)
      if (data.length > 0) data += "\n"
      data += value
    }
    if (data.length === 0 || data === "[DONE]") return
    try {
      const value = JSON.parse(data) as unknown
      if (value !== null && typeof value === "object") {
        const record = value as Record<string, unknown>
        if (record.usage !== null && typeof record.usage === "object") {
          merge(this.fields, readUsage(record.usage))
        }
      }
    } catch {
      // A malformed frame is ignored, matching the gateway's observer.
    }
  }
}
