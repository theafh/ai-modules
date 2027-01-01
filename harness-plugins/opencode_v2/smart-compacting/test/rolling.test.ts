import { describe, expect, test } from "bun:test"
import {
  computeKeepBoundary,
  estimateText,
  requestStorageKey,
  SUMMARY_REQUEST_TOKEN_LIMIT,
  summaryStorageKey,
  fingerprintOf,
  type HeldSummary,
} from "../src/index.js"
import { callContextHook, contextEvent, setup, userMessage } from "./helpers.js"
import { BASE_SYSTEM, makeTurns, prepareSession } from "./fixtures.js"

describe("rolling summary", () => {
  test("reuses the held summary when model, instructions, first message, and tail are unchanged", async () => {
    let summaryCount = 0
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        now: () => 1_000_000,
      },
      { generate: () => ({ text: `SUMMARY-${++summaryCount}` }) },
    )
    const messages = makeTurns(5, 350)
    await prepareSession(context, "s1", messages)
    expect(context.generateCalls).toHaveLength(1)
    const stored = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(stored.summary).toBe("SUMMARY-1")
    expect(stored.coveredEnd).toBe(6)

    // Same messages and prefix: preparation is reused and makes no model call.
    await context.emit("session.step.ended", "s1")
    expect(context.generateCalls).toHaveLength(1)
    const again = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(again.summary).toBe("SUMMARY-1")
    await context.cleanup()
  })

  test("reuses the held summary when the keep boundary moves backward instead of re-summarising from message 0", async () => {
    let summaryCount = 0
    const context = await setup(
      {
        triggerSize: 600,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        now: () => 1_000_000,
      },
      { generate: () => ({ text: `SUMMARY-${++summaryCount}` }) },
    )
    const five = makeTurns(5, 350)
    await prepareSession(context, "s1", five)
    expect(context.generateCalls).toHaveLength(1)
    const held = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(held.coveredEnd).toBe(6)

    // Keep the first message identical so the fingerprint matches, but shrink
    // the later turns so the keep boundary moves backward below coveredEnd.
    const movedBackward = five.map((message, index) => {
      if (index < 2) return message
      const turn = Math.floor(index / 2)
      const role = index % 2 === 0 ? "user" : "assistant"
      return {
        ...message,
        content: [{ type: "text", text: `TURN-${turn}-${role} ${"a".repeat(170)}` }],
      }
    })
    const boundary = computeKeepBoundary(movedBackward, { keepSize: 500, minTailTurns: 2 })
    expect(boundary.startIndex).toBeGreaterThan(0)
    expect(boundary.startIndex).toBeLessThan(held.coveredEnd)
    const event = contextEvent({ sessionID: "s1", messages: movedBackward })
    await callContextHook(context, event)
    await context.emit("session.step.ended", "s1")

    // The held summary is kept unchanged with no summariser call and its
    // recorded coveredEnd intact; no new prompt carries a message before it.
    expect(context.generateCalls).toHaveLength(1)
    // The initial preparation prompt carries the covered messages, and the
    // length assertion above proves no second prompt was generated.
    expect(context.generateCalls[0].prompt).toContain("TURN-0-")
    const stored = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(stored.summary).toBe("SUMMARY-1")
    expect(stored.coveredEnd).toBe(6)
    await context.cleanup()
  })

  test("regenerates from scratch when the message list shrinks below the held coveredEnd", async () => {
    let now = 1_000_000
    let summaryCount = 0
    const context = await setup(
      {
        triggerSize: 400,
        prepareMargin: 100,
        keepSize: 400,
        minTailTurns: 2,
        autoCompact: false,
        coldAfterHours: 4,
        now: () => now,
      },
      { generate: () => ({ text: `SUMMARY-${++summaryCount}` }) },
    )
    const full = makeTurns(5, 350)
    await prepareSession(context, "s1", full)
    expect(context.generateCalls).toHaveLength(1)
    const before = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(before.coveredEnd).toBe(6)

    // Drop the tail so the held coveredEnd (6) now exceeds the message list
    // length (5) while the first message and keep boundary stay valid.
    now += 5 * 3_600_000
    const shrunk = full.slice(0, 5)
    const boundary = computeKeepBoundary(shrunk, { keepSize: 400, minTailTurns: 2 })
    expect(boundary.startIndex).toBeGreaterThan(0)
    expect(before.coveredEnd).toBeGreaterThan(shrunk.length)
    const event = contextEvent({ sessionID: "s1", messages: shrunk })
    await callContextHook(context, event)

    // An out-of-range held summary must not be reused or extended: it
    // regenerates from message 0 and substitutes the fresh summary.
    expect(context.generateCalls).toHaveLength(2)
    expect(context.generateCalls[1].prompt).toContain("TURN-0-")
    const after = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(after.summary).toBe("SUMMARY-2")
    expect(after.coveredEnd).toBe(2)
    expect(event.messages.length).toBeLessThan(shrunk.length)
    expect(event.system.some((p: any) => p.text === "SUMMARY-2")).toBe(true)
    await context.cleanup()
  })

  test("extends the summary by only the delta when the boundary moves", async () => {
    let summaryCount = 0
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        now: () => 1_000_000,
      },
      { generate: () => ({ text: `SUMMARY-${++summaryCount}` }) },
    )
    const five = makeTurns(5, 350)
    await prepareSession(context, "s1", five)
    expect(context.generateCalls).toHaveLength(1)
    const first = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(first.coveredEnd).toBe(6)

    const six = makeTurns(6, 350)
    const event = contextEvent({ sessionID: "s1", messages: six })
    await callContextHook(context, event)
    await context.emit("session.step.ended", "s1")

    expect(context.generateCalls).toHaveLength(2)
    const secondPrompt = context.generateCalls[1].prompt
    // Only the delta turn (turn 3, messages 6..8) is summarized.
    expect(secondPrompt).toContain("TURN-3-user")
    expect(secondPrompt).toContain("TURN-3-assistant")
    expect(secondPrompt).not.toContain("TURN-0-")
    expect(secondPrompt).not.toContain("TURN-1-")
    expect(secondPrompt).not.toContain("TURN-2-")
    // The previous summary text is never passed to the summarizer.
    expect(secondPrompt).not.toContain("SUMMARY-1")
    const second = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(second.coveredEnd).toBe(8)
    expect(second.summary).toBe("SUMMARY-1\nSUMMARY-2")
    await context.cleanup()
  })

  for (const change of ["model", "instructions", "first-message"] as const) {
    test(`regenerates from scratch when the ${change} changes`, async () => {
      let summaryCount = 0
      const context = await setup(
        {
          triggerSize: 1000,
          prepareMargin: 100,
          keepSize: 500,
          minTailTurns: 2,
          autoCompact: false,
          now: () => 1_000_000,
        },
        { generate: () => ({ text: `SUMMARY-${++summaryCount}` }) },
      )
      const messages = makeTurns(5, 350)
      await prepareSession(context, "s1", messages)
      expect(context.generateCalls).toHaveLength(1)

      const changed = [...messages]
      const eventInput: any = { sessionID: "s1", messages: changed }
      if (change === "model") eventInput.model = { providerID: "gateway", id: "model-b" }
      if (change === "instructions") eventInput.system = [{ type: "text", text: "CHANGED SYSTEM" }]
      if (change === "first-message") {
        changed[0] = userMessage(`CHANGED-FIRST ${"a".repeat(350)}`, "u0-changed")
      }
      // The changed prefix is cold on its first context call, which refreshes
      // the summary from scratch; the second matching call is warm and reuses
      // it.
      await callContextHook(context, contextEvent(eventInput))
      await callContextHook(context, contextEvent(eventInput))
      await context.emit("session.step.ended", "s1")

      expect(context.generateCalls).toHaveLength(2)
      const prompt = context.generateCalls[1].prompt
      // A full regeneration covers the whole prefix, not only a delta.
      expect(prompt).toContain("TURN-0-")
      expect(prompt).toContain("TURN-1-")
      expect(prompt).not.toContain("SUMMARY-1")
      const stored = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
      expect(stored.summary).toBe("SUMMARY-2")
      await context.cleanup()
    })
  }

  test("starts preparation on session.step.ended at triggerSize - prepareMargin without idle", async () => {
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 400,
        keepSize: 300,
        minTailTurns: 2,
        autoCompact: false,
        now: () => 1_000_000,
      },
      { generate: () => ({ text: "READY" }) },
    )
    // Below the 600-token preparation threshold.
    const small = makeTurns(2, 350)
    await callContextHook(context, contextEvent({ sessionID: "s1", messages: small }))
    await context.emit("session.step.ended", "s1")
    expect(context.generateCalls).toHaveLength(0)

    // First estimate at or above the threshold starts preparation, with no idle event.
    const large = makeTurns(3, 350)
    await callContextHook(context, contextEvent({ sessionID: "s1", messages: large }))
    await context.emit("session.step.ended", "s1")
    expect(context.generateCalls).toHaveLength(1)
    // The plugin never registers experimental.idle for preparation.
    expect(context.hooks.has("experimental.idle")).toBe(false)
    await context.cleanup()
  })

  test("uses the compaction agent's data.model when present and the session model otherwise", async () => {
    const compactionModel = { providerID: "gateway", id: "compaction-model" }
    const withAgent = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        now: () => 1_000_000,
      },
      {
        generate: () => ({ text: "S" }),
        agentGet: async () => ({
          location: { directory: "/work" },
          data: { model: compactionModel },
        }),
      },
    )
    await prepareSession(withAgent, "s1", makeTurns(5, 350))
    expect(withAgent.generateCalls).toHaveLength(1)
    expect(withAgent.generateCalls[0].model).toEqual(compactionModel)
    expect(withAgent.agentGets).toContain("compaction")
    await withAgent.cleanup()

    const withoutAgent = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        now: () => 1_000_000,
      },
      {
        generate: () => ({ text: "S" }),
        agentGet: async () => undefined,
      },
    )
    const sessionModel = { providerID: "gateway", id: "session-model" }
    await prepareSession(withoutAgent, "s1", makeTurns(5, 350), sessionModel)
    expect(withoutAgent.generateCalls).toHaveLength(1)
    expect(withoutAgent.generateCalls[0].model).toEqual(sessionModel)
    await withoutAgent.cleanup()
  })

  test("cleanup aborts the subscription and a later step.ended starts no preparation", async () => {
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        now: () => 1_000_000,
      },
      { generate: () => ({ text: "S" }) },
    )
    expect(context.subscriptions).toHaveLength(1)
    expect([...context.subscriptions[0].types]).toEqual(["session.step.ended", "session.deleted"])
    const signal = context.subscriptions[0].signal
    expect(signal?.aborted).toBe(false)

    const five = makeTurns(5, 350)
    // The first cold request refreshes once and prepares a summary.
    await callContextHook(context, contextEvent({ sessionID: "s1", messages: five }))
    expect(context.generateCalls).toHaveLength(1)
    // A longer warm request would extend the summary on the next step end.
    const six = makeTurns(6, 350)
    await callContextHook(context, contextEvent({ sessionID: "s1", messages: six }))
    await context.cleanup()
    expect(signal?.aborted).toBe(true)
    await context.emit("session.step.ended", "s1")
    expect(context.generateCalls).toHaveLength(1)
  })

  test("an invalidated summary is not substituted and the next step.ended prepares again", async () => {
    let summaryCount = 0
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: true,
        now: () => 1_000_000,
      },
      { generate: () => ({ text: `SUMMARY-${++summaryCount}` }) },
    )
    const five = makeTurns(5, 350)
    await prepareSession(context, "s1", five)
    expect(context.generateCalls).toHaveLength(1)
    const before = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(before.coveredEnd).toBe(6)

    // Add two turns: the keep boundary moves past the covered range, so the
    // tail since the covered range exceeds keepSize and the held summary is
    // invalid for substitution.
    const seven = makeTurns(7, 350)
    const event = contextEvent({ sessionID: "s1", messages: seven })
    await callContextHook(context, event)
    expect(event.messages).toEqual(seven)
    expect(event.messages).toHaveLength(seven.length)
    expect(event.system.some((p: any) => p.text === "SUMMARY-1")).toBe(false)

    // The next step.ended starts a fresh preparation that covers the new range.
    await context.emit("session.step.ended", "s1")
    expect(context.generateCalls).toHaveLength(2)
    const after = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(after.coveredEnd).toBe(10)
    expect(after.summary).toContain("SUMMARY-1")
    expect(after.summary).toContain("SUMMARY-2")
    await context.cleanup()
  })

  test("a failed preparation logs, stores no summary, sends uncompacted, suppresses the unchanged retry, and retries after the transcript changes", async () => {
    let attempts = 0
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: true,
        now: () => 1_000_000,
      },
      {
        generate: () => {
          attempts += 1
          if (attempts === 1) throw new Error("generator down")
          return { text: "RECOVERED" }
        },
      },
    )
    const messages = makeTurns(5, 350)
    const errors: unknown[][] = []
    const originalError = console.error
    console.error = (...args: unknown[]) => {
      errors.push(args)
    }
    try {
      // Two matching context calls establish a warm prior request.
      await callContextHook(context, contextEvent({ sessionID: "s1", messages }))
      await callContextHook(context, contextEvent({ sessionID: "s1", messages }))
      await context.emit("session.step.ended", "s1")
      expect(context.generateCalls).toHaveLength(1)
      expect(errors.length).toBeGreaterThan(0)
      expect(context.storageMap.get(summaryStorageKey("s1"))).toBeUndefined()

      // Trigger holds, but no summary exists, so the request is uncompacted.
      const event = contextEvent({ sessionID: "s1", messages })
      await callContextHook(context, event)
      expect(event.messages).toEqual(messages)

      // The next step.ended with the same transcript and fingerprint skips the
      // unchanged failed request instead of repeating it.
      await context.emit("session.step.ended", "s1")
      expect(context.generateCalls).toHaveLength(1)

      // Once the transcript changes, preparation retries and succeeds.
      const longer = makeTurns(6, 350)
      await callContextHook(context, contextEvent({ sessionID: "s1", messages: longer }))
      await context.emit("session.step.ended", "s1")
      expect(context.generateCalls).toHaveLength(2)
      const stored = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
      expect(stored.summary).toBe("RECOVERED")
    } finally {
      console.error = originalError
    }
    await context.cleanup()
  })

  test("a cold session that never went warm starts one bounded summary refresh and substitutes the result", async () => {
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        now: () => 1_000_000,
      },
      { generate: () => ({ text: "COLD SUMMARY" }) },
    )
    const messages = makeTurns(5, 350)
    // The first request has no recorded prior request and no held summary, so
    // it is cold: the context hook refreshes once before substitution.
    const event = contextEvent({ sessionID: "s1", messages })
    await callContextHook(context, event)
    expect(context.generateCalls).toHaveLength(1)
    expect(estimateText(context.generateCalls[0].prompt)).toBeLessThanOrEqual(
      SUMMARY_REQUEST_TOKEN_LIMIT,
    )
    const stored = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(stored.summary).toBe("COLD SUMMARY")
    expect(event.messages.length).toBeLessThan(messages.length)
    expect(event.system.some((p: any) => p.text === "COLD SUMMARY")).toBe(true)
    await context.cleanup()
  })

  test("a cold resume with a stale coveredEnd refreshes and substitutes the refreshed summary", async () => {
    let now = 1_000_000
    let summaryCount = 0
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
      { generate: () => ({ text: `SUMMARY-${++summaryCount}` }) },
    )
    const five = makeTurns(5, 350)
    await prepareSession(context, "s1", five)
    expect(context.generateCalls).toHaveLength(1)
    const before = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(before.coveredEnd).toBe(6)

    now += 5 * 3_600_000
    const seven = makeTurns(7, 350)
    const resumed = contextEvent({ sessionID: "s1", messages: seven })
    await callContextHook(context, resumed)
    expect(context.generateCalls).toHaveLength(2)
    expect(context.generateCalls[1].prompt).toContain("TURN-3-user")
    expect(resumed.messages.length).toBeLessThan(seven.length)
    expect(resumed.system.some((p: any) => p.text === "SUMMARY-1\nSUMMARY-2")).toBe(true)
    const after = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(after.coveredEnd).toBe(10)
    expect(after.summary).toBe("SUMMARY-1\nSUMMARY-2")
    await context.cleanup()
  })

  test("a cold resume with a prefix-mismatched held summary regenerates from scratch and substitutes the refreshed summary", async () => {
    let now = 1_000_000
    let summaryCount = 0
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
      { generate: () => ({ text: `SUMMARY-${++summaryCount}` }) },
    )
    const messages = makeTurns(5, 350)
    await prepareSession(context, "s1", messages)
    expect(context.generateCalls).toHaveLength(1)

    now += 5 * 3_600_000
    const model = { providerID: "gateway", id: "model-b" }
    const resumed = contextEvent({ sessionID: "s1", model, messages })
    await callContextHook(context, resumed)
    expect(context.generateCalls).toHaveLength(2)
    const prompt = context.generateCalls[1].prompt
    expect(prompt).toContain("TURN-0-")
    expect(prompt).not.toContain("SUMMARY-1")
    expect(resumed.messages.length).toBeLessThan(messages.length)
    expect(resumed.system.some((p: any) => p.text === "SUMMARY-2")).toBe(true)
    expect(resumed.system.some((p: any) => p.text === "SUMMARY-1")).toBe(false)
    const after = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(after.summary).toBe("SUMMARY-2")
    expect(after.model).toContain("model-b")
    await context.cleanup()
  })

  test("a cold session with no summary whose refresh rejects sends uncompacted and stores no summary", async () => {
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        now: () => 1_000_000,
      },
      {
        generate: () => {
          throw new Error("summarizer down")
        },
      },
    )
    const messages = makeTurns(5, 350)
    const originalError = console.error
    console.error = () => {}
    try {
      const event = contextEvent({ sessionID: "s1", messages })
      await callContextHook(context, event)
      expect(context.generateCalls).toHaveLength(1)
      expect(event.messages).toEqual(messages)
      expect(event.system.some((p: any) => p.metadata?.smartCompacting?.kind === "summary")).toBe(
        false,
      )
      expect(context.storageMap.get(summaryStorageKey("s1"))).toBeUndefined()
      const requestState = context.storageMap.get(requestStorageKey("s1")) as any
      expect(typeof requestState.failedSummaryKey).toBe("string")
    } finally {
      console.error = originalError
    }
    await context.cleanup()
  })

  test("a failed cold refresh does not substitute a prefix-mismatched held summary", async () => {
    let now = 1_000_000
    let attempts = 0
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
      {
        generate: () => {
          attempts += 1
          if (attempts === 1) return { text: "HELD SUMMARY" }
          throw new Error("summarizer down")
        },
      },
    )
    const messages = makeTurns(5, 350)
    await prepareSession(context, "s1", messages)
    expect(context.generateCalls).toHaveLength(1)
    now += 5 * 3_600_000
    const originalError = console.error
    console.error = () => {}
    try {
      const event = contextEvent({
        sessionID: "s1",
        model: { providerID: "gateway", id: "model-b" },
        messages,
      })
      await callContextHook(context, event)
      expect(context.generateCalls).toHaveLength(2)
      expect(event.messages).toEqual(messages)
      expect(event.system.some((p: any) => p.text === "HELD SUMMARY")).toBe(false)
      const stored = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
      expect(stored.summary).toBe("HELD SUMMARY")
      const requestState = context.storageMap.get(requestStorageKey("s1")) as any
      expect(typeof requestState.failedSummaryKey).toBe("string")
    } finally {
      console.error = originalError
    }
    await context.cleanup()
  })

  test("a warm request after a failed cold refresh does not substitute the prefix-mismatched held summary", async () => {
    let attempts = 0
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: true,
        now: () => 1_000_000,
      },
      {
        generate: () => {
          attempts += 1
          if (attempts === 1) return { text: "HELD SUMMARY" }
          throw new Error("summarizer down")
        },
      },
    )
    const messages = makeTurns(5, 350)
    await prepareSession(context, "s1", messages)
    expect(context.generateCalls).toHaveLength(1)
    const originalError = console.error
    console.error = () => {}
    try {
      const model = { providerID: "gateway", id: "model-b" }
      const cold = contextEvent({ sessionID: "s1", model, messages })
      await callContextHook(context, cold)
      expect(context.generateCalls).toHaveLength(2)
      expect(cold.messages).toEqual(messages)

      // The request state now records model-b, so the next request is warm,
      // but the held summary still carries model-a's prefix and must stay
      // unsubstituted until a refresh succeeds.
      const warm = contextEvent({ sessionID: "s1", model, messages })
      await callContextHook(context, warm)
      expect(warm.messages).toEqual(messages)
      expect(warm.system.some((p: any) => p.text === "HELD SUMMARY")).toBe(false)
    } finally {
      console.error = originalError
    }
    await context.cleanup()
  })

  test("a transcript above the relay bound sends multiple bounded summary requests under the 350,000-token rule", async () => {
    const recorded413: Array<{ status: 413; tokens: number }> = []
    const accepted: number[] = []
    const context = await setup(
      {
        triggerSize: 100_000,
        prepareMargin: 10_000,
        keepSize: 200_000,
        minTailTurns: 2,
        autoCompact: false,
        now: () => 1_000_000,
      },
      {
        generate: (input) => {
          const tokens = estimateText(input.prompt)
          // The relay's per-turn new-token rule for a cursor-less request.
          if (tokens >= 350_000) {
            recorded413.push({ status: 413, tokens })
            throw new Error("413 context_length_exceeded")
          }
          accepted.push(tokens)
          return { text: `CHUNK-${accepted.length}` }
        },
      },
    )
    const messages = makeTurns(8, 200_000)
    await callContextHook(context, contextEvent({ sessionID: "s1", messages }))
    await callContextHook(context, contextEvent({ sessionID: "s1", messages }))
    await context.emit("session.step.ended", "s1")

    expect(recorded413).toHaveLength(0)
    expect(context.generateCalls.length).toBeGreaterThan(1)
    expect(accepted).toHaveLength(context.generateCalls.length)
    for (const call of context.generateCalls) {
      expect(estimateText(call.prompt)).toBeLessThan(350_000)
    }
    const stored = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(stored.summary).toContain("CHUNK-1")
    expect(stored.summary).toContain(`CHUNK-${accepted.length}`)
    await context.cleanup()
  })

  test("non-text image payloads render as bounded placeholders in the summary prompt", async () => {
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        now: () => 1_000_000,
      },
      { generate: () => ({ text: "IMAGE SUMMARY" }) },
    )
    const messages = makeTurns(5, 350)
    const base64 = "A".repeat(2_000_000)
    messages[1] = {
      ...messages[1],
      content: [
        ...(messages[1].content as any[]),
        { type: "image", image: base64, mediaType: "image/png" },
      ],
    }
    await callContextHook(context, contextEvent({ sessionID: "s1", messages }))
    await callContextHook(context, contextEvent({ sessionID: "s1", messages }))
    await context.emit("session.step.ended", "s1")
    expect(context.generateCalls).toHaveLength(1)
    const prompt = context.generateCalls[0].prompt
    expect(prompt).toContain("[image image/png]")
    expect(prompt).not.toContain("AAAAAAAAAAAAAAAAAAAA")
    expect(prompt.length).toBeLessThan(10_000)
    await context.cleanup()
  })

  test("no-compounding: extension summarizes only messages after the covered range and never passes the previous summary", async () => {
    let summaryCount = 0
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        now: () => 1_000_000,
      },
      { generate: () => ({ text: `BASE-${++summaryCount}` }) },
    )
    await prepareSession(context, "s1", makeTurns(5, 350))
    const before = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    expect(before.summary).toBe("BASE-1")
    await callContextHook(context, contextEvent({ sessionID: "s1", messages: makeTurns(6, 350) }))
    await context.emit("session.step.ended", "s1")
    expect(context.generateCalls).toHaveLength(2)
    const prompt = context.generateCalls[1].prompt
    expect(prompt).toContain("TURN-3-user")
    expect(prompt).not.toContain("TURN-0-")
    expect(prompt).not.toContain("TURN-2-")
    expect(prompt).not.toContain("BASE-1")
    expect((context.storageMap.get(summaryStorageKey("s1")) as HeldSummary).summary).toBe(
      "BASE-1\nBASE-2",
    )
    await context.cleanup()
  })

  test("an unrecorded session is cold: substitutes a valid held summary without refreshing and refreshes when none is held", async () => {
    const messages = makeTurns(5, 350)
    const model = { providerID: "gateway", id: "model-a" }
    const fingerprint = fingerprintOf({ model, system: BASE_SYSTEM, messages })
    const held: HeldSummary = {
      summary: "PREPARED",
      coveredEnd: 6,
      tailLength: messages.length - 6,
      model: fingerprint.model,
      instructionsHash: fingerprint.instructionsHash,
      firstMessageKey: fingerprint.firstMessageKey,
      updatedAt: 0,
    }
    const withSummary = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        now: () => 1_000_000,
      },
      { storage: new Map([[summaryStorageKey("s1"), held]]) },
    )
    const substituted = contextEvent({ sessionID: "s1", model, messages })
    await callContextHook(withSummary, substituted)
    expect(withSummary.generateCalls).toHaveLength(0)
    expect(substituted.messages.length).toBeLessThan(messages.length)
    expect(substituted.system.some((p: any) => p.text === "PREPARED")).toBe(true)
    await withSummary.cleanup()

    const withoutSummary = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        now: () => 1_000_000,
      },
      { storage: new Map(), generate: () => ({ text: "REFRESHED" }) },
    )
    const refreshed = contextEvent({ sessionID: "s1", model, messages })
    await callContextHook(withoutSummary, refreshed)
    expect(withoutSummary.generateCalls).toHaveLength(1)
    expect(refreshed.messages.length).toBeLessThan(messages.length)
    expect(refreshed.system.some((p: any) => p.text === "REFRESHED")).toBe(true)
    await withoutSummary.cleanup()
  })

  test("a summary written directly into storage after a miss is visible on the next read", async () => {
    const messages = makeTurns(5, 350)
    const model = { providerID: "gateway", id: "model-a" }
    const fingerprint = fingerprintOf({ model, system: BASE_SYSTEM, messages })
    const now = 1_000_000
    const storage = new Map<string, unknown>([
      [
        requestStorageKey("s1"),
        {
          lastRequestAt: now,
          model: fingerprint.model,
          instructionsHash: fingerprint.instructionsHash,
          firstMessageKey: fingerprint.firstMessageKey,
          toolsHash: fingerprint.toolsHash,
        },
      ],
    ])
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: true,
        now: () => now,
      },
      { storage, generate: () => ({ text: "SHOULD NOT GENERATE" }) },
    )

    // Reads that still find no summary leave the request unsubstituted.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const event = contextEvent({ sessionID: "s1", model, messages })
      await callContextHook(context, event)
      expect(event.messages).toHaveLength(messages.length)
      expect(event.system.some((p: any) => p.text === "SHOULD NOT GENERATE")).toBe(false)
    }
    expect(context.generateCalls).toHaveLength(0)

    // A summary written straight into storage, bypassing writeSummary, is
    // visible on the next read without a restart.
    storage.set(summaryStorageKey("s1"), {
      summary: "EXTERNAL SUMMARY",
      coveredEnd: 6,
      tailLength: messages.length - 6,
      model: fingerprint.model,
      instructionsHash: fingerprint.instructionsHash,
      firstMessageKey: fingerprint.firstMessageKey,
      updatedAt: now,
    } satisfies HeldSummary)

    const after = contextEvent({ sessionID: "s1", model, messages })
    await callContextHook(context, after)
    expect(after.messages.length).toBeLessThan(messages.length)
    expect(after.system.some((p: any) => p.text === "EXTERNAL SUMMARY")).toBe(true)
    expect(context.generateCalls).toHaveLength(0)
    await context.cleanup()
  })
})
