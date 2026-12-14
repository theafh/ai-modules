import { describe, expect, test } from "bun:test"
import { BYTES_PER_TOKEN, estimateText, estimateTokens } from "../src/budget.js"
import {
  estimateMessage,
  estimateMessages,
  estimateRequestSize,
  estimateSystem,
  estimateTools,
  lastAssistantMeasurement,
} from "../src/estimator.js"
import { fingerprintOf, instructionsHashFromSystem } from "../src/summary.js"

describe("estimator", () => {
  test("uses 3.5 UTF-8 bytes per token rather than 4.0", () => {
    expect(BYTES_PER_TOKEN).toBe(3.5)
    const text = "é".repeat(175) // 350 UTF-8 bytes
    expect(Buffer.byteLength(text, "utf8")).toBe(350)
    expect(estimateText(text)).toBe(Math.ceil(350 / 3.5))
    expect(estimateText(text)).toBe(100)
    expect(estimateTokens(350)).toBe(100)
    // A 4.0-bytes-per-token implementation would return 88.
    expect(estimateText(text)).not.toBe(88)
  })

  test("sums system, tools, and messages with the last assistant usage", () => {
    const system = [{ type: "text", text: "system prompt" }]
    const tools = { read: { description: "read a file", input: { type: "object" } } }
    const messages = [{ role: "user", content: [{ type: "text", text: "hello" }] }]
    const context = [
      {
        type: "assistant",
        tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 300, write: 40 } },
      },
    ]
    const measurement = lastAssistantMeasurement(context as any)
    expect(measurement).toEqual({ tokens: 465, trailingCount: 0 })
    const expected =
      estimateSystem(system) + estimateTools(tools) + 465
    expect(estimateRequestSize({ system, tools, messages, context: context as any })).toBe(
      expected,
    )
  })

  test("a message of known UTF-8 byte count estimates at ceil(bytes / 3.5)", () => {
    const message = { role: "user", content: [{ type: "text", text: "é".repeat(175) }] }
    const bytes = Buffer.byteLength(JSON.stringify(message), "utf8")
    expect(estimateMessage(message)).toBe(Math.ceil(bytes / 3.5))
  })

  test("aligns trailing event.messages by count from the end, not by message ID", () => {
    const usage = { input: 1000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    // The last assistant message is at index 0, so two stored messages follow it.
    const context = [
      { id: "ctx-assistant", type: "assistant", tokens: usage },
      { id: "ctx-user-1", type: "user", text: "stored one" },
      { id: "ctx-user-2", type: "user", text: "stored two" },
    ]
    const messages = [
      { id: "event-0", role: "user", content: [{ type: "text", text: "m0" }] },
      { id: "event-1", role: "assistant", content: [{ type: "text", text: "m1" }] },
      { id: "event-2", role: "user", content: [{ type: "text", text: "m2" }] },
      { id: "event-3", role: "assistant", content: [{ type: "text", text: "m3" }] },
    ]
    const system = [{ type: "text", text: "sys" }]
    const tools = {}
    const expected =
      estimateSystem(system) +
      estimateTools(tools) +
      1000 +
      estimateMessages(messages.slice(2))
    expect(estimateRequestSize({ system, tools, messages, context: context as any })).toBe(
      expected,
    )
    // A tail located by ID would find no matching IDs and estimate all messages.
    const allMessages =
      estimateSystem(system) + estimateTools(tools) + estimateMessages(messages)
    expect(estimateRequestSize({ system, tools, messages, context: context as any })).not.toBe(
      allMessages,
    )
  })

  test("hashes runtime-shaped instruction sources except the plugin-pinned keys", () => {
    const part = (key: string, text: string) => ({
      type: "text",
      text,
      metadata: { experimental: { instructions: { key, text } } },
    })
    const pinned = new Set(["guardrail.charter"])
    const agentsV1 = instructionsHashFromSystem([part("agents", "AGENTS v1")], pinned)
    const agentsV2 = instructionsHashFromSystem([part("agents", "AGENTS v2")], pinned)
    expect(agentsV1).not.toBe(agentsV2)
    expect(instructionsHashFromSystem([part("guardrail.charter", "CHARTER v1")], pinned)).toBe(
      instructionsHashFromSystem([part("guardrail.charter", "CHARTER v2")], pinned),
    )
    const model = { providerID: "gateway", id: "model-a" }
    const messages = [{ role: "user", content: [{ type: "text", text: "hello" }] }]
    expect(
      fingerprintOf({
        model,
        system: [part("agents", "AGENTS v1")],
        messages,
        pinnedInstructionKeys: pinned,
      }).instructionsHash,
    ).toBe(agentsV1)
  })

  test("continues past a newest assistant message without usage to the last measured one", () => {
    const usage = { input: 1000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    const context = [
      { type: "user", text: "x".repeat(35_000) },
      { type: "assistant", tokens: usage },
      { type: "assistant" },
    ]
    expect(lastAssistantMeasurement(context as any)).toEqual({ tokens: 1000, trailingCount: 1 })
    const messages = [
      { role: "user", content: [{ type: "text", text: "x".repeat(35_000) }] },
      { role: "assistant", content: [{ type: "text", text: "m1" }] },
    ]
    const expected = 1000 + estimateMessages(messages.slice(1))
    expect(estimateRequestSize({ system: [], tools: {}, messages, context: context as any })).toBe(
      expected,
    )
    expect(estimateRequestSize({ system: [], tools: {}, messages, context: context as any })).not.toBe(
      estimateMessages(messages),
    )
  })
})
