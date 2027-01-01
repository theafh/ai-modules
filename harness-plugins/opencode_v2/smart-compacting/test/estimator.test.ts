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

  test("uses the last assistant measurement plus trailing messages without double-counting system and tools", () => {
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
    const expected = 465
    expect(estimateRequestSize({ system, tools, messages, context: context as any })).toBe(
      expected,
    )
    // A double-counting implementation adding system and tools beside the
    // measurement returns a strictly larger value.
    const doubleCounted = estimateSystem(system) + estimateTools(tools) + 465
    expect(doubleCounted).toBeGreaterThan(expected)
    expect(estimateRequestSize({ system, tools, messages, context: context as any })).not.toBe(
      doubleCounted,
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
    const expected = 1000 + estimateMessages(messages.slice(2))
    expect(estimateRequestSize({ system, tools, messages, context: context as any })).toBe(
      expected,
    )
    // A tail located by ID would find no matching IDs and estimate all messages.
    const allMessages = 1000 + estimateMessages(messages)
    expect(estimateRequestSize({ system, tools, messages, context: context as any })).not.toBe(
      allMessages,
    )
  })

  test("a no-measurement fixture still adds system and tools to all messages", () => {
    const system = [{ type: "text", text: "system prompt" }]
    const tools = { read: { description: "read a file", input: { type: "object" } } }
    const messages = [{ role: "user", content: [{ type: "text", text: "hello" }] }]
    const expected =
      estimateSystem(system) + estimateTools(tools) + estimateMessages(messages)
    const actual = estimateRequestSize({ system, tools, messages, context: [] })
    expect(actual).toBe(expected)
    // An implementation omitting system and tools returns a smaller value.
    expect(actual).not.toBe(estimateMessages(messages))
  })

  test("a substituted previous request ignores the stale last measurement", () => {
    const system = [{ type: "text", text: "system prompt" }]
    const tools = { read: { description: "read a file", input: { type: "object" } } }
    const messages = [{ role: "user", content: [{ type: "text", text: "hello" }] }]
    const context = [{ type: "assistant", tokens: { input: 5000, output: 0, reasoning: 0 } }]
    const noMeasurement = estimateRequestSize({ system, tools, messages, context: [] })
    expect(
      estimateRequestSize({
        system,
        tools,
        messages,
        context: context as any,
        substituted: true,
      }),
    ).toBe(noMeasurement)
    const measured = estimateRequestSize({ system, tools, messages, context: context as any })
    expect(measured).toBe(5000)
    expect(measured).not.toBe(noMeasurement)
  })

  test("skips an empty-token assistant message and uses the last measured one", () => {
    const usage = { input: 1000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    const measuredThenEmpty = [
      { type: "assistant", tokens: usage },
      { type: "assistant", tokens: {} },
    ]
    expect(lastAssistantMeasurement(measuredThenEmpty as any)).toEqual({
      tokens: 1000,
      trailingCount: 1,
    })
    const emptyThenMeasured = [
      { type: "assistant", tokens: {} },
      { type: "assistant", tokens: usage },
    ]
    expect(lastAssistantMeasurement(emptyThenMeasured as any)).toEqual({
      tokens: 1000,
      trailingCount: 0,
    })
  })

  test("an only empty-token assistant message takes the no-measurement branch", () => {
    const system = [{ type: "text", text: "system prompt" }]
    const tools = { read: { description: "read a file", input: { type: "object" } } }
    const messages = [{ role: "user", content: [{ type: "text", text: "hello" }] }]
    const context = [{ type: "assistant", tokens: {} }]
    expect(lastAssistantMeasurement(context as any)).toBeUndefined()
    const expected =
      estimateSystem(system) + estimateTools(tools) + estimateMessages(messages)
    expect(estimateRequestSize({ system, tools, messages, context: context as any })).toBe(
      expected,
    )
  })

  test("counts each pinned entry once, skipping one already present in system", () => {
    const presentText = "p".repeat(3500)
    const absentText = "q".repeat(3500)
    const system = [
      { type: "text", text: "base" },
      {
        type: "text",
        text: presentText,
        metadata: { experimental: { instructions: { key: "present", text: presentText } } },
      },
    ]
    const tools = {}
    const messages = [{ role: "user", content: [{ type: "text", text: "hello" }] }]
    const pinned = [
      { key: "present", text: presentText },
      { key: "absent", text: absentText },
    ]
    const pinnedAbsent = estimateText(absentText)
    const pinnedPresent = estimateText(presentText)
    const noMeasurement =
      estimateSystem(system) + estimateTools(tools) + estimateMessages(messages) + pinnedAbsent
    const actual = estimateRequestSize({ system, tools, messages, context: [], pinned })
    expect(actual).toBe(noMeasurement)
    // A present key counted again, or an absent key omitted, changes the sum.
    expect(actual).not.toBe(noMeasurement + pinnedPresent)
    expect(actual).not.toBe(noMeasurement - pinnedAbsent)
    const context = [{ type: "assistant", tokens: { input: 5000 } }]
    expect(
      estimateRequestSize({ system, tools, messages, context: context as any, pinned }),
    ).toBe(5000 + pinnedAbsent)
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
