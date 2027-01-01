import { describe, expect, test } from "bun:test"
import { estimateText } from "../src/budget.js"
import {
  requestStorageKey,
  summaryStorageKey,
  type HeldSummary,
} from "../src/index.js"
import { fingerprintOf } from "../src/summary.js"
import { callContextHook, contextEvent, setup } from "./helpers.js"
import { BASE_SYSTEM, makeTurns } from "./fixtures.js"

const MODEL = { providerID: "gateway", id: "model-a" }
const NOW = 1_000_000
const SUMMARY_SIZE = 100

function seedStorage(input: {
  sessionID: string
  messages: any[]
  summary: string
  coveredEnd: number
}): Map<string, unknown> {
  const fingerprint = fingerprintOf({
    model: MODEL,
    system: BASE_SYSTEM,
    messages: input.messages,
  })
  const held: HeldSummary = {
    summary: input.summary,
    coveredEnd: input.coveredEnd,
    tailLength: input.messages.length - input.coveredEnd,
    model: fingerprint.model,
    instructionsHash: fingerprint.instructionsHash,
    firstMessageKey: fingerprint.firstMessageKey,
    updatedAt: 0,
  }
  return new Map<string, unknown>([
    [summaryStorageKey(input.sessionID), held],
    [
      requestStorageKey(input.sessionID),
      {
        lastRequestAt: NOW,
        model: fingerprint.model,
        instructionsHash: fingerprint.instructionsHash,
        firstMessageKey: fingerprint.firstMessageKey,
        toolsHash: fingerprint.toolsHash,
      },
    ],
  ])
}

function baseOptions(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    triggerSize: 1000,
    prepareMargin: 100,
    keepSize: 500,
    summarySize: SUMMARY_SIZE,
    minTailTurns: 2,
    autoCompact: true,
    now: () => NOW,
    ...overrides,
  }
}

describe("summary growth cap", () => {
  test("an over-cap held summary regenerates from the originals at coveredEnd with no gap", async () => {
    const messages = makeTurns(5, 350)
    const oversized = "OLD-OVER-CAP ".repeat(100)
    expect(estimateText(oversized)).toBeGreaterThan(SUMMARY_SIZE)
    const storage = seedStorage({
      sessionID: "s1",
      messages,
      summary: oversized,
      coveredEnd: 6,
    })
    const context = await setup(baseOptions(), {
      storage,
      generate: () => ({ text: "REGENERATED SUMMARY" }),
    })
    const event = contextEvent({ sessionID: "s1", model: MODEL, messages: [...messages] })
    await callContextHook(context, event)
    await context.emit("session.step.ended", "s1")

    // The regeneration covers messages 0..coveredEnd-1 and stops at the keep
    // boundary, leaving no gap and no uncovered old range.
    expect(context.generateCalls).toHaveLength(1)
    const prompt = context.generateCalls[0].prompt
    expect(prompt).toContain("TURN-0-")
    expect(prompt).toContain("TURN-1-")
    expect(prompt).toContain("TURN-2-")
    expect(prompt).not.toContain("TURN-3-")
    expect(prompt).not.toContain("OLD-OVER-CAP")

    const stored = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(stored.summary).toBe("REGENERATED SUMMARY")
    expect(stored.coveredEnd).toBe(6)
    expect(stored.coveredEnd).toBe(messages.length - stored.tailLength)
    await context.cleanup()
  })

  test("a compaction hook call with an oversized held summary sets no result and makes no summariser call", async () => {
    const messages = makeTurns(5, 350)
    const oversized = "OVER-CAP ".repeat(100)
    const storage = seedStorage({
      sessionID: "s1",
      messages,
      summary: oversized,
      coveredEnd: 6,
    })
    const context = await setup(baseOptions(), { storage })
    const event = {
      sessionID: "s1",
      model: MODEL,
      system: BASE_SYSTEM,
      messages: [...messages],
      tools: {},
    }
    await context.hooks.get("compaction")!(event)
    expect((event as any).result).toBeUndefined()
    expect(context.generateCalls).toHaveLength(0)
    const state = context.storageMap.get(requestStorageKey("s1")) as any
    expect(state.compactionHookServes ?? 0).toBe(0)
    await context.cleanup()
  })

  test("a context hook call with an over-cap held summary skips substitution", async () => {
    const messages = makeTurns(5, 350)
    const oversized = "OVER-CAP ".repeat(100)
    const storage = seedStorage({
      sessionID: "s1",
      messages,
      summary: oversized,
      coveredEnd: 6,
    })
    const context = await setup(baseOptions(), { storage })
    const event = contextEvent({ sessionID: "s1", model: MODEL, messages: [...messages] })
    await callContextHook(context, event)

    // Full history stays, and no summary text is appended to the system parts.
    expect(event.messages).toEqual(messages)
    expect(event.messages).toHaveLength(messages.length)
    expect(event.system.some((part: any) => part.text === oversized)).toBe(false)
    expect(
      event.system.some((part: any) => part.metadata?.smartCompacting?.kind === "summary"),
    ).toBe(false)
    const state = context.storageMap.get(requestStorageKey("s1")) as any
    expect(state.lastDecision).toBe("withheld")
    expect(context.generateCalls).toHaveLength(0)
    await context.cleanup()
  })

  test("a failed regeneration issues the regeneration prompts, leaves the existing summary in place, and records a failure key over those prompts", async () => {
    // Six covered messages of 300,000 bytes each split into multiple bounded
    // prompts, so the failure happens after a first chunk already succeeded.
    const messages = makeTurns(4, 300_000)
    const oversized = "OVER-CAP ".repeat(100)
    const storage = seedStorage({
      sessionID: "s1",
      messages,
      summary: oversized,
      coveredEnd: 6,
    })
    let calls = 0
    const context = await setup(baseOptions({ keepSize: 1000, minTailTurns: 1 }), {
      storage,
      generate: () => {
        calls += 1
        if (calls === 1) return { text: "PARTIAL CHUNK" }
        throw new Error("summarizer down")
      },
    })
    const originalError = console.error
    console.error = () => {}
    try {
      const event = contextEvent({ sessionID: "s1", model: MODEL, messages: [...messages] })
      await callContextHook(context, event)
      await context.emit("session.step.ended", "s1")

      // Both regeneration prompts were issued; the first chunk was not stored.
      expect(context.generateCalls.length).toBeGreaterThan(1)
      for (const call of context.generateCalls) {
        expect(estimateText(call.prompt)).toBeLessThanOrEqual(300_000)
      }
      const stored = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
      expect(stored.summary).toBe(oversized)
      expect(stored.summary).not.toContain("PARTIAL CHUNK")
      expect(stored.coveredEnd).toBe(6)
      const state = context.storageMap.get(requestStorageKey("s1")) as any
      expect(typeof state.failedSummaryKey).toBe("string")

      // The unchanged retry is skipped: no new summariser call is made.
      const callsAfterFailure = context.generateCalls.length
      await context.emit("session.step.ended", "s1")
      expect(context.generateCalls).toHaveLength(callsAfterFailure)
    } finally {
      console.error = originalError
    }
    await context.cleanup()
  })

  test("a regeneration that still exceeds the cap is withheld and stores no over-cap text", async () => {
    // In-cap held summary whose extension still overflows the cap: the final
    // combined summary is withheld and the existing held summary stays intact.
    const messages = makeTurns(5, 350)
    const existing = "SMALL SUMMARY"
    expect(estimateText(existing)).toBeLessThanOrEqual(SUMMARY_SIZE)
    const storage = seedStorage({
      sessionID: "s1",
      messages,
      summary: existing,
      coveredEnd: 4,
    })
    const regenerated = "HUGE ".repeat(500)
    expect(estimateText(regenerated)).toBeGreaterThan(SUMMARY_SIZE)
    const context = await setup(baseOptions(), {
      storage,
      generate: () => ({ text: regenerated }),
    })
    const event = contextEvent({ sessionID: "s1", model: MODEL, messages: [...messages] })
    await callContextHook(context, event)
    await context.emit("session.step.ended", "s1")

    expect(context.generateCalls).toHaveLength(1)
    const stored = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(stored.summary).toBe(existing)
    expect(stored.summary).not.toContain("HUGE")
    expect(stored.coveredEnd).toBe(4)
    await context.cleanup()
  })

  test("an over-cap regeneration that still exceeds the cap leaves the held summary unchanged", async () => {
    const messages = makeTurns(5, 350)
    const oversized = "ORIGINAL OVER-CAP ".repeat(100)
    const storage = seedStorage({
      sessionID: "s1",
      messages,
      summary: oversized,
      coveredEnd: 6,
    })
    const regenerated = "NEW OVER-CAP ".repeat(100)
    expect(estimateText(regenerated)).toBeGreaterThan(SUMMARY_SIZE)
    const context = await setup(baseOptions(), {
      storage,
      generate: () => ({ text: regenerated }),
    })
    const event = contextEvent({ sessionID: "s1", model: MODEL, messages: [...messages] })
    await callContextHook(context, event)
    await context.emit("session.step.ended", "s1")

    expect(context.generateCalls).toHaveLength(1)
    const stored = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(stored.summary).toBe(oversized)
    expect(stored.summary).not.toBe(regenerated)
    expect(stored.coveredEnd).toBe(6)

    // The withheld regeneration recorded a failure key over its prompts, so
    // the unchanged retry makes no further summariser call.
    const state = context.storageMap.get(requestStorageKey("s1")) as any
    expect(typeof state.failedSummaryKey).toBe("string")
    const callsAfterFirst = context.generateCalls.length
    await context.emit("session.step.ended", "s1")
    expect(context.generateCalls).toHaveLength(callsAfterFirst)
    await context.cleanup()
  })

  test("raising summarySize after a withheld summary re-attempts the same prompt", async () => {
    const messages = makeTurns(5, 350)
    const existing = "SMALL SUMMARY"
    expect(estimateText(existing)).toBeLessThanOrEqual(SUMMARY_SIZE)
    const storage = seedStorage({
      sessionID: "s1",
      messages,
      summary: existing,
      coveredEnd: 4,
    })
    const overCap = "HUGE ".repeat(500)
    expect(estimateText(overCap)).toBeGreaterThan(SUMMARY_SIZE)

    // First run: the regeneration overflows the cap and records a failure key.
    const first = await setup(baseOptions(), {
      storage,
      generate: () => ({ text: overCap }),
    })
    const firstEvent = contextEvent({ sessionID: "s1", model: MODEL, messages: [...messages] })
    await callContextHook(first, firstEvent)
    await first.emit("session.step.ended", "s1")
    expect(first.generateCalls).toHaveLength(1)
    const afterFirst = first.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(afterFirst.summary).toBe(existing)
    await first.cleanup()

    // Second run: the raised cap changes the failure key, so the unchanged
    // prompt is attempted again and its in-cap result is stored.
    const second = await setup(baseOptions({ summarySize: 100_000 }), {
      storage,
      generate: () => ({ text: "FITS AFTER RAISE" }),
    })
    const secondEvent = contextEvent({ sessionID: "s1", model: MODEL, messages: [...messages] })
    await callContextHook(second, secondEvent)
    await second.emit("session.step.ended", "s1")
    expect(second.generateCalls).toHaveLength(1)
    const afterSecond = second.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(afterSecond.summary).toContain("FITS AFTER RAISE")
    await second.cleanup()
  })

  test("a cold request with a fresh over-cap held summary regenerates it before substitution", async () => {
    const messages = makeTurns(5, 350)
    const oversized = "OLD-OVER-CAP ".repeat(100)
    expect(estimateText(oversized)).toBeGreaterThan(SUMMARY_SIZE)
    const storage = seedStorage({
      sessionID: "s1",
      messages,
      summary: oversized,
      coveredEnd: 6,
    })
    // No recorded last request time: the first request after a restart is cold.
    storage.delete(requestStorageKey("s1"))
    const context = await setup(baseOptions(), {
      storage,
      generate: () => ({ text: "REGENERATED SUMMARY" }),
    })
    const event = contextEvent({ sessionID: "s1", model: MODEL, messages: [...messages] })
    await callContextHook(context, event)

    // The over-cap held summary is regenerated on the cold path and the
    // in-cap result is substituted instead of withholding the request.
    expect(context.generateCalls).toHaveLength(1)
    const stored = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(stored.summary).toBe("REGENERATED SUMMARY")
    expect(stored.coveredEnd).toBe(6)
    const state = context.storageMap.get(requestStorageKey("s1")) as any
    expect(state.lastDecision).toBe("substituted")
    await context.cleanup()
  })
})
