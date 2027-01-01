import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { estimateText } from "../src/budget.js"
import {
  GATEWAY_COLD_TOKEN_LIMIT,
  requestStorageKey,
  summaryStorageKey,
  type HeldSummary,
} from "../src/index.js"
import { fingerprintOf } from "../src/summary.js"
import {
  assistantMessage,
  assistantToolCall,
  callContextHook,
  contextEvent,
  setup,
  tick,
  toolResultMessage,
  userMessage,
} from "./helpers.js"
import { BASE_SYSTEM, makeTurns, prepareSession } from "./fixtures.js"

function applyMessages(): any[] {
  return [
    ...makeTurns(4, 350),
    userMessage(`TAIL-USER ${"a".repeat(350)}`, "tail-u"),
    assistantToolCall("read", { path: "x" }, "tail-a"),
    toolResultMessage("read", "r".repeat(175), "tail-tool"),
  ]
}

describe("apply and pinned entries", () => {
  test("substitutes system, summary SystemPart, pinned entries, and kept tail without touching stored messages", async () => {
    const directory = mkdtempSync(join(tmpdir(), "smart-compacting-pins-"))
    try {
      writeFileSync(join(directory, "CHARTER.md"), "CHARTER TEXT")
      writeFileSync(join(directory, "SPEC.md"), "SPEC TEXT")
      const context = await setup(
        {
          triggerSize: 1000,
          prepareMargin: 100,
          keepSize: 250,
          minTailTurns: 2,
          autoCompact: true,
          now: () => 1_000_000,
          pinEntries: { "guardrail.charter": "CHARTER.md", spec: "SPEC.md" },
        },
        {
          directory,
          generate: () => ({ text: "HELD SUMMARY" }),
          sessionMessages: new Map([["s1", []]]),
        },
      )
      const messages = applyMessages()
      context.sessionMessages.set("s1", [...messages])

      // First context call writes each existing pin entry once and injects the
      // pinned system parts.
      const first = contextEvent({ sessionID: "s1", messages: [...messages] })
      await callContextHook(context, first)
      expect(context.instructionEntries).toHaveLength(2)
      const writtenKeys = context.instructionEntries.map((entry) => entry.key).sort()
      expect(writtenKeys).toEqual(["guardrail.charter", "spec"])
      expect(
        context.instructionEntries.find((entry) => entry.key === "guardrail.charter")?.value,
      ).toBe("CHARTER TEXT")
      expect(context.instructionEntries.find((entry) => entry.key === "spec")?.value).toBe(
        "SPEC TEXT",
      )
      expect(
        first.system.some(
          (part: any) =>
            part.metadata?.experimental?.instructions?.key === "guardrail.charter" &&
            part.text === "CHARTER TEXT",
        ),
      ).toBe(true)

      // The first cold call refreshed once; a matching warm call and the
      // pushed step end reuse that summary without another model call.
      const warm = contextEvent({ sessionID: "s1", messages: [...messages] })
      await callContextHook(context, warm)
      await context.emit("session.step.ended", "s1")
      expect(context.generateCalls).toHaveLength(1)
      const held = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
      expect(held.summary).toBe("HELD SUMMARY")
      const generateBefore = context.generateCalls.length

      // Second context call substitutes; no new pin writes and no fresh model call.
      const second = contextEvent({ sessionID: "s1", messages: [...messages] })
      await callContextHook(context, second)
      expect(context.instructionEntries).toHaveLength(2)
      expect(context.generateCalls).toHaveLength(generateBefore)

      // System prompt, pinned entries, and summary are system parts.
      expect(second.system.some((part: any) => part.text === "BASE SYSTEM")).toBe(true)
      expect(second.system.some((part: any) => part.type === "text" && part.text === held.summary)).toBe(
        true,
      )
      for (const [key, text] of [
        ["guardrail.charter", "CHARTER TEXT"],
        ["spec", "SPEC TEXT"],
      ] as const) {
        const part = second.system.find(
          (candidate: any) => candidate.metadata?.experimental?.instructions?.key === key,
        )
        expect(part).toBeDefined()
        expect(part.metadata.experimental.instructions.text).toBe(text)
        expect(part.text).toBe(text)
      }

      // Kept tail is full turns starting at a user message; the tool pair stays whole.
      // minTailTurns 2 widens the tail to two full turns: messages 6..10.
      expect(second.messages).toHaveLength(5)
      expect(second.messages[0]).toBe(messages[6])
      expect(second.messages[0].role).toBe("user")
      expect(second.messages[3]).toBe(messages[9])
      expect(second.messages[4]).toBe(messages[10])
      expect(second.messages.some((m: any) => m.role === "tool")).toBe(true)

      // The stored session messages were never rewritten.
      expect(context.sessionMessages.get("s1")).toEqual(messages)
      await context.cleanup()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("wires pinned entries and the substituted flag into the trigger estimate", async () => {
    const directory = mkdtempSync(join(tmpdir(), "smart-compacting-trigger-wiring-"))
    try {
      const pinnedText = "p".repeat(3500)
      writeFileSync(join(directory, "CHARTER.md"), pinnedText)
      const model = { providerID: "gateway", id: "model-a" }
      const messages = makeTurns(4, 10)
      const now = 1_000_000
      const fingerprint = fingerprintOf({ model, system: BASE_SYSTEM, messages })
      const held: HeldSummary = {
        summary: "SEEDED SUMMARY",
        coveredEnd: 4,
        tailLength: messages.length - 4,
        model: fingerprint.model,
        instructionsHash: fingerprint.instructionsHash,
        firstMessageKey: fingerprint.firstMessageKey,
        updatedAt: 0,
      }
      const storage = new Map<string, unknown>([
        [summaryStorageKey("s1"), held],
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
          triggerSize: 1500,
          prepareMargin: 100,
          keepSize: 130,
          minTailTurns: 2,
          autoCompact: true,
          now: () => now,
        },
        {
          directory,
          storage,
          sessionMessages: new Map([
            ["s1", [{ type: "assistant", tokens: { input: 1000, output: 0, reasoning: 0 } }]],
          ]),
        },
      )
      const measuredWithoutPinned = 1000
      const measuredWithPinned = 1000 + estimateText(pinnedText)
      expect(measuredWithoutPinned).toBeLessThan(1500)
      expect(measuredWithPinned).toBeGreaterThanOrEqual(1500)

      // Warm request: the stored measurement plus the pinned file's text
      // crosses the trigger, so autoCompact substitutes. Without the pinned
      // term the estimate stays below the trigger and the warm request is left
      // untouched.
      const first = contextEvent({
        sessionID: "s1",
        model,
        system: BASE_SYSTEM,
        messages: [...messages],
      })
      await callContextHook(context, first)
      expect(first.messages.length).toBeLessThan(messages.length)
      expect(first.system.some((part: any) => part.text === "SEEDED SUMMARY")).toBe(true)

      // The next request follows a substituted one: the stored measurement is
      // ignored, so the estimate falls below the trigger and the request is not
      // substituted even though the measured estimate would cross it.
      const second = contextEvent({
        sessionID: "s1",
        model,
        system: BASE_SYSTEM,
        messages: [...messages],
      })
      await callContextHook(context, second)
      expect(second.messages).toEqual(messages)
      expect(second.system.some((part: any) => part.text === "SEEDED SUMMARY")).toBe(false)
      await context.cleanup()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("the default pinEntries pins only guardrail documents that exist", async () => {
    const directory = mkdtempSync(join(tmpdir(), "smart-compacting-default-pins-"))
    try {
      writeFileSync(join(directory, "CHARTER.md"), "CHARTER ONLY")
      const context = await setup(
        {
          triggerSize: 1000,
          prepareMargin: 100,
          keepSize: 500,
          minTailTurns: 2,
          now: () => 1_000_000,
        },
        { directory },
      )
      const event = contextEvent({ sessionID: "s1", messages: makeTurns(2, 350) })
      await callContextHook(context, event)
      expect(context.instructionEntries).toHaveLength(1)
      expect(context.instructionEntries[0].key).toBe("guardrail.charter")
      expect(event.system.some((p: any) => p.metadata?.experimental?.instructions?.key === "guardrail.charter")).toBe(true)
      await context.cleanup()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("pins an entry at 65,536 bytes and skips one at 65,537 bytes with a warning", async () => {
    const directory = mkdtempSync(join(tmpdir(), "smart-compacting-pin-bound-"))
    const warnings: unknown[][] = []
    const originalWarn = console.warn
    console.warn = ((...args: unknown[]) => {
      warnings.push(args)
    }) as typeof console.warn
    try {
      writeFileSync(join(directory, "CHARTER.md"), "a".repeat(65536))
      writeFileSync(join(directory, "TESTING.md"), "b".repeat(65537))
      const context = await setup(
        {
          triggerSize: 1000,
          prepareMargin: 100,
          keepSize: 500,
          minTailTurns: 2,
          now: () => 1_000_000,
        },
        { directory },
      )
      const event = contextEvent({ sessionID: "s1", messages: makeTurns(2, 350) })
      await callContextHook(context, event)

      // The 65,536-byte entry is pinned; the 65,537-byte entry is skipped.
      expect(context.instructionEntries.map((entry) => entry.key)).toEqual([
        "guardrail.charter",
      ])
      expect(context.instructionEntries[0].value).toBe("a".repeat(65536))
      expect(
        event.system.some(
          (part: any) => part.metadata?.experimental?.instructions?.key === "guardrail.charter",
        ),
      ).toBe(true)
      expect(
        event.system.some(
          (part: any) => part.metadata?.experimental?.instructions?.key === "guardrail.testing",
        ),
      ).toBe(false)

      // The skip is recorded through the plugin's warn helper, naming the key
      // and byte size of the skipped entry.
      const skipLines = warnings
        .map((args) => args.map(String).join(" "))
        .filter((line) => line.includes("skipping pinned entry"))
      expect(skipLines).toHaveLength(1)
      expect(skipLines[0]).toContain("guardrail.testing")
      expect(skipLines[0]).toContain("65537")
      await context.cleanup()
    } finally {
      console.warn = originalWarn
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe("hook scope", () => {
  test("registers only context, compaction, and http.response; never rewrites compaction or title", async () => {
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
    const keys = [...context.hooks.keys()].sort()
    expect(keys).toEqual(["compaction", "context", "http.response"])
    expect(context.hooks.has("title")).toBe(false)
    expect(context.hooks.has("generate")).toBe(false)
    // There is no title hook, so a title request cannot be rewritten; a
    // compaction hook only sets result and leaves messages alone.
    const messages = makeTurns(2, 350)
    const event = { sessionID: "s1", model: { providerID: "g", id: "m" }, system: BASE_SYSTEM, messages }
    const original = event.messages
    await context.hooks.get("compaction")!(event)
    expect(event.messages).toBe(original)
    await context.cleanup()
  })

  test("session.deleted evicts the four per-session caches", async () => {
    const directory = mkdtempSync(join(tmpdir(), "smart-compacting-deleted-"))
    try {
      writeFileSync(join(directory, "CHARTER.md"), "CHARTER TEXT")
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
          directory,
          generate: () => ({ text: "HELD SUMMARY" }),
          sessionMessages: new Map([["s1", []]]),
        },
      )
      const five = makeTurns(5, 350)
      context.sessionMessages.set("s1", [...five])
      await callContextHook(context, contextEvent({ sessionID: "s1", messages: [...five] }))
      expect(context.instructionEntries).toHaveLength(1)
      await callContextHook(context, contextEvent({ sessionID: "s1", messages: [...five] }))
      await context.emit("session.step.ended", "s1")
      expect(context.generateCalls).toHaveLength(1)
      const first = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
      expect(first.coveredEnd).toBe(6)
      expect(context.storageMap.has(requestStorageKey("s1"))).toBe(true)

      // A deleted session's last request cache is dropped and its persisted
      // summary and request state are removed: the next step end reads the
      // changed session context instead of the cached request.
      await context.emit("session.deleted", "s1")
      expect(context.storageMap.has(summaryStorageKey("s1"))).toBe(false)
      expect(context.storageMap.has(requestStorageKey("s1"))).toBe(false)
      const seven = makeTurns(7, 350)
      context.sessionMessages.set("s1", [...seven])
      // With no recorded request after the deletion, a step end generates
      // nothing: the summary fingerprint comes only from a recorded request.
      await context.emit("session.step.ended", "s1")
      expect(context.generateCalls).toHaveLength(1)
      expect(context.storageMap.has(summaryStorageKey("s1"))).toBe(false)
      await callContextHook(context, contextEvent({ sessionID: "s1", messages: [...seven] }))
      await callContextHook(context, contextEvent({ sessionID: "s1", messages: [...seven] }))
      await context.emit("session.step.ended", "s1")
      expect(context.generateCalls).toHaveLength(2)
      const second = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
      expect(second.coveredEnd).toBeGreaterThan(6)

      // The summary, request, and pinned caches are dropped too: a fresh
      // context call re-reads storage and re-writes the pinned entry.
      await context.emit("session.deleted", "s1")
      context.storageMap.set(summaryStorageKey("s1"), {
        ...second,
        summary: "STORAGE SUMMARY",
      })
      context.storageMap.set(requestStorageKey("s1"), { force: true })
      const after = contextEvent({ sessionID: "s1", messages: [...seven] })
      await callContextHook(context, after)
      expect(context.instructionEntries).toHaveLength(3)
      expect(after.system.some((part: any) => part.text === "STORAGE SUMMARY")).toBe(true)
      expect(after.messages.length).toBeLessThan(seven.length)
      await context.cleanup()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe("fallback and compaction", () => {
  test("a 413 forces exactly the next warm under-trigger request and leaves the response body readable", async () => {
    let now = 1_000_000
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 900,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        coldAfterHours: 4,
        now: () => now,
      },
      { generate: () => ({ text: "HELD SUMMARY" }) },
    )
    const messages = makeTurns(4, 350)
    await prepareSession(context, "s1", messages)
    expect(context.generateCalls).toHaveLength(1)
    const held = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary

    // Warm and under triggerSize: no substitution yet.
    now += 60_000
    const before = contextEvent({ sessionID: "s1", messages })
    await callContextHook(context, before)
    expect(before.messages).toEqual(messages)

    // Simulate a 413 rejection; the body stays readable for a second consumer.
    const body = "gateway rejected the cold request"
    const response = new Response(body, { status: 413 })
    const responseEvent = {
      sessionID: "s1",
      model: { providerID: "gateway", id: "model-a" },
      request: new Request("http://gateway.test/chat"),
      response,
      kind: "primary",
    }
    await context.hooks.get("http.response")!(responseEvent)
    const secondConsumerText = await responseEvent.response.clone().text()
    expect(secondConsumerText).toBe(body)
    expect(await responseEvent.response.text()).toBe(body)

    // The next request, still warm and under triggerSize, substitutes anyway.
    now += 60_000
    const forced = contextEvent({ sessionID: "s1", messages })
    await callContextHook(context, forced)
    expect(forced.messages.length).toBeLessThan(messages.length)
    expect(forced.system.some((p: any) => p.text === held.summary)).toBe(true)

    // The request after that is not substituted: the flag lasted one request.
    now += 60_000
    const after = contextEvent({ sessionID: "s1", messages })
    await callContextHook(context, after)
    expect(after.messages).toEqual(messages)

    // The compaction hook returns the held summary and makes no model call.
    const compaction = {
      sessionID: "s1",
      model: { providerID: "gateway", id: "model-a" },
      system: BASE_SYSTEM,
      messages: [...messages],
      tools: {},
    }
    const generateBefore = context.generateCalls.length
    await context.hooks.get("compaction")!(compaction)
    expect((compaction as any).result).toEqual({ summary: held.summary })
    expect(context.generateCalls).toHaveLength(generateBefore)
    await context.cleanup()
  })

  test("a forced request with no valid summary keeps the force flag until a substitution clears it", async () => {
    let now = 1_000_000
    const model = { providerID: "gateway", id: "model-a" }
    const messages = makeTurns(4, 350)
    const fingerprint = fingerprintOf({ model, system: BASE_SYSTEM, messages })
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
        generate: () => ({ text: "HELD SUMMARY" }),
        storage: new Map<string, unknown>([
          [
            requestStorageKey("s1"),
            {
              lastRequestAt: now,
              model: fingerprint.model,
              instructionsHash: fingerprint.instructionsHash,
              firstMessageKey: fingerprint.firstMessageKey,
              toolsHash: fingerprint.toolsHash,
              force: true,
            },
          ],
        ]),
      },
    )

    // Forced request with no valid held summary: no substitution, so the flag
    // stays set for a later request that can substitute.
    now += 60_000
    const withoutSummary = contextEvent({ sessionID: "s1", model, messages })
    await callContextHook(context, withoutSummary)
    expect(withoutSummary.messages).toEqual(messages)
    expect(
      (context.storageMap.get(requestStorageKey("s1")) as { force?: boolean }).force,
    ).toBe(true)

    // Prepare a valid held summary; the still-forced request substitutes and
    // clears the flag.
    await context.emit("session.step.ended", "s1")
    now += 60_000
    const forced = contextEvent({ sessionID: "s1", model, messages })
    await callContextHook(context, forced)
    expect(forced.messages.length).toBeLessThan(messages.length)
    expect(forced.system.some((p: any) => p.text === "HELD SUMMARY")).toBe(true)
    expect(
      (context.storageMap.get(requestStorageKey("s1")) as { force?: boolean }).force,
    ).toBe(false)

    // The request after the cleared flag is not substituted.
    now += 60_000
    const after = contextEvent({ sessionID: "s1", model, messages })
    await callContextHook(context, after)
    expect(after.messages).toEqual(messages)
    await context.cleanup()
  })

  test("a response-hook update racing the context write survives the merge", async () => {
    let now = 1_000_000
    const model = { providerID: "gateway", id: "model-a" }
    const messages = makeTurns(4, 350)
    const fingerprint = fingerprintOf({ model, system: BASE_SYSTEM, messages })
    const context = await setup(
      {
        triggerSize: 100_000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        coldAfterHours: 4,
        now: () => now,
      },
      {
        storage: new Map<string, unknown>([
          [
            requestStorageKey("s1"),
            {
              lastRequestAt: now - 60_000,
              model: fingerprint.model,
              instructionsHash: fingerprint.instructionsHash,
              firstMessageKey: fingerprint.firstMessageKey,
              toolsHash: fingerprint.toolsHash,
            },
          ],
        ]),
      },
    )

    // Start a response-hook rejection whose request-state read captures the
    // pre-context snapshot and is held until after the context hook has written
    // its own fields. The response write then lands on top of the context
    // write; a serialized merge keeps both, while a stale whole-record write
    // loses lastRequestAt.
    const originalGet = context.ctx.storage.get
    let releaseResponseRead!: () => void
    const responseReadReleased = new Promise<void>((resolve) => {
      releaseResponseRead = resolve
    })
    let responseReadStarted!: () => void
    const responseReadHeld = new Promise<void>((resolve) => {
      responseReadStarted = resolve
    })
    let requestGets = 0
    context.ctx.storage.get = async (key: string) => {
      if (key === requestStorageKey("s1")) {
        requestGets += 1
        if (requestGets === 1) {
          const snapshot = context.storageMap.get(key)
          responseReadStarted()
          await responseReadReleased
          return snapshot
        }
      }
      return originalGet(key)
    }

    const responsePromise = context.hooks.get("http.response")!({
      sessionID: "s1",
      model,
      request: new Request("http://gateway.test/chat"),
      response: new Response("context window exceeded", { status: 413 }),
      kind: "primary",
    })
    await responseReadHeld

    now += 60_000
    const event = contextEvent({ sessionID: "s1", model, messages })
    const contextPromise = callContextHook(context, event)
    // Let the context hook run to its request-state write (or, with the
    // serialized merge, to the point where it waits on the in-flight response
    // update), then let the response update complete.
    await tick()
    releaseResponseRead()
    await responsePromise
    await contextPromise

    // The call did not substitute, so the interleaved force flag stays set.
    expect(event.messages).toEqual(messages)
    const state = context.storageMap.get(requestStorageKey("s1")) as {
      force?: boolean
      lastRejectionAt?: number
      lastRequestAt?: number
      lastDecision?: string
      lastDecisionAt?: number
      substitutions?: number
    }
    expect(state.force).toBe(true)
    expect(state.lastRejectionAt).toBe(now)
    expect(state.lastRequestAt).toBe(now)
    expect(state.lastDecision).toBe("skipped-below-trigger")
    expect(state.lastDecisionAt).toBe(now)
    expect(state.substitutions).toBe(0)
    await context.cleanup()
  })

  test("a 350,000-limit 4xx is classified from the cloned body and a 200 does not set the flag", async () => {
    let now = 1_000_000
    const options = {
      triggerSize: 1000,
      prepareMargin: 900,
      keepSize: 500,
      minTailTurns: 2,
      autoCompact: false,
      coldAfterHours: 4,
      now: () => now,
    }
    const limitBody =
      '{"error":{"message":"session paused more than 4 hours may not resume with more than 350,000 tokens"}}'
    const limited = await setup(options, { generate: () => ({ text: "LIMIT SUMMARY" }) })
    const messages = makeTurns(4, 350)
    await prepareSession(limited, "s1", messages)
    const response = new Response(limitBody, { status: 400 })
    const event = {
      sessionID: "s1",
      model: { providerID: "gateway", id: "model-a" },
      request: new Request("http://gateway.test/chat"),
      response,
      kind: "primary",
    }
    await limited.hooks.get("http.response")!(event)
    expect(await event.response.text()).toBe(limitBody)
    now += 60_000
    const forced = contextEvent({ sessionID: "s1", messages })
    await callContextHook(limited, forced)
    expect(forced.messages.length).toBeLessThan(messages.length)
    await limited.cleanup()

    const ok = await setup(options, { generate: () => ({ text: "OK SUMMARY" }) })
    await prepareSession(ok, "s2", messages)
    const okResponse = new Response("ok", { status: 200 })
    await ok.hooks.get("http.response")!({
      sessionID: "s2",
      model: { providerID: "gateway", id: "model-a" },
      request: new Request("http://gateway.test/chat"),
      response: okResponse,
      kind: "primary",
    })
    expect(await okResponse.text()).toBe("ok")
    now += 60_000
    const notForced = contextEvent({ sessionID: "s2", messages })
    await callContextHook(ok, notForced)
    expect(notForced.messages).toEqual(messages)
    await ok.cleanup()
  })

  test("a never-closing 4xx body times out instead of hanging the response hook", async () => {
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 900,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        coldAfterHours: 4,
        now: () => 1_000_000,
      },
      { generate: () => ({ text: "HELD SUMMARY" }) },
    )
    const stream = new ReadableStream({ start() {} })
    const response = new Response(stream, { status: 400 })
    const event = {
      sessionID: "s1",
      model: { providerID: "gateway", id: "model-a" },
      request: new Request("http://gateway.test/chat"),
      response,
      kind: "primary",
    }
    const started = Date.now()
    const outcome = await Promise.race([
      Promise.resolve(context.hooks.get("http.response")!(event)).then(() => "settled"),
      new Promise<string>((resolve) => setTimeout(() => resolve("hung"), 2000)),
    ])
    expect(outcome).toBe("settled")
    expect(Date.now() - started).toBeLessThan(2000)
    await context.cleanup()
  })

  test("the compaction hook returns the held summary for every compaction origin and rejects stale summaries", async () => {
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        now: () => 1_000_000,
      },
      { generate: () => ({ text: "COMPACTION SUMMARY" }) },
    )
    const messages = makeTurns(5, 350)
    await prepareSession(context, "s1", messages)
    const held = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
    const generateBefore = context.generateCalls.length

    // Overflow recovery, manual /compact, and native threshold compaction all
    // reach the hook with the same SessionCompaction shape.
    for (const origin of ["overflow", "manual", "threshold"]) {
      const event = {
        sessionID: "s1",
        model: { providerID: "gateway", id: "model-a" },
        system: BASE_SYSTEM,
        messages: [...messages],
        tools: {},
        origin,
      }
      await context.hooks.get("compaction")!(event)
      expect((event as any).result).toEqual({ summary: held.summary })
      expect(event.messages).toEqual(messages)
    }
    expect(context.generateCalls).toHaveLength(generateBefore)

    // Invalidated tail: messages after the covered range exceed keepSize.
    const longer = makeTurns(7, 350)
    const invalidTail = {
      sessionID: "s1",
      model: { providerID: "gateway", id: "model-a" },
      system: BASE_SYSTEM,
      messages: longer,
      tools: {},
    }
    await context.hooks.get("compaction")!(invalidTail)
    expect((invalidTail as any).result).toBeUndefined()
    expect(invalidTail.messages).toBe(longer)

    // Model mismatch.
    const modelMismatch = {
      sessionID: "s1",
      model: { providerID: "gateway", id: "model-b" },
      system: BASE_SYSTEM,
      messages: [...messages],
      tools: {},
    }
    await context.hooks.get("compaction")!(modelMismatch)
    expect((modelMismatch as any).result).toBeUndefined()

    // Instructions mismatch.
    const instructionsMismatch = {
      sessionID: "s1",
      model: { providerID: "gateway", id: "model-a" },
      system: [{ type: "text", text: "OTHER SYSTEM" }],
      messages: [...messages],
      tools: {},
    }
    await context.hooks.get("compaction")!(instructionsMismatch)
    expect((instructionsMismatch as any).result).toBeUndefined()

    // First message mismatch.
    const changedFirst = [...messages]
    changedFirst[0] = userMessage("different first", "u0-changed")
    const firstMismatch = {
      sessionID: "s1",
      model: { providerID: "gateway", id: "model-a" },
      system: BASE_SYSTEM,
      messages: changedFirst,
      tools: {},
    }
    await context.hooks.get("compaction")!(firstMismatch)
    expect((firstMismatch as any).result).toBeUndefined()
    expect(firstMismatch.messages).toBe(changedFirst)
    expect(context.generateCalls).toHaveLength(generateBefore)
    await context.cleanup()
  })

  test("withholds substitution when an oversized kept last turn would exceed the gateway cold limit", async () => {
    const model = { providerID: "gateway", id: "model-a" }
    const now = 1_000_000
    const run = async (tailBytes: number) => {
      const messages = [
        ...makeTurns(3, 350),
        userMessage(`HUGE-USER ${"a".repeat(tailBytes)}`, "huge-u"),
        assistantMessage(`HUGE-ASSISTANT ${"a".repeat(tailBytes)}`, "huge-a"),
      ]
      const fingerprint = fingerprintOf({ model, system: BASE_SYSTEM, messages })
      const held: HeldSummary = {
        summary: "SEEDED SUMMARY",
        coveredEnd: 6,
        tailLength: messages.length - 6,
        model: fingerprint.model,
        instructionsHash: fingerprint.instructionsHash,
        firstMessageKey: fingerprint.firstMessageKey,
        updatedAt: 0,
      }
      const context = await setup(
        {
          triggerSize: 1000,
          prepareMargin: 100,
          keepSize: 60_000,
          minTailTurns: 1,
          autoCompact: true,
          now: () => now,
        },
        { storage: new Map([[summaryStorageKey("s1"), held]]) },
      )
      const event = contextEvent({ sessionID: "s1", model, messages: [...messages] })
      await callContextHook(context, event)
      return { context, messages, event }
    }

    // Last turn ~100k tokens: oversized against keepSize 60,000, but the kept
    // tail stays under the gateway's 350,000-token cold limit, so it substitutes.
    expect(GATEWAY_COLD_TOKEN_LIMIT).toBe(350_000)
    const under = await run(180_000)
    expect(under.event.messages).toEqual(under.messages.slice(6))
    expect(under.event.system.some((p: any) => p.text === "SEEDED SUMMARY")).toBe(true)
    const underState = under.context.storageMap.get(requestStorageKey("s1")) as any
    expect(underState.oversizedLastTurn).toBe(true)
    expect(underState.substituted).toBe(true)
    await under.context.cleanup()

    // Last turn ~500k tokens: its kept tail alone exceeds the gateway cold
    // limit, so the substitution is withheld and the request stays uncompacted.
    const over = await run(900_000)
    expect(over.event.messages).toEqual(over.messages)
    expect(over.event.system.some((p: any) => p.text === "SEEDED SUMMARY")).toBe(false)
    const overState = over.context.storageMap.get(requestStorageKey("s1")) as any
    expect(overState.oversizedLastTurn).toBe(true)
    expect(overState.substituted).toBe(false)
    expect(overState.lastDecision).toBe("withheld")
    await over.context.cleanup()
  })
})
