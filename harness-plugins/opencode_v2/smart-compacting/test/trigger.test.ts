import { describe, expect, test } from "bun:test"
import {
  estimateMessages,
  fingerprintOf,
  requestStorageKey,
  summaryStorageKey,
  type HeldSummary,
} from "../src/index.js"
import { callContextHook, contextEvent, setup } from "./helpers.js"
import { BASE_SYSTEM, makeTurns, prepareSession } from "./fixtures.js"

const HOUR = 3_600_000
const MODEL = { providerID: "gateway", id: "model-a" }
const NOW = 1_000_000

function deltaSetup(messages: any[], trailingCount: number) {
  const fingerprint = fingerprintOf({ model: MODEL, system: BASE_SYSTEM, messages })
  const summary: HeldSummary = {
    summary: "DELTA SUMMARY",
    coveredEnd: 6,
    tailLength: messages.length - 6,
    model: fingerprint.model,
    instructionsHash: fingerprint.instructionsHash,
    firstMessageKey: fingerprint.firstMessageKey,
    updatedAt: 0,
  }
  const state = {
    lastRequestAt: NOW - 1000,
    model: fingerprint.model,
    instructionsHash: fingerprint.instructionsHash,
    firstMessageKey: fingerprint.firstMessageKey,
    toolsHash: fingerprint.toolsHash,
  }
  const storedContext = [
    { type: "assistant", role: "assistant", tokens: { input: 1000 } },
    ...messages.slice(-trailingCount),
  ]
  return { summary, state, storedContext }
}

describe("cold trigger", () => {
  test("idle 3 hours is left untouched and idle 5 hours is substituted with autoCompact false", async () => {
    let now = 1_000_000
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        coldAfterHours: 4,
        now: () => now,
      },
      { generate: () => ({ text: "COLD SUMMARY" }) },
    )
    const messages = makeTurns(5, 350)
    await prepareSession(context, "s1", messages)
    expect((context.storageMap.get(summaryStorageKey("s1")) as HeldSummary).summary).toBe(
      "COLD SUMMARY",
    )

    now += 3 * HOUR
    const warm = contextEvent({ sessionID: "s1", messages })
    await callContextHook(context, warm)
    expect(warm.messages).toEqual(messages)
    expect(warm.system.some((p: any) => p.text === "COLD SUMMARY")).toBe(false)

    now += 5 * HOUR
    const cold = contextEvent({ sessionID: "s1", messages })
    await callContextHook(context, cold)
    expect(cold.messages.length).toBeLessThan(messages.length)
    expect(cold.system.some((p: any) => p.text === "COLD SUMMARY")).toBe(true)
    await context.cleanup()
  })

  test("a cold resume substitutes the held summary and starts no fresh summary request", async () => {
    let now = 1_000_000
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        coldAfterHours: 4,
        now: () => now,
      },
      { generate: () => ({ text: "COLD RESUME SUMMARY" }) },
    )
    const messages = makeTurns(5, 350)
    await prepareSession(context, "s1", messages)
    expect(context.generateCalls).toHaveLength(1)

    // The held summary is fresh, so the cold resume substitutes it without a
    // refresh request.
    now += 5 * HOUR
    const resumed = contextEvent({ sessionID: "s1", messages })
    await callContextHook(context, resumed)
    expect(resumed.messages.length).toBeLessThan(messages.length)
    expect(resumed.system.some((p: any) => p.text === "COLD RESUME SUMMARY")).toBe(true)
    await context.emit("session.step.ended", "s1")
    expect(context.generateCalls).toHaveLength(1)
    await context.cleanup()
  })

  test("autoCompact true substitutes at the trigger while warm", async () => {
    let now = 1_000_000
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: true,
        coldAfterHours: 4,
        now: () => now,
      },
      { generate: () => ({ text: "AUTO SUMMARY" }) },
    )
    const messages = makeTurns(5, 350)
    await prepareSession(context, "s1", messages)
    now += 60_000
    const warm = contextEvent({ sessionID: "s1", messages })
    await callContextHook(context, warm)
    expect(warm.messages.length).toBeLessThan(messages.length)
    expect(warm.system.some((p: any) => p.text === "AUTO SUMMARY")).toBe(true)
    await context.cleanup()
  })

  test("a warm session over triggerSize below newTokenTriggerSize is left untouched", async () => {
    const messages = makeTurns(5, 350)
    const { summary, state, storedContext } = deltaSetup(messages, 2)
    const newTokens = estimateMessages(messages.slice(-2))
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        newTokenTriggerSize: newTokens + 1,
        coldAfterHours: 4,
        now: () => NOW,
      },
      {
        storage: new Map<string, unknown>([
          [summaryStorageKey("s1"), summary],
          [requestStorageKey("s1"), state],
        ]),
        sessionMessages: new Map([["s1", storedContext]]),
        generate: () => ({ text: "DELTA SUMMARY" }),
      },
    )
    const warm = contextEvent({ sessionID: "s1", model: MODEL, messages: [...messages] })
    await callContextHook(context, warm)
    expect(warm.messages).toEqual(messages)
    expect(warm.system.some((p: any) => p.text === "DELTA SUMMARY")).toBe(false)
    expect((context.storageMap.get(requestStorageKey("s1")) as any).lastDecision).toBe(
      "skipped-warm",
    )
    await context.cleanup()
  })

  for (const change of ["model", "instructions", "first-message", "tools"] as const) {
    test(`a warm session over triggerSize is substituted when its ${change} changed`, async () => {
      let now = 1_000_000
      const context = await setup(
        {
          triggerSize: 1000,
          prepareMargin: 100,
          keepSize: 500,
          minTailTurns: 2,
          autoCompact: false,
          coldAfterHours: 4,
          now: () => now,
        },
        { generate: () => ({ text: "PREFIX SUMMARY" }) },
      )
      const messages = makeTurns(5, 350)
      await prepareSession(context, "s1", messages)
      now += 60_000

      const changed = [...messages]
      const input: any = { sessionID: "s1", messages: changed }
      if (change === "model") input.model = { providerID: "gateway", id: "model-b" }
      if (change === "instructions") input.system = [{ type: "text", text: "NEW INSTRUCTIONS" }]
      if (change === "first-message") {
        changed[0] = { id: "new-first", role: "user", content: [{ type: "text", text: "changed" }] }
      }
      if (change === "tools") input.tools = { bash: { description: "changed" } }
      const event = contextEvent(input)
      await callContextHook(context, event)
      expect(event.messages.length).toBeLessThan(messages.length)
      expect(event.system.some((p: any) => p.text === "PREFIX SUMMARY")).toBe(true)
      await context.cleanup()
    })
  }

  test("a warm session with an unchanged tools schema is not substituted", async () => {
    let now = 1_000_000
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        coldAfterHours: 4,
        now: () => now,
      },
      { generate: () => ({ text: "TOOLS SUMMARY" }) },
    )
    const messages = makeTurns(5, 350)
    const tools = { bash: { description: "run a shell command" } }
    await callContextHook(context, contextEvent({ sessionID: "s1", messages, tools }))
    await callContextHook(context, contextEvent({ sessionID: "s1", messages, tools }))
    await context.emit("session.step.ended", "s1")
    now += 60_000
    const event = contextEvent({ sessionID: "s1", messages: [...messages], tools })
    await callContextHook(context, event)
    expect(event.messages).toEqual(messages)
    expect(event.system.some((p: any) => p.text === "TOOLS SUMMARY")).toBe(false)
    const state = context.storageMap.get(requestStorageKey("s1")) as { toolsHash?: string }
    expect(typeof state.toolsHash).toBe("string")
    expect(state.toolsHash?.length).toBeGreaterThan(0)
    await context.cleanup()
  })

  test("a warm session at or above newTokenTriggerSize substitutes with a valid held summary", async () => {
    const messages = makeTurns(5, 350)
    const { summary, state, storedContext } = deltaSetup(messages, 2)
    const newTokens = estimateMessages(messages.slice(-2))
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        newTokenTriggerSize: newTokens,
        coldAfterHours: 4,
        now: () => NOW,
      },
      {
        storage: new Map<string, unknown>([
          [summaryStorageKey("s1"), summary],
          [requestStorageKey("s1"), state],
        ]),
        sessionMessages: new Map([["s1", storedContext]]),
        generate: () => ({ text: "DELTA SUMMARY" }),
      },
    )
    const event = contextEvent({
      sessionID: "s1",
      model: MODEL,
      system: BASE_SYSTEM,
      messages: [...messages],
    })
    await callContextHook(context, event)
    expect(event.messages.length).toBeLessThan(messages.length)
    expect(event.system.some((p: any) => p.text === "DELTA SUMMARY")).toBe(true)
    expect((context.storageMap.get(requestStorageKey("s1")) as any).lastDecision).toBe(
      "substituted",
    )
    await context.cleanup()
  })

  test("a warm session at or above newTokenTriggerSize with no valid summary is sent uncompacted", async () => {
    const messages = makeTurns(5, 350)
    const { state, storedContext } = deltaSetup(messages, 2)
    const newTokens = estimateMessages(messages.slice(-2))
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        newTokenTriggerSize: newTokens,
        coldAfterHours: 4,
        now: () => NOW,
      },
      {
        storage: new Map<string, unknown>([[requestStorageKey("s1"), state]]),
        sessionMessages: new Map([["s1", storedContext]]),
        generate: () => ({ text: "DELTA SUMMARY" }),
      },
    )
    const event = contextEvent({
      sessionID: "s1",
      model: MODEL,
      system: BASE_SYSTEM,
      messages: [...messages],
    })
    await callContextHook(context, event)
    expect(event.messages).toEqual(messages)
    expect(event.system.some((p: any) => p.text === "DELTA SUMMARY")).toBe(false)
    expect((context.storageMap.get(requestStorageKey("s1")) as any).lastDecision).toBe(
      "skipped-no-summary",
    )
    expect(context.generateCalls).toHaveLength(0)
    await context.cleanup()
  })
})
