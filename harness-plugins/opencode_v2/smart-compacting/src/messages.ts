import { createHash } from "node:crypto"

/** A message shape from either the outgoing request or the stored session. */
export type AnyMessage = unknown

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

function pushPart(part: unknown, out: string[]): void {
  if (typeof part === "string") {
    out.push(part)
    return
  }
  if (!part || typeof part !== "object") return
  const record = part as Record<string, unknown>
  const type = record.type
  if (type === "text" || type === "reasoning") {
    if (typeof record.text === "string") out.push(record.text)
    return
  }
  if (type === "tool-call") {
    if (typeof record.name === "string") out.push(`tool call ${record.name}`)
    if (record.input !== undefined) out.push(safeJson(record.input))
    return
  }
  if (type === "tool-result") {
    if (typeof record.name === "string") out.push(`tool result ${record.name}`)
    if (record.result !== undefined) out.push(safeJson(record.result))
    return
  }
  if (type === "tool") {
    if (typeof record.name === "string") out.push(`tool ${record.name}`)
    if (record.state !== undefined) out.push(safeJson(record.state))
    return
  }
  if (type === "compaction") {
    if (typeof record.text === "string") out.push(record.text)
    return
  }
  out.push(safeJson(part))
}

/** The role of an outgoing request message or a stored session message. */
export function messageRole(message: AnyMessage): string | undefined {
  if (!message || typeof message !== "object") return undefined
  const record = message as Record<string, unknown>
  if (typeof record.role === "string") return record.role
  if (typeof record.type === "string") {
    if (record.type === "user" || record.type === "assistant" || record.type === "system") {
      return record.type
    }
    if (record.type === "synthetic" || record.type === "skill" || record.type === "shell") {
      return "user"
    }
  }
  return undefined
}

/** Extracts the textual content of a message for summarization. */
export function messageText(message: AnyMessage): string {
  if (typeof message === "string") return message
  if (!message || typeof message !== "object") return String(message)
  const record = message as Record<string, unknown>
  const out: string[] = []
  if (typeof record.role === "string") {
    if (typeof record.content === "string") out.push(record.content)
    else if (Array.isArray(record.content)) {
      for (const part of record.content) pushPart(part, out)
    } else if (record.content !== undefined) out.push(safeJson(record.content))
    if (out.length === 0 && record.text !== undefined) out.push(String(record.text))
    return out.join("\n")
  }
  if (typeof record.text === "string") out.push(record.text)
  if (typeof record.content === "string") out.push(record.content)
  else if (Array.isArray(record.content)) {
    for (const part of record.content) pushPart(part, out)
  }
  if (typeof record.description === "string") out.push(record.description)
  if (out.length === 0) return safeJson(record)
  return out.join("\n")
}

/** The stable identifier of a message when it carries one. */
export function messageID(message: AnyMessage): string | undefined {
  if (!message || typeof message !== "object") return undefined
  const record = message as Record<string, unknown>
  return typeof record.id === "string" && record.id.length > 0 ? record.id : undefined
}

/**
 * A stable key for a message's identity. Uses the message ID when present and
 * falls back to a hash of the message so a first message change is still
 * detectable when IDs are absent.
 */
export function messageKey(message: AnyMessage): string {
  const id = messageID(message)
  if (id) return id
  return hashText(safeJson(message))
}

/** A deterministic SHA-256 hex digest of a string. */
export function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

/** Renders messages as a plain transcript for the summarizer. */
export function formatTranscript(messages: ReadonlyArray<AnyMessage>): string {
  return messages
    .map((message, index) => {
      const role = messageRole(message) ?? "message"
      return `[${index + 1}] ${role}:\n${messageText(message)}`
    })
    .join("\n\n")
}
